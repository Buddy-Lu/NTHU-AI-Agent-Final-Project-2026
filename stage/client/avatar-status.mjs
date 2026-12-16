// Read connectivity/playback immediately. /idle is a long poll, not a health check.
export async function readAvatarStatus(base, { request = fetch, timeoutMs = 5000 } = {}) {
  let response;
  try {
    response = await request(`${base}/playback/state`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new Error(`Cannot reach the avatar server (${base}). Start it with node stage/tts/start-school.mjs and check AVATAR_URL.`, { cause: error });
  }
  if (response.status === 404)
    throw new Error(`Avatar server is running (${base}) but needs an update. Stop the old avatar server with Ctrl+C, then restart node stage/tts/start-school.mjs.`);
  if (!response.ok) throw new Error(`Avatar status returned HTTP ${response.status} (${base}); the server is reachable.`);
  let state;
  try { state = await response.json(); } catch { throw new Error(`Avatar status is not valid JSON (${base}); check AVATAR_URL.`); }
  if (typeof state?.idle !== 'boolean' || !Number.isInteger(state.pages) || state.pages < 0)
    throw new Error(`Unexpected avatar status (${base}); restart the avatar server with the updated code.`);
  return state;
}
