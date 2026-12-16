"""Fixed speaker identity + instructed CustomVoice; no Base model at runtime.

The low-level Qwen helpers are pinned to qwen-tts 0.1.1 / transformers 4.57.3.
"""
import hashlib
import importlib.metadata
import io
import json
from pathlib import Path
import time

MODEL_ID = 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice'
MODEL_REVISION = '0c0e3051f131929182e2c023b9537f8b1c68adfe'


def voice_manifest(tensor_path):
    tensor_path = Path(tensor_path)
    manifest = json.loads(tensor_path.with_suffix('.json').read_text(encoding='utf-8'))
    if (manifest.get('schema') != 1 or manifest.get('voice') != 'shiori'
            or manifest.get('dimensions') != 2048 or manifest.get('dtype') != 'float32'
            or manifest.get('tensor_key') != 'ref_spk_embedding'
            or manifest.get('custom_model') != MODEL_ID
            or manifest.get('custom_revision') != MODEL_REVISION):
        raise ValueError('Speaker manifest is incompatible with this CustomVoice runtime')
    if hashlib.sha256(tensor_path.read_bytes()).hexdigest() != manifest.get('tensor_sha256'):
        raise ValueError('Speaker tensor checksum does not match its manifest')
    return manifest


def delivery_instruction(style):
    style = ' '.join(style.split()).strip()[:200]
    return f'Speak with the following delivery: {style}. Keep the same speaker identity.' if style else ''


def move_packed(module, device, torch):
    """Transfer one contiguous buffer per dtype, preserving parameter aliases.

    This avoids hundreds of separate ROCm host-to-device copies during model
    loading. These are inference-only weights; views retain their GPU storage.
    """
    groups = {}
    for parameter in module.parameters():
        groups.setdefault(parameter.dtype, []).append(('parameter', parameter, None))
    buffers = list(module.named_buffers(remove_duplicate=False))
    unique_buffers = {}
    for name, buffer in buffers:
        unique_buffers.setdefault(id(buffer), []).append(name)
    seen = set()
    for name, buffer in buffers:
        if id(buffer) not in seen:
            groups.setdefault(buffer.dtype, []).append(('buffer', buffer, unique_buffers[id(buffer)]))
            seen.add(id(buffer))
    with torch.no_grad():
        for dtype, entries in groups.items():
            packed = torch.cat([tensor.detach().reshape(-1) for _, tensor, _ in entries])
            print(f'Transferring {packed.numel()*packed.element_size()} bytes of {dtype} weights', flush=True)
            gpu = torch.empty(packed.shape, dtype=packed.dtype, device=device)
            # Bound individual HIP transfers; multi-gigabyte copies can stall
            # on this host even though allocation and smaller copies work.
            chunk = (64 * 1024**2) // packed.element_size()
            # Reuse a small anonymous host allocation. ROCm must not register
            # the multi-gigabyte checkpoint/storage as a copy source.
            staging = torch.empty(min(chunk, packed.numel()), dtype=packed.dtype)
            for start in range(0, packed.numel(), chunk):
                end = min(start+chunk, packed.numel())
                staging[:end-start].copy_(packed[start:end])
                gpu[start:end].copy_(staging[:end-start])
                if torch.device(device).type == 'cuda':
                    torch.cuda.synchronize()
            print('Weight transfer complete', flush=True)
            offset = 0
            for kind, tensor, names in entries:
                view = gpu[offset:offset+tensor.numel()].view(tensor.shape)
                offset += tensor.numel()
                if kind == 'parameter':
                    tensor.data = view
                else:
                    for name in names:
                        parent, _, leaf = name.rpartition('.')
                        module.get_submodule(parent)._buffers[leaf] = view


class CustomVoice:
    def __init__(self, model_dir, tensor_path, *, device='cuda:0', dtype=None):
        self.manifest = voice_manifest(tensor_path)
        if importlib.metadata.version('qwen-tts') != '0.1.1' or importlib.metadata.version('transformers') != '4.57.3':
            raise RuntimeError('Use qwen-tts==0.1.1 and transformers==4.57.3 with this runtime')
        from safetensors.torch import load_file
        import torch
        from qwen_tts import Qwen3TTSModel
        self.torch = torch
        vector = load_file(str(tensor_path), device='cpu')['ref_spk_embedding']
        if vector.dtype != torch.float32 or vector.ndim != 1 or vector.numel() != 2048 or not torch.isfinite(vector).all() or vector.float().norm() <= 0:
            raise ValueError('Invalid speaker tensor')
        config = json.loads((Path(model_dir)/'config.json').read_text())
        if config.get('tts_model_type') != 'custom_voice' or config.get('tts_model_size') != '1b7':
            raise ValueError('Runtime requires the 1.7B CustomVoice model')
        revision_file = Path(model_dir)/'.cache/huggingface/download/model.safetensors.metadata'
        if revision_file.exists() and revision_file.read_text().splitlines()[0] != MODEL_REVISION:
            raise ValueError('Cached CustomVoice revision does not match the speaker manifest')
        self.vector = vector.float().cpu()
        # Keep file loading and the transfer to the single restricted GPU as
        # explicit stages. The service configures ROCm's copy path before
        # importing Torch. This still never loads Base.
        started = time.monotonic()
        print('Materializing CustomVoice weights on CPU', flush=True)
        self.raw = Qwen3TTSModel.from_pretrained(str(model_dir), device_map='cpu',
                    dtype=dtype or torch.float16, attn_implementation='sdpa')
        print(f'CustomVoice CPU load complete in {time.monotonic()-started:.2f} s; transferring to {device}', flush=True)
        move_packed(self.raw.model, device, torch)
        self.raw.device = torch.device(device)
        codec = self.raw.model.speech_tokenizer
        move_packed(codec.model, device, torch)
        codec.device = torch.device(device)
        print(f'CustomVoice GPU load complete in {time.monotonic()-started:.2f} s', flush=True)
        self.last_metrics = {}

    def synthesize(self, text, style=''):
        import soundfile as sf
        raw = self.raw
        started = time.monotonic()
        def synchronize():
            if raw.device.type == 'cuda':
                self.torch.cuda.synchronize(raw.device)
        with self.torch.inference_mode():
            ids = raw._tokenize_texts([raw._build_assistant_text(text)])
            instruction = delivery_instruction(style)
            instruction_ids = [raw._tokenize_texts([raw._build_instruct_text(instruction)])[0]
                               if instruction else None]
            voice = dict(ref_code=[None], ref_spk_embedding=[self.vector],
                         x_vector_only_mode=[True], icl_mode=[False])
            synchronize()
            generate_started = time.monotonic()
            codes, _ = raw.model.generate(input_ids=ids, instruct_ids=instruction_ids,
                voice_clone_prompt=voice, languages=['English'], non_streaming_mode=True,
                **raw._merge_generate_kwargs(max_new_tokens=2048, temperature=0.7,
                                            subtalker_temperature=0.7))
            synchronize()
            decode_started = time.monotonic()
            waves, rate = raw.model.speech_tokenizer.decode([{'audio_codes': codes[0]}])
            synchronize()
            decode_finished = time.monotonic()
        result = io.BytesIO()
        sf.write(result, waves[0], rate, format='WAV', subtype='PCM_16')
        duration = len(waves[0]) / rate
        self.last_metrics = dict(token_generation_ms=round((decode_started-generate_started)*1000),
            decode_ms=round((decode_finished-decode_started)*1000), audio_frames=int(codes[0].shape[0]),
            audio_seconds=round(duration, 3), rtf=round((time.monotonic()-started)/duration, 3))
        return result.getvalue()
