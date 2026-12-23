<div align="center">

<img src="docs/images/shiori-avatar.png" alt="Shiori" width="180">

# Shiori

**Hi, I'm Shiori, the smartest AI VTuber in the world!** I chat, I joke, and I roast.

Group 11 final project for *Hands-on Introduction to Agentic AI* (NTHU, Fall 2026)

[![Node 24](https://img.shields.io/badge/node-24-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Brain: Claude Sonnet 5.5](https://img.shields.io/badge/brain-Claude%20Sonnet%205.5-D97757?logo=anthropic&logoColor=white)](https://www.anthropic.com/claude)
[![Eyes: Claude Haiku 5.5](https://img.shields.io/badge/eyes-Claude%20Haiku%205.5-D97757?logo=anthropic&logoColor=white)](https://www.anthropic.com/claude)
[![Voice: Qwen3-TTS 1.7B](https://img.shields.io/badge/voice-Qwen3--TTS%201.7B-615CED)](https://github.com/QwenLM/Qwen3-TTS)
[![Live2D](https://img.shields.io/badge/avatar-Live2D-FF4B75)](https://www.live2d.com/)
[![Playwright MCP](https://img.shields.io/badge/browser-Playwright%20MCP-2EAD33?logo=playwright&logoColor=white)](https://github.com/microsoft/playwright-mcp)
[![GitHub stars](https://img.shields.io/github/stars/Buddy-Lu/NTHU-AI-Agent-Final-Project-2026?style=social)](https://github.com/Buddy-Lu/NTHU-AI-Agent-Final-Project-2026/stargazers)

<img src="docs/images/intro.gif" alt="Shiori's intro: chat, joke, roast" width="720">

</div>

## About her

Shiori is a bratty AI streamer with a Live2D avatar and a young English voice. She plans the whole stream ahead, plays it out live, reads chat, and roasts it. From a control room you can tell her to speed up, stretch a segment, or whisper her an idea mid-stream. The full demo plan is in [`resources/spec/spec.pdf`](resources/spec/spec.pdf).

She plays two games:

<table>
  <tr>
    <td width="50%"><img src="docs/images/tier-list.jpg" alt="Tier list stream"></td>
    <td width="50%"><img src="docs/images/password-game.jpg" alt="The Password Game"></td>
  </tr>
  <tr>
    <td align="center"><b>AI model tier list</b><br>She ranks 20+ major LLMs with biased hot takes and fights with chat.</td>
    <td align="center"><b><a href="https://neal.fun/password-game/">The Password Game</a></b><br>She plays it in a real browser and looks at the screen with her own eyes.</td>
  </tr>
</table>

## How she works

<table>
  <tr>
    <td width="50%"><img src="docs/images/multiagent.jpg" alt="Multiagent and task management"></td>
    <td width="50%"><img src="docs/images/architecture.jpg" alt="Agent flow architecture"></td>
  </tr>
  <tr>
    <td align="center"><b>Who does what</b><br>Sonnet is her brain, Haiku her eyes, Qwen3-TTS her voice. A plain-code Director runs the show.</td>
    <td align="center"><b>Agent flow</b><br>Chat, the control room, her mood and her persona DB feed one decision layer.</td>
  </tr>
  <tr>
    <td><img src="docs/images/avatar-control.jpg" alt="Avatar control tags"></td>
    <td><img src="docs/images/control-room.jpg" alt="The control room"></td>
  </tr>
  <tr>
    <td align="center"><b>Avatar tags</b><br>Tags in her lines drive her face, gestures and outfit.</td>
    <td align="center"><b>The control room</b><br>Speed up, extend, or whisper to her while she is live.</td>
  </tr>
</table>

<p align="center"><img src="docs/images/models-and-tools.jpg" alt="Models we used and tools we created" width="720"></p>

Her Live2D model is "Alexia" by Kyoki Studio.

## What's here

| Folder | What it is |
|---|---|
| `shiori/` | Who she is, shared by every show: the persona, the voice LLM (`voice.mjs`, Claude Sonnet 5.5 by default, `VOICE_MODEL` overrides) that writes her tagged lines, and the speech queue (`speech.mjs`). |
| `chat/` | Her audience: real Twitch and YouTube viewers (`twitch.mjs`, `youtube.mjs`) and scripted bot viewers (`bots.mjs`). |
| `stage/server/` | The avatar server (`serve.mjs`) every show talks to: tool catalog, playback, tier board, Director control state. |
| `stage/client/` | What a show uses to call the server: control client and status check. |
| `stage/pages/` | The console (`index.html`), Live2D renderer (`avatar.html`), board, chat and subtitle pages, served at `/`. |
| `stage/tts/` | Qwen3-TTS through Colab (`COLAB.md`) or the school GPU (`SCHOOL.md`, Python server in `school/`). |
| `stage/assets/` | The Alexia Live2D model (`live2d/`), pre-recorded laughs and screams (`sfx/`), and her voice clone (`voice-clone/`). |
| `shows/tier-list/` | The tier-list stream: Director, mood meters, and the lineup of cards and chat cues. |
| `shows/password-game/` | The Password Game: entry point `main.mjs`, game agent, Playwright browser, vision. |
| `shows/skits/` | Pre-scripted skits recorded through a portable OBS. |
| `resources/tts-samples/` | TTS engine and voice comparisons. Open `index.html` to listen. |
| `resources/spec/` | The demo spec (LaTeX). Build it with `build.cmd` (XeLaTeX). |
| `resources/research/`, `resources/transcript/` | Notes on Neuro-sama and the streamer transcripts used for her speaking style. |

## Run

Needs Node 24 and an Anthropic API key.

```
npm install
echo ANTHROPIC_API_KEY=sk-ant-... > .env
```

1. Start Shiori's voice on the school GPU: follow [`stage/tts/SCHOOL.md`](stage/tts/SCHOOL.md). It loads CustomVoice with the saved Shiori speaker in `stage/assets/voice-clone/`; each line accepts a delivery style and no Base preprocessing is needed. The earlier Colab setup remains documented in [`stage/tts/COLAB.md`](stage/tts/COLAB.md).
2. Start the prepared school-backed avatar: `node stage/tts/start-school.mjs`, then open http://localhost:8080 and click **Enable audio**. This loads the private `.env` and checks the remote service before starting. The model, tier board, chat and controls are all on this page.
3. Make her talk:
   ```
   node shiori/voice.mjs "rant about Grok 4.7"
   ```
   Add `--dry` to print her lines without speaking.

### The console

Open http://localhost:8080. The middle shows the broadcast picture (chat, board or game, Shiori, subtitles), laid out like the OBS scene. Its Shiori only watches: the voice always plays on the player page, which is OBS's avatar source (or a standalone `/avatar.html`, clicked once). The server sends speech to one player page; clicking another standalone avatar page takes over after the queued speech finishes.

The island on the right has two modes:
- **Before show**: pick the show (Tier List or Password Game), set her look (expression, outfit, effects, gesture), test the voice (`(happy) Hello chat` says it in that delivery), then **Start**. Start launches the show from the server (its log goes to the server terminal) and turns red if the server or the voice is not ready.
- **Live**: **Extend** and **Speed up**, the current segment and card, and **Whisper**.

The gear (bottom right) shows the server, the show, the voice and YouTube chat, with a red dot when one is down. Paste the YouTube live URL there before Start, and switch bot chat on or off. The clock under Now counts from the show's start against 10 minutes, plus 1 minute per Extend (a rough plan).

For manual voice/expression tests without the console, use <http://localhost:8080/avatar.html>. Its **Say** box reads your text directly without an Anthropic API key. `/avatar.html`, `/board.html`, `/game.html` (the Password Game browser, over the board), `/chat.html` and `/subtitles.html` are the OBS sources. Subtitles show her English line.

A show that crashes is started again on the same stream; only a finished show ends the stream. **Stop show** (Live tab, click twice) ends the show without a restart. The stream ends with the show only if Start began it; a stream started in OBS first (Manage Broadcast → Create broadcast and start streaming) stays live. The OBS scene **Console** streams the whole console page.

Chat without YouTube: people type on `/talk.html` and the running show answers them like YouTube chat (`chat/local.mjs`). For phones on the same network, run `node stage/server/talk-proxy.mjs`; it prints `http://<this computer>:8081/` and passes on only the chat page, never the console.

`TTS_ENGINE` picks the voice backend: `school` (set by `start-school.mjs`) or `colab` (the default for `node stage/server/serve.mjs`, see [`stage/tts/COLAB.md`](stage/tts/COLAB.md)).

Generating new dialogue with `shiori/voice.mjs` still requires an Anthropic API key. **`--dry` skips speech playback but still calls the LLM.**

## Control Room

Restart the avatar server after updating, then open <http://localhost:8080/> and press **Start**. A show can also be started by hand, for example:

```
node shows/tier-list/director.mjs astra sol mistral qwen kimi
```

This runs five real LLM-driven cards across two segments. The usual Anthropic key and TTS configuration are required. There is no preset-dialogue demo mode. `--dry` still calls the LLM, but runs without the avatar server or interactive control room.

Both the server and Director default to port **8080**. If an earlier test terminal still has overrides, set `$env:PORT = "8080"` for the server and `$env:AVATAR_URL = "http://localhost:8080"` for the Director.

**Speed up segment** lets the current generated/queued turn finish, then ranks the remaining cards in that segment with at most one LLM-generated line each. It skips unstarted chat reactions and tangents, settles flip cards in their final tier, and returns to normal pacing in the next segment. A chat wait already in progress finishes before the command applies. The UI distinguishes a pending request from active acceleration.

The server accepts one active Director. Old-segment commands are refused; duplicate requests do not queue extra work. Progress updates after playback completes. Playback timeout or delivery errors stop the show; a missing Director heartbeat disables controls after 20 seconds. The control page reconnects and receives the latest state when refreshed.

**Extend segment** adds one extra LLM-generated story/reflection after that segment's cards, with no board changes. It also increases subsequent chat waits in that segment from 5 to 8 seconds. Each segment can be extended once; the next segment returns to normal pacing. An already-running chat wait or speech turn is not interrupted. If acceleration is requested before the extra turn starts, the pending extension is cancelled.

**Whisper** queues an operator suggestion for the next LLM turn that has not started yet. Shiori may follow, ignore or mock it while keeping her persona, safety rules and scripted board targets. The raw note is never posted to chat or sent directly to TTS. The control room shows queued/delivered/cancelled notes and restores their status on refresh. Notes are limited to 500 characters, with at most five waiting; the same submission ID cannot enqueue duplicates. Delivery is claimed atomically by run and turn, so a retry cannot consume a second batch. Notes sent after a turn starts wait for the following turn; the ending accepts no new notes. All notes are kept in memory only and pending notes are cancelled if the run stops.


## The Password Game

Choose one activity before going live. The tier-list command above is unchanged. For the real browser game:

```powershell
npm install
npx playwright install chromium
node stage/tts/start-school.mjs
# In another terminal:
node shows/password-game/main.mjs
```

The game Director opens a separate browser on <https://neal.fun/password-game/>. If no avatar page is open,
it also opens the integrated desk and enables sound. An already-open desk must have sound enabled.
The desk switches its center panel to the actual browser preview; the browser window can also be captured by OBS.
Startup reads `/playback/state` immediately; `/idle` remains a playback long poll. Restart the avatar server
after updating this code. Pending speech is reported as busy, rather than incorrectly reporting the server offline.
Add `--twitch channel` for read-only Twitch chat, `--youtube <video url>` for read-only YouTube live chat
(needs `YOUTUBE_API_KEY` in `.env`; the tier list Director takes both flags too), or `--quiet` to disable local bot cues.
`--headless` is intended for automated checks; the real website can require security verification in that mode.

Shiori has exactly two game tools: `browser` and `vision`. **Browser uses Microsoft's official
[Playwright MCP](https://github.com/microsoft/playwright-mcp), Apache-2.0**, connected in-process through
the official MCP SDK; versions are locked in `package-lock.json`. Browser navigation, snapshots, clicks,
typing and keys use its tools. The adapter adds visible-rule status extraction, exact substring selection,
protected-egg checks, screenshots and a read-only desk preview. It does not inspect hidden game state.

Vision defaults to `claude-haiku-5-5`; `VISION_MODEL` overrides it. Low-confidence results, or a requested
`detailed` recheck, use `claude-sonnet-5-5`. The existing `VOICE_MODEL`, Anthropic key and Qwen voice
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
The user's transcript is a structural reference only; see [presentation notes](shows/password-game/PRESENTATION.md).
Normal play defaults to proactive commentary even without new chat. With no speech queued,
after two consecutive tool-only game decisions or a quiet gap of at least four seconds, the next
decision becomes a connected tools-disabled audience passage. The passage must actually start playing before
more silent solving is allowed; empty output cannot satisfy it. This cadence does
not require narrating each action and is a silence safeguard, not a fixed one-joke-every-two-moves format.
The browser only acknowledges playback start after Web Audio is unlocked; click **Enable audio** if needed.
Every decision sees playback state,
new viewer chat and pending Whisper suggestions. Accelerate shortens commentary without skipping puzzles;
Extend requests one conversational detour. Speech and model content are generated live.

Evidence is saved under `output/password-game/<timestamp>/`: decisions/tool results, generated audio, playback events,
screenshots and `summary.json`. `completed: true` requires the real page's first 18 rules to pass and the
ending to finish playing. `ttsEngines` records which voice backend was used. Custom output and a diagnostic decision limit are available via `--out directory --max-turns N`.

On Windows, if 8080 is a reserved port (`EACCES`), use an available port consistently:

```powershell
$env:PORT = "18080"
$env:AVATAR_URL = "http://localhost:18080"
node stage/tts/start-school.mjs
# Set AVATAR_URL in the Director terminal too, then run the selected activity.
```

`resources/plan.md` holds the delivery requirements; `resources/progress.md` records verified progress and remaining blockers.

## License

The code is released under the [MIT License](LICENSE). It does not cover these parts, most of which belong to other people:

- **The Live2D model "Alexia"** in `stage/assets/live2d/`, by Kyoki Studio, and the images of her in `docs/images/` and `stage/assets/console/`. Get the model from its creator and follow their terms.
- **Fonts**: Fredoka and Noto Serif CJK, under the SIL Open Font License 1.1.
- **Collected text**: the transcripts in `resources/transcript/`, and the jokes and facts in `shiori/persona.json` and `shows/tier-list/lineup.json` that name an outside source.
- **Sound clips** in `stage/assets/sfx/`.
- **Logos and product names** shown on the tier board, which belong to their owners.
