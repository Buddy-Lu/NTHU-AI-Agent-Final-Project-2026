# School GPU voice connection

The school service uses **1.7B CustomVoice + a saved Shiori speaker embedding**.
It accepts the existing `text`, `style` and `voice=shiori` interface. It never
loads Base or extracts the reference recording during startup or synthesis.

```text
Once: reference audio → Base speaker encoder on CPU → saved speaker files
Each session: CustomVoice + saved speaker → warmup (one GPU)
Each line: Shiori LLM text/style → school service → PCM16 WAV → local avatar
```

## Prepared deployment (Server 2, Group11)

- JupyterHub: http://140.114.84.58:8085
- Service directory: `~/shiori-tts-customvoice-20261206`
- Python: `~/shiori-tts-customvoice-20261206/env/bin/python`
- Model: `models/customvoice`, revision `0c0e3051f131929182e2c023b9537f8b1c68adfe`
- Service: authenticated HTTP on **127.0.0.1:8091 only**
- Packages: qwen-tts 0.1.1, transformers 4.57.3, accelerate 1.12.0,
  ROCm PyTorch 2.9.1. No public inference port or vLLM service is needed.

The environment and model weights remain on the school server, outside Git.
Server 2 replaces the unavailable Server 1 deployment as of December 6.
It uses the same pinned CustomVoice revision and saved speaker checksum.
The launcher prefers the deployment's own `env/bin/python`; its legacy
fallback keeps the original Server 1 directory usable if that host recovers.

## Saved voice (prepare once)

The small files in `avatar/voice/` are part of the project:

- `shiori.safetensors`: a 2048-dimensional float32 speaker embedding (8,280 bytes).
- `shiori.json`: tensor/reference checksums and compatible model revisions.
- `shiori_ref.ogg`: the existing source reference recording.

Keep the tensor and JSON together. `voice.py` checks checksum and compatibility
before loading a model. It does not fall back to extracting a voice or Base.

To re-export after changing the reference, use the pinned Qwen environment:

```bash
python export_voice.py --base-model models/base --reference shiori_ref.ogg --output voice/shiori.safetensors
```

This masks all GPUs and uses the Base speaker encoder on CPU. Copy the two
files into `avatar/voice/` and the server `voice/` directory. Normal runs
never need this command or the Base weights.

## Start the remote service

In your own Group11 Server 2 Jupyter terminal:

```bash
cd ~/shiori-tts-customvoice-20261206
bash start.sh --lease-hours 24
```

The launcher chooses one accessible, idle GPU (at most 256 MiB and 2% busy),
then rechecks it before importing Torch. `ROCR_VISIBLE_DEVICES` exposes only
that GPU; Torch must report exactly one device. Never run a second copy on
another GPU/server while this service is active. Occupied cards are untouched.
Startup loads only CustomVoice, reads the saved speaker, and generates a short
warmup before printing `Ready: mode=qwen`.

