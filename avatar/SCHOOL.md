# School GPU voice connection

An optional `TTS_ENGINE=school` backend for the course JupyterHub server.
The default remains Colab. Windows SAPI, macOS `say` and Edge are unchanged.
No browser automation, Colab connector, public TTS port or SSH account is required.

```text
Local avatar → Python worker → JupyterHub login + temporary terminal
                           → server 127.0.0.1:8091 → Qwen → WAV → avatar
```

The worker logs in as the configured group, verifies that account, and creates
one temporary terminal per request. The terminal forwards an authenticated HTTP
request to the loopback TTS service and returns audio. It is deleted afterwards,
including on errors. Teammates' terminals and the shared Jupyter workspace are
never stopped. This connection does **not** start Qwen or allocate a GPU.

## Local setup

Use Node 24 and Python 3.10+:

```powershell
python -m pip install -r avatar/school/requirements.txt
```

Copy the settings from [`school/env.example`](school/env.example) into your
existing, ignored root `.env`, keeping your existing Anthropic key. Enter your
group password there. `SCHOOL_TTS_DIR` is the deployment directory relative to
the remote account's home. Set `SCHOOL_TTS_PYTHON` if `python` selects a different
environment. Credentials are passed through the process environment, never CLI
arguments or committed files. This course Hub currently uses HTTP; the client
uses its supplied address and supports HTTPS when the school provides it.

Open your own group's workspace in JupyterHub first. A health check needs no LLM:

```powershell
node --env-file=.env avatar/school.mjs
```

If Qwen is running, the result contains `ok: true`, `mode: "qwen"` and
`visible_gpus: 1`. A stopped service produces an error; it does not silently fall
back to another voice. Start the local avatar with the optional engine:

```powershell
$env:TTS_ENGINE = "school"
node --env-file=.env avatar/serve.mjs
```

Open http://localhost:8080/avatar.html and click once to enable audio, then use **Say**. The integrated live desk is at http://localhost:8080/.
The existing agent and director use the same `/say` endpoint, so they need no
changes. Generating their dialogue still requires the existing LLM key. A direct
**Say** request and the connection test do not.

## Server 3 deployment (Group11)

The prepared deployment is `~/shiori-tts-20261130`, with Python at
`~/.conda/envs/shiori-tts-20261130/bin/python`. That environment already contains
the ROCm PyTorch build, Qwen3-TTS, SoX and audio dependencies, and
`models/base` contains `Qwen/Qwen3-TTS-12Hz-1.7B-Base`. Model files and environment
packages stay on the school server, outside Git. This guide uses that prepared
environment; it is not an installer for an empty machine.

The server files are versioned in [`school/`](school/): `serve.py`, `policy.py`,
`start.sh`, `stop.py`. Copy those files to the deployment folder to update it.
Also put [`voice/shiori_ref.ogg`](voice/shiori_ref.ogg) in that folder. Do not
upload `.env` or the Anthropic key. `serve.py` creates a private `service.token`
with mode `0600`; the relay reads it on the server. Keep that token out of Git.

In a Server 3 Jupyter terminal:

```bash
cd ~/shiori-tts-20261130
bash start.sh
```

The launcher selects **one** accessible GPU only when it appears idle (at most
256 MiB allocated and 2% busy). If all cards are occupied, it exits before
importing PyTorch. It never stops another job. If the class has a reservation
schedule, check that too: these counters cannot detect reservations or another
group about to launch a job.

Optional: select an already confirmed free card by its physical AMD UUID,
not by a possibly different dashboard index:

```bash
QWEN_GPU_UUID=GPU-0123456789abcdef bash start.sh --lease-hours 24
```

The UUID above is an example. The same idle/access checks still apply. The
service exposes exactly one GPU, exits after 10 minutes without synthesis, and
has a hard maximum 72-hour lease. Restarts cannot extend that lease. Expired
leases are not reset automatically; confirm the course schedule before starting
a new period. These limits apply to this deployment, so coordinate with your
group to avoid another GPU job running elsewhere at the same time.

Stop when finished (or press Ctrl+C in its terminal):

```bash
python3 stop.py
```

`stop.py` checks the PID, account and script location before stopping only this
deployment. Process exit releases its GPU memory. Do not kill other users' jobs.

The current model supports Shiori's fixed cloned voice (`voice=shiori`) only.
**Base voice cloning has no delivery-style instruction support**; the transport
reports this and warns once when style is supplied. Expression/gesture commands
and subtitles still work. Other voices/styles need an appropriate model and an
explicit server change.

Validation on 2026-11-30: Group11 login, remote WAV transfer, local `/say`
playback, subtitles and Live2D lip sync passed using the CPU fixture. Invalid
credentials and unauthenticated service requests were rejected; temporary
terminals and the fixture service were cleaned up. All three GPUs were occupied,
and the launcher refused to allocate one. **Actual Qwen inference on this GPU
remains unverified until an idle card is available.**

## Test the connection while all GPUs are busy

This serves a fixed recording on CPU. It verifies login, audio transfer and
avatar playback, **not** Qwen generation or its speed/voice quality.

Make a PCM16 WAV from the existing reference recording (FFmpeg required):

```bash
ffmpeg -i avatar/voice/shiori_ref.ogg -ar 24000 -ac 1 -c:a pcm_s16le connection-test.wav
```

Upload `connection-test.wav` into the remote deployment folder. In its terminal:

```bash
python3 serve.py --fixture connection-test.wav
```

It uses no PyTorch/GPU, returns `mode: "fixture"`, and stops within 10 minutes.
Only for this test, opt in locally:

```powershell
$env:TTS_ENGINE = "school"
$env:SCHOOL_TTS_ALLOW_FIXTURE = "1"
$env:PORT = "8082"
node --env-file=.env avatar/serve.mjs
```

Visit http://localhost:8082 and say the recording's actual text:
“Okay chat, today we are looking at Elon Musk's flying car.” Every input plays
that same recording in fixture mode. Without the explicit opt-in the client
rejects fixture playback. Stop it with `python3 stop.py --fixture` before starting
Qwen on the same port, and remove `SCHOOL_TTS_ALLOW_FIXTURE` after testing.

## Checks and troubleshooting

```powershell
python -B -m unittest discover -s avatar/school -p "test_*.py"
node --test avatar/school.check.mjs
```

| Error | Next step |
|---|---|
| Cannot start Python / dependencies | Check `SCHOOL_TTS_PYTHON`, install `requirements.txt` with that Python. |
| Hub login failed / account mismatch | Check your group's credentials. The client refuses another account. |
| Workspace stopped | Start your group's Jupyter workspace; this alone needs no GPU. |
| Cannot reach loopback service | Check the server log. If GPUs are busy, wait or use the explicit CPU fixture. |
| HTTP 401 from remote TTS | Keep `service.token` in the same deployment folder as `serve.py`. |
| HTTP 429 | Another synthesis is active; wait for it to finish. |
| Recorded test audio rejected | Use real Qwen, or opt in to fixture mode only for a connection test. |
| Lease expired / no idle GPU | Follow the course scheduling rules; do not bypass the resource checks. |
