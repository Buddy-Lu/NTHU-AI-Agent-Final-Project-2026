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

## The Password Game

Choose one activity before going live. The tier-list command above is unchanged. For the real browser game:

```powershell
npm install
npx playwright install chromium
node avatar/start-school.mjs
# In another terminal:
node director/password-game.mjs
```

The game Director opens a separate browser on <https://neal.fun/password-game/>. If no avatar page is open,
it also opens the integrated desk and enables sound. An already-open desk must have sound enabled.
The desk switches its center panel to the actual browser preview; the browser window can also be captured by OBS.
Startup reads `/playback/state` immediately; `/idle` remains a playback long poll. Restart the avatar server
after updating this code. Pending speech is reported as busy, rather than incorrectly reporting the server offline.
Add `--twitch channel` for read-only Twitch chat, or `--quiet` to disable local bot cues.
`--headless` is intended for automated checks; the real website can require security verification in that mode.

Shiori has exactly two game tools: `browser` and `vision`. **Browser uses Microsoft's official
[Playwright MCP](https://github.com/microsoft/playwright-mcp), Apache-2.0**, connected in-process through
the official MCP SDK; versions are locked in `package-lock.json`. Browser navigation, snapshots, clicks,
typing and keys use its tools. The adapter adds visible-rule status extraction, exact substring selection,
protected-egg checks, screenshots and a read-only desk preview. It does not inspect hidden game state.

Vision defaults to `claude-haiku-5-5`; `VISION_MODEL` overrides it. Low-confidence results, or a requested
`detailed` recheck, use `claude-sonnet-5-5`. The existing `VOICE_MODEL`, Anthropic key, Guard and Qwen voice
remain in use. Pictures stay in the vision tool; Shiori receives its textual observations. Wordle/moon
lookups use the browser, and Shiori reasons about the puzzles herself. No puzzle engines or stored answers.

The goal is **rules 1–18 simultaneously passing**, then a spoken ending. Rule 19 may appear, but Shiori
does not attempt it. There is no two/three-minute completion target. The entire opening finishes playing
before play begins; the following decision can already be prepared during the opening's final line,
but its tools wait for the whole greeting to finish. During play the next normal decision starts when the previous response's final
spoken line STARTS and its tools are complete, overlapping model generation with actual playback.
Newly verified situations are presented on the matching screen; further screen-changing edits wait for
that presentation to finish, while the next decision can still be prepared during its final line.
Read-only operations do not wait for that scene barrier. Optional explicit cues still time actions within a response.
If tools are pending, a separate tools-disabled context can answer chat or make a timeless aside.
It receives no current password, rule or browser state, and must not narrate an old snapshot as current.
Unsubmitted asides are discarded if the operation finishes before their first line is generated.
The native tool-call/result history stays intact. Short operations get an 800 ms execution grace period; longer ones allow up
to two hosting continuations without chat. A spent topic produces no speech and waits for results or
fresh chat rather than repeatedly calling the model. Game tools remain serialized.

Tool timing is primarily prompted: connected edits/lookups can run immediately without narration.
Omit `after_line` or use `0` for those actions; use `1–3` only to wait for a meaningful spoken beat in that
same response. Later speech can play during the tool. Invalid or blocked explicit cues cannot execute
their action. The original shared Shiori persona is preserved: lazy/chatty, smug, petty, sarcastic and
a sore loser. Game presentation does not override it with a different host's personality. Speech is
mostly direct observation, opinion and reaction; comparisons are occasional small asides rather than
a sustained metaphor or a fictional name for the website. Game dialogue inserts a 300 ms inter-line
pause; this does not change the shared tier-list pauses or split-sentence fragments.
Scene notes track revealed rules and real regressions, plus the last verified game passage for continuity.
Game chat supplies messages without mechanically prescribing a response from a bot role.
The user's transcript is a structural reference only; see [presentation notes](game/PRESENTATION.md).
Normal play defaults to proactive commentary even without new chat. With no speech queued,
after two consecutive tool-only game decisions or a quiet gap of at least four seconds, the next
decision becomes a connected tools-disabled audience passage. The passage must actually start playing before
more silent solving is allowed; empty or Guard-blocked output cannot satisfy it. This cadence does
not require narrating each action and is a silence safeguard, not a fixed one-joke-every-two-moves format.
The browser only acknowledges playback start after Web Audio is unlocked; click **啟用聲音** if needed.
Every decision sees playback state,
new viewer chat and pending Whisper suggestions. Accelerate shortens commentary without skipping puzzles;
Extend requests one conversational detour. Speech and model content are generated live.

Evidence is saved under `game/runs/<timestamp>/`: decisions/tool results, generated audio, playback events,
screenshots and `summary.json`. `completed: true` requires the real page's first 18 rules to pass and the
ending to finish playing. Check `ttsEngines` to distinguish real school Qwen from explicit SAPI development
runs. Custom output and a diagnostic decision limit are available via `--out directory --max-turns N`.

On Windows, if 8080 is a reserved port (`EACCES`), use an available port consistently:

```powershell
$env:PORT = "18080"
$env:AVATAR_URL = "http://localhost:18080"
node avatar/start-school.mjs
# Set AVATAR_URL in the Director terminal too, then run the selected activity.
```

New offline checks (no paid model calls):

```powershell
node avatar/speech-state.check.mjs
node avatar/speech-http.check.mjs
node agent/speech.check.mjs
node game/browser.check.mjs
node game/vision.check.mjs
node game/presentation.check.mjs
node game/agent.check.mjs
```

`plan.md` holds the delivery requirements; `progress.md` records verified progress and remaining blockers.

`npm run check` runs all 18 model-free regression suites, including the existing tier-list/voice/chat/control
checks and the new browser/vision/speech checks. On Windows, `npm run check:desk` additionally exercises the
real desk, Live2D, SAPI playback, the full opening barrier, next-decision overlap with the actual final
spoken line, speech-only hosting during a pending tool, optional speech cues, decoding failure, controls/chat and the
return to tier-list mode. It uses protocol markers and never counts as a cloned-voice/model acceptance run.
The actual validation status and external blockers are recorded in `tests/password-game-validation.json`.

`node tests/audio-unlock.check.mjs` simulates an autoplay lock with a suspended native AudioContext, then
checks actual click-to-enable playback/start/end acknowledgements using a silent local WAV. It calls no LLM or voice model.

`node --env-file=.env tests/presentation-rehearsal.mjs --run` uses the configured Claude model for short
text-only fixed-scenario rehearsals. It saves generated passages for qualitative review, without launching
a browser, TTS or a game. It is separate from the model-free checks and full live acceptance.
