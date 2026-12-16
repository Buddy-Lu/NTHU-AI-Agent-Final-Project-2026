// The tier board's state. The avatar server holds it; board.html only draws it.
//   moves: { action: "arm", card, tier }  the director picks the card and where it will land (a scripted tier)
//          { action: "grab" }             she picks the armed card up
//          { action: "hover", tier }      she waves it over a tier, any tier
//          { action: "place" }            it drops into the armed tier, wherever she was waving it
//          { action: "reset" }            every card back to the pool
// Try the page (avatar server running): node stage/server/board.mjs [card id ...]
import { pathToFileURL } from 'node:url';
import { loadScript, showOrder, TIERS } from '../../shows/tier-list/lineup.mjs';

export const ACTIONS = ['arm', 'grab', 'hover', 'place', 'reset'];

// The moves that came with one spoken clip, spread over its length so each can be seen.
export async function playMoves(board, moves, ms, changed, sleep = t => new Promise(done => setTimeout(done, t))) {
  for (const [i, m] of moves.entries()) {
    if (i && ms) await sleep(ms / moves.length);
    const err = board.move(m);
    if (err) console.warn(`board: ${err}`); else changed();
  }
}

export function createBoard(script = loadScript()) {
  const cards = showOrder(script);
  let tiers, armed, held, over;
  const reset = () => { tiers = Object.fromEntries(TIERS.map(t => [t, []])); armed = held = over = null; };
  reset();

  // everything the page needs to draw
  const state = () => ({
    cards: cards.map(({ id, name, logo, segment }) => ({ id, name, logo, segment })),
    tiers: structuredClone(tiers), held, over,
  });

  // -> null if the move was made, else why not. A refused move changes nothing.
  function move({ action, card, tier } = {}) {
    if (!ACTIONS.includes(action)) return `action must be one of ${ACTIONS.join(', ')}`;
    if (action === 'reset') return reset(), null;
    if (action === 'arm') {
      const c = cards.find(x => x.id === card);
      if (!c) return `unknown card ${card}`;
      if (tier !== c.first_tier && tier !== c.final_tier) return `${card} is not scripted for tier ${tier}`;
      armed = { card, tier };
      held = over = null;
      return null;
    }
    if (!armed) return `no card is armed for ${action}`;
    if (action === 'grab') held = armed.card;
    if (action === 'hover') {
      if (!TIERS.includes(tier)) return `unknown tier ${tier}`;
      held = armed.card;
      over = tier;
    }
    if (action === 'place') {
      for (const t of TIERS) tiers[t] = tiers[t].filter(id => id !== armed.card);
      tiers[armed.tier].push(armed.card);
      armed = held = over = null;
    }
    return null;
  }

  return { state, move };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.env.AVATAR_URL || 'http://localhost:8080';
  const wait = ms => new Promise(done => setTimeout(done, ms));
  const post = async body => {
    const r = await fetch(`${base}/board`, { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`/board ${r.status}: ${await r.text()}`);
  };
  const only = process.argv.slice(2);
  const cards = showOrder(loadScript()).filter(c => !only.length || only.includes(c.id));
  await post({ action: 'reset' });
  for (const c of cards) {
    // first placing, then the move chat "wins"
    for (const tier of new Set([c.first_tier, c.final_tier])) {
      console.log(`${c.name} -> ${tier}`);
      await post({ action: 'arm', card: c.id, tier });
      await post({ action: 'grab' }); await wait(500);
      for (const t of ['S', 'F', 'B']) { await post({ action: 'hover', tier: t }); await wait(450); }
      await post({ action: 'place' }); await wait(700);
    }
  }
}
