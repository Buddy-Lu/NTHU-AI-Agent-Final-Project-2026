"""School-side PCM16 voice service. Bind loopback only; GPU use is explicit and policy checked.

--fixture AUDIO.wav is a recorded-audio transport test and never imports torch.
Otherwise use --gpu-uuid GPU-... for CustomVoice with a precomputed speaker tensor.
"""
import argparse
import fcntl
import faulthandler
import hmac
import io
import json
import os
from pathlib import Path
import secrets
import signal
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from policy import gpu_preflight, open_lease, should_exit

ROOT = Path(__file__).resolve().parent


def service_token():
    path = ROOT / 'service.token'
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return path.read_text().strip()
    with os.fdopen(descriptor, 'w') as stream:
        token = secrets.token_urlsafe(32)
        stream.write(token)
    return token


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--gpu-uuid')
    source.add_argument('--fixture', type=Path)
    parser.add_argument('--lease-hours', type=float, default=72)
    parser.add_argument('--port', type=int, default=8091)
    parser.add_argument('--check-only', action='store_true')
    parser.add_argument('--model-dir', type=Path, default=ROOT / 'models/customvoice')
    parser.add_argument('--speaker', type=Path, default=ROOT / 'voice/shiori.safetensors')
    args = parser.parse_args()
    if not 0 < args.lease_hours <= 72:
        parser.error('lease hours must be > 0 and <= 72')
    mode = 'fixture' if args.fixture else 'qwen'
    if mode == 'qwen':
        # Validate the portable voice before allocating any GPU memory.
        from voice import voice_manifest
        manifest = voice_manifest(args.speaker)
        check = gpu_preflight(args.gpu_uuid)
        print(json.dumps(check), flush=True)
        if args.check_only:
            return 0 if check['allowed'] else 2
        if not check['allowed']:
            raise SystemExit('GPU preflight failed; no GPU was initialized')
    elif args.check_only:
        parser.error('--check-only is for GPU preflight; fixture mode does not use a GPU')

    # Acquire the port before loading a model: an existing fixture/service cannot accidentally trigger GPU use.
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    lock = (ROOT / ('fixture.lock' if args.fixture else 'service.lock')).open('a+')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    lock.seek(0)
    lock.truncate()
    lock.write(str(os.getpid()))
    lock.flush()
    token = service_token()
    deadline = time.time() + 600 if args.fixture else open_lease(ROOT / 'lease.json', args.lease_hours)
    signal.signal(signal.SIGALRM, lambda *_: os._exit(0))
    signal.alarm(max(1, int(deadline - time.time())))

    if args.fixture:
        import wave
        fixture = args.fixture.read_bytes()
        with wave.open(io.BytesIO(fixture), 'rb') as audio:
            if audio.getsampwidth() != 2 or audio.getnchannels() not in (1, 2):
                raise SystemExit('Fixture must be a PCM16 WAV file')
        generate = lambda text, style='': fixture
    else:
        faulthandler.enable()
        faulthandler.register(signal.SIGUSR1)
        # An unsuccessful load must release the GPU rather than hang all day.
        faulthandler.dump_traceback_later(180, exit=True)
        os.environ['ROCR_VISIBLE_DEVICES'] = args.gpu_uuid
        os.environ.setdefault('HSA_ENABLE_SDMA', '0')
        # New audio lengths otherwise spend seconds in MIOpen's find path.
        # Set before importing Torch/initializing MIOpen, including direct launches.
        os.environ.setdefault('MIOPEN_FIND_MODE', 'FAST')
        for key, directory in [('MIOPEN_USER_DB_PATH', 'miopen-db'),
                               ('MIOPEN_CUSTOM_CACHE_DIR', 'miopen-kernels')]:
            cache = Path(os.environ.setdefault(key, str(ROOT / 'runtime-cache' / directory)))
            cache.mkdir(parents=True, exist_ok=True)
        for key in ['HIP_VISIBLE_DEVICES', 'CUDA_VISIBLE_DEVICES', 'GPU_DEVICE_ORDINAL']:
            os.environ.pop(key, None)
        os.environ.update(HF_HOME=str(ROOT / 'hf-cache'), HF_HUB_OFFLINE='1', TOKENIZERS_PARALLELISM='false',
                          OMP_NUM_THREADS='4', OPENBLAS_NUM_THREADS='4')
        import torch
        from voice import CustomVoice
        if not torch.version.hip or torch.cuda.device_count() != 1:
            raise SystemExit('Expected a ROCm build with exactly one visible GPU')
        torch.set_num_threads(4)
        print(json.dumps(dict(event='inference_config', torch=torch.__version__,
            hip=torch.version.hip, gpu_arch=torch.cuda.get_device_properties(0).gcnArchName,
            miopen_find_mode=os.environ['MIOPEN_FIND_MODE'], attention='sdpa')), flush=True)
        print('Loading cached 1.7B CustomVoice and saved Shiori speaker on one GPU', flush=True)
        # Match the already validated Colab generator precision. Casting the
        # BF16 checkpoint on CPU also materializes independent host tensors.
        model = CustomVoice(args.model_dir, args.speaker, dtype=torch.float16)
        generate = model.synthesize
        print('Warming up CustomVoice', flush=True)
        warmup_started = time.monotonic()
        generate('Hi chat.', 'calm and conversational')
        faulthandler.cancel_dump_traceback_later()
        print(f'Warmup complete in {time.monotonic()-warmup_started:.2f} s', flush=True)

    activity = {'active': False, 'last_finished': time.time()}
    server.state = dict(token=token, mode=mode, deadline=deadline, gpu_uuid=args.gpu_uuid,
                        generate=generate, activity=activity, job_lock=threading.Lock(),
                        clone_style_supported=not args.fixture,
                        metrics=(lambda: model.last_metrics) if not args.fixture else dict,
                        miopen_find_mode=os.environ.get('MIOPEN_FIND_MODE') if not args.fixture else None,
                        speaker_sha256=manifest['tensor_sha256'] if not args.fixture else None)

    def stop(reason):
        print('Stopping and releasing resources: ' + reason, flush=True)
        os._exit(0)  # Exit releases HIP context and allocator caches.

    def watchdog():
        while True:
            reason = should_exit(time.time(), deadline, activity['last_finished'], activity['active'])
            if reason:
                stop(reason)
            time.sleep(2)

    threading.Thread(target=watchdog, daemon=True).start()
    signal.signal(signal.SIGTERM, lambda *_: stop('SIGTERM'))
    signal.signal(signal.SIGINT, lambda *_: stop('Ctrl+C'))
    print(f'Ready: mode={mode}, loopback=127.0.0.1:{args.port}', flush=True)
    server.serve_forever()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def authorized(self):
        if not hmac.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + self.server.state['token']):
            self.send_error(401)
            return False
        return True

    def do_GET(self):
        if not self.authorized():
            return
        if self.path != '/health':
            return self.send_error(404)
        state = self.server.state
        data = json.dumps(dict(ok=True, mode=state['mode'], gpu_uuid=state['gpu_uuid'],
            visible_gpus=1 if state['mode'] == 'qwen' else 0, lease_deadline=state['deadline'],
            idle_exit_seconds=600, clone_style_supported=state['clone_style_supported'], voices=['shiori'],
            model='1.7B-CustomVoice' if state['mode']=='qwen' else None,
            miopen_find_mode=state.get('miopen_find_mode'),
            speaker_sha256=state['speaker_sha256'])).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if not self.authorized():
            return
        if self.path != '/synthesize':
            return self.send_error(404)
        try:
            size = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            return self.send_error(400)
        if not 0 < size <= 8192:
            return self.send_error(400, 'Invalid body size')
        state = self.server.state
        if not state['job_lock'].acquire(blocking=False):
            return self.send_error(429, 'One request at a time')
        try:
            body = json.loads(self.rfile.read(size))
            text = body.get('text') if isinstance(body, dict) else None
            if not isinstance(text, str) or not text.strip() or len(text) > 500:
                return self.send_error(400, 'text must be 1-500 characters')
            if body.get('voice', 'shiori') != 'shiori':
                return self.send_error(400, 'Only the saved Shiori speaker is configured')
            style = body.get('style', '')
            if not isinstance(style, str) or len(style) > 200:
                return self.send_error(400, 'style must be a string of at most 200 characters')
            state['activity']['active'] = True
            started = time.monotonic()
            data = state['generate'](text, style)
            generation_ms = round((time.monotonic()-started)*1000)
            print(json.dumps(dict(event='synthesized', text_characters=len(text),
                style=style, generation_ms=generation_ms, audio_bytes=len(data),
                **state.get('metrics', dict)())), flush=True)
            self.send_response(200)
            self.send_header('Content-Type', 'audio/wav')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('X-Shiori-Mode', state['mode'])
            self.send_header('X-Shiori-Clone-Style-Supported', str(state['clone_style_supported']).lower())
            self.send_header('X-Shiori-Generation-Ms', str(generation_ms))
            self.end_headers()
            self.wfile.write(data)
        except (ValueError, TypeError):
            self.send_error(400, 'Invalid request')
        except Exception as error:
            print('Synthesis failed: ' + type(error).__name__, flush=True)
            self.send_error(500, 'Speech generation failed; check the service log')
        finally:
            if state['activity']['active']:
                state['activity'].update(active=False, last_finished=time.time())
            state['job_lock'].release()


if __name__ == '__main__':
    raise SystemExit(main())
