# Shiori browser-game delivery

- Keep the tier-list entrypoint and existing voice/avatar/chat/control behavior.
- Add `director/password-game.mjs`: Shiori has exactly two tools, `browser` (Microsoft Playwright MCP) and `vision` (fast Claude image reader, configurable; Sonnet fallback). Native tool loop, no scripted answers or puzzle engines.
- Restore and preserve the original shared PERSONA exactly. Reference only conversational timing; mostly direct language, sparse small comparisons, no recurring allegory or renamed website. Add a 300 ms pause between game dialogue lines without stretching words or pausing multipart fragments.
- Start the next decision when the previous response's last actual spoken line STARTS. If tools are complete, resume normal play; while tools remain pending, allow only chat replies with tools disabled. No new chat means no model call; uninteresting chat may produce no speech. Serialize game tools and preserve valid tool-call/result history while chat uses a separate context. Keep real start/end acknowledgements and failed-anchor protection.
- New verified situations get current-state commentary before another screen-changing edit. Next decisions still prefetch at final-line START; changing actions wait for prior scene speech to finish. Read-only/connected operations and explicit optional after_line cues remain available. Do not narrate a frozen old state during tools.
- Pending-tool chat/hosting may only use timeless asides and historical dialogue, not live game/password/rule data. Drop an unsubmitted hosting response if its tool has completed. Keep bounded interludes, valid native history, proactive speech fallback and actual playback checks. Use short model-only rehearsals; no autonomous full game.
- Play the real https://neal.fun/password-game/ from blank until rules 1–18 all pass simultaneously; preserve Paul and stop before attempting rule 19. Use visible DOM/text and screenshots only; lookups through the browser.
- Show game preview and progress in the existing desk; keep Twitch, bots, whispers, accelerate/extend and natural opening/ending.
- Validate meaningful synchronization/failure cases, run all existing offline/HTTP checks, then at least two real model/game runs including cloned Qwen voice. Save evidence and document actual limitations. Never label unverified work complete.
- External browser dependency: https://github.com/microsoft/playwright-mcp (Apache-2.0). Default image model `claude-haiku-5-5`, fallback `claude-sonnet-5-5`; keep existing `VOICE_MODEL`.

## Order
1. Install/browser adapter + visible-page observation + vision.
2. Per-line playback acknowledgement and speech queue.
3. Agent/director + controls, chat, desk preview.
4. Offline regression, real browser/model/Qwen runs, repair and evidence.