This host requires `HSA_ENABLE_SDMA=0` for working CPU/GPU copies. The launcher
sets it only for the service process; no system settings are changed. See
[AMD's HIP debugging documentation](https://rocm.docs.amd.com/projects/HIP/en/latest/how-to/debugging.html).

On the Radeon AI PRO R9700 (`gfx1201`), the service also defaults
`MIOPEN_FIND_MODE=FAST` **before importing Torch**. The previous default find
path spent seconds searching convolution solutions for each new audio length;
a short warmup did not cover subsequent lengths. FAST uses FindDb or immediate
fallback instead of that search. Keep the named value `FAST` (numeric value 2,
not 1); see [MIOpen's ROCm 7.2.1 environment reference](https://rocm.docs.amd.com/projects/MIOpen/en/docs-7.2.1/reference/env_variables.html).
Writable FindDb/kernel caches persist in `runtime-cache/` on the server.
These settings affect the service process only. They do not change model
weights, voice, sampling parameters, delivery instructions or split sentences.

Startup prints an `inference_config` event with the active backend settings.
Each `synthesized` event includes `token_generation_ms`, `decode_ms`,
`audio_frames`, `audio_seconds` and `rtf` (total generation time divided by
audio duration). An RTF below 1 means generation is faster than playback.
`generation_ms` excludes Hub/network and LLM time. New lengths should be
tested during performance checks; repeating one length can hide find costs.

The December 4 R9700 check used the same 44-character text, happy instruction
and seed 1234: whole-utterance generation fell from 14.34 s to 1.87 s for the
same 2.88 s audio (about 7.7x faster). A separate 207-character request through
the real relay generated 12.64 s of audio in 7.53 s, or 9.84 s including
transport. These figures exclude LLM time. Results, per-stage measurements
and FP16 waveform comparisons are recorded in
`tests/school-r9700-performance-2026-12-04.json`.

The December 6 Server 2 migration check passed happy/sad synthesis and a
207-character whole utterance: 16.00 s of audio took 15.16 s to generate,
or 17.76 s including the relay. Host load and sampled audio duration affect
these timings; the December 4 figures above describe the original Server 1.
The new connection, speaker checksum and test results are recorded in
`tests/school-server2-2026-12-06.json`.

The Server 2 prepared run selects physical UUID `GPU-c352c17bac434e54` when idle.
Dashboard card numbers may differ. Set `QWEN_GPU_UUID` to explicitly choose
another confirmed idle card; the same access/idle checks apply.

The service exits after 10 minutes without synthesis and has a maximum 72-hour
lease (the prepared run requests 24 hours). Restarts cannot extend a lease.
An expired lease must be reviewed before explicitly starting a new period.
The service is not automatically restarted in the background.

Stop only this deployment and release its GPU:

```bash
cd ~/shiori-tts-customvoice-20261206
python3 stop.py
```

## Local setup and live desk

Keep the existing private `.env` and Anthropic key. Update school settings
using `school/env.example`; never upload `.env` to the server.

```powershell
python -m pip install -r avatar/school/requirements.txt
node --env-file=.env avatar/school.mjs
```

Health must report `mode: "qwen"`, `model: "1.7B-CustomVoice"`,
`visible_gpus: 1` and `clone_style_supported: true`. Once it is ready:

```powershell
node avatar/start-school.mjs
```

This loads `.env`, selects the school backend, checks the warmed service and
starts the avatar server. Open http://localhost:8080 and click **啟用聲音**.
For direct text/style tests, use character controls or POST `/say`. For a full
show, run `node director/director.mjs` in another terminal. The Director and
voice LLM use their existing interface. Do not use the external Colab launcher.

The relay logs into Group11, verifies the account, and uses one temporary
terminal per request to forward authenticated loopback HTTP. Only its own
temporary terminal is closed. Teammates' terminals and the workspace are left
running. The relay allocates no GPU. This Hub currently uses HTTP; use HTTPS
when provided.

## Delivery instructions

The saved vector fixes speaker identity. Per-line style (for example,
`calm and conversational` or `angry and sharp`) is tokenized as an instruction
and passed with the vector to CustomVoice's low-level generator. Empty style
uses neutral generation. This is the experimental cross-model path tested in
Colab; accepting a style does not guarantee identical delivery on every clip.

Health/audio headers report style support and the relay passes it through.
The school backend never silently substitutes a Windows voice. Speech is
serialized; concurrent requests receive HTTP 429.

## Checks and troubleshooting

```powershell
python -B -m unittest discover -s avatar/school -p "test_*.py"
node --test avatar/school.check.mjs
```

Linux HTTP checks run on the school server. Windows skips those checks because
the service uses Linux file locks. Offline checks use no model, GPU or LLM.

| Symptom | Check |
|---|---|
| Connection refused | Start the service; idle exit may have released its GPU. |
| GPU preflight refuses | Wait for one idle accessible card; never stop another job. |
| Speaker checksum/version mismatch | Deploy matching tensor and JSON together. |
| Style support false | An older Base/fixture service is running. |
| HTTP 429 | Another sentence is being synthesized; serialize requests. |
| Lease expired | Review the usage period before starting a new lease. |
| No audio in browser | Click 啟用聲音; inspect local and school service logs. |

`--fixture AUDIO.wav` remains a CPU-only transport test. It reports fixture
mode, no GPU and no style support. The normal school launcher rejects it.
