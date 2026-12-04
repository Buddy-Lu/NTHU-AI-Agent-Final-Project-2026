# Shiori

An AI VTuber that streams games on her own. Final project for *Hands-on Introduction to Agentic AI* (NTHU, Fall 2026).

Shiori is a bratty, foul-mouthed AI streamer with a Live2D avatar and a young English voice. The demo stream is a tier list of 25 AI models: she ranks them with biased hot takes and fights with chat. The full demo plan is in [`spec/spec.pdf`](spec/spec.pdf).

## What's here

| Folder | What it is |
|---|---|
| `agent/` | The voice LLM (Claude Sonnet 5.5 by default; configurable with `VOICE_MODEL`). It takes a prompt and writes Shiori's lines with emotion and gesture tags, then sends them to the avatar server. |
| `avatar/` | The avatar server (`serve.mjs`), integrated live desk (`index.html`), Live2D renderer (`avatar.html`), tool catalog (`catalog.mjs`) and TTS (`tts.mjs`). |
| `avatar/models/` | The Alexia Live2D model. |
| `avatar/voice/` | The reference clip for her voice clone and her pre-recorded laughs. |
| `tests/` | Talk tests (`show.mjs`), voice and laugh generators, scripts, logs and recordings. |
| `tts-samples/` | TTS engine and voice comparisons. Open `index.html` to listen. |
| `spec/` | The demo spec (LaTeX). Build it with `build.cmd` (XeLaTeX). |
| `research/`, `transcript/` | Notes on Neuro-sama and the streamer transcripts used for her speaking style. |

## Run

Needs Node 24 and an Anthropic API key.

```
npm install
echo ANTHROPIC_API_KEY=sk-ant-... > .env
```

1. Start Shiori's voice on the school GPU: follow [`avatar/SCHOOL.md`](avatar/SCHOOL.md). It loads CustomVoice with the saved Shiori speaker in `avatar/voice/`; each line accepts a delivery style and no Base preprocessing is needed. The earlier Colab setup remains documented in [`avatar/COLAB.md`](avatar/COLAB.md).
2. Start the prepared school-backed avatar: `node avatar/start-school.mjs`, then open http://localhost:8080 and click **啟用聲音**. This loads the private `.env` and checks the remote service before starting. The model, tier board, chat and controls are all on this page.
3. Make her talk:
   ```
   node agent/voice.mjs "rant about Grok 4.7"
   node tests/show.mjs tests/scripts/flying-car.json        # a multi-part talk; add --record to save a .wav
   ```
   Add `--dry` to either one to print her lines without speaking.

### Windows: test the avatar without Colab

To check the avatar and speech playback first, use the existing Windows SAPI engine. In PowerShell, run:

```powershell
$env:TTS_ENGINE = "sapi"
node avatar/serve.mjs
```

Open http://localhost:8080 and click **啟用聲音**. The integrated page shows Shiori, the tier list, chat, and Director controls together. **專注舞台** hides the controls without creating another player or interrupting audio. The server sends speech to one playback page, even when several tabs or browsers are open. On another desk, **在此播放** takes over after the queued speech finishes; clicking a standalone avatar page does the same. Character commands still reach every model page. Interrupted clips are not replayed automatically when their playback page disconnects.

The right-hand panel switches between **節目控制** (progress, Skip, Extend and Whisper) and **角色操控** (the original expression, effect, gesture, gaze, outfit, pose, mouth and text-to-speech controls). Character controls scroll within the panel and operate the same live model; switching modes keeps audio and Director updates running. **朗讀文字** reads the entered text directly, while the Director's show dialogue continues to use the LLM.

For manual voice/expression tests, use <http://localhost:8080/avatar.html> instead of the integrated desk. Its **Say** box reads your text directly without an Anthropic API key. The standalone `/avatar.html`, `/board.html`, and `/chat.html` routes also remain available as OBS sources; the integrated desk includes private operator controls.

SAPI uses `Microsoft Zira Desktop` by default. If needed, set `TTS_SAPI_VOICE` to another installed Windows voice before starting the server. This local voice differs from Shiori's cloned Qwen voice and does not apply delivery-style instructions.

The environment setting above applies only to that PowerShell session. For the cloned voice, use the Colab setup in [`avatar/COLAB.md`](avatar/COLAB.md).

Generating new dialogue with `agent/voice.mjs` or `tests/show.mjs` still requires an Anthropic API key. **`--dry` skips speech playback but still calls the LLM.**

## Control Room

Restart the avatar server after updating, then open <http://localhost:8080/>. The right-hand control panel shows the current segment, card, completed-card count, generation/playback state, and chat countdown. No additional tabs or test ports are needed. Start the show using the existing Director command, for example:

```
node director/director.mjs astra sol mistral qwen kimi
```

This runs five real LLM-driven cards across two segments. The usual Anthropic key and TTS configuration are required. There is no preset-dialogue demo mode. `--dry` still calls the LLM, but runs without the avatar server or interactive control room.

Both the server and Director default to port **8080**. If an earlier test terminal still has overrides, set `$env:PORT = "8080"` for the server and `$env:AVATAR_URL = "http://localhost:8080"` for the Director. A standalone control-only page remains at `/control.html`.

**加速本段** lets the current generated/queued turn finish, then ranks the remaining cards in that segment with at most one LLM-generated line each. It skips unstarted chat reactions and tangents, settles flip cards in their final tier, and returns to normal pacing in the next segment. A chat wait already in progress finishes before the command applies. The UI distinguishes a pending request from active acceleration.

The server accepts one active Director. Old-segment commands are refused; duplicate requests do not queue extra work. Progress updates after playback completes. Playback timeout or delivery errors stop the show; a missing Director heartbeat disables controls after 20 seconds. The control page reconnects and receives the latest state when refreshed.

**延長本段** adds one extra LLM-generated story/reflection after that segment's cards, with no board changes. It also increases subsequent chat waits in that segment from 5 to 8 seconds. Each segment can be extended once; the next segment returns to normal pacing. An already-running chat wait or speech turn is not interrupted. If acceleration is requested before the extra turn starts, the pending extension is cancelled.

**Whisper · 私下提示** queues an operator suggestion for the next LLM turn that has not started yet. Shiori may follow, ignore or mock it while keeping her persona, safety rules and scripted board targets. The raw note is never posted to chat or sent directly to TTS. The control room shows queued/delivered/cancelled notes and restores their status on refresh. Notes are limited to 500 characters, with at most five waiting; the same submission ID cannot enqueue duplicates. Delivery is claimed atomically by run and turn, so a retry cannot consume a second batch. Notes sent after a turn starts wait for the following turn; the ending accepts no new notes. All notes are kept in memory only and pending notes are cancelled if the run stops.

For Windows testing, `TTS_ENGINE=sapi` can replace the GPU voice while the LLM and Guard remain live. It changes the voice engine only.

## Checks

```
node avatar/catalog.check.mjs
node agent/voice.check.mjs
node avatar/tts.check.mjs
node director/director.check.mjs
node director/control.check.mjs
```

The control checks exercise scheduling, final board state, stale/duplicate commands and HTTP/SSE without calling models or synthesizing character dialogue.
