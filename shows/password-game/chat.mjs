// Viewer cues react to observed progress; no puzzle answers and no Shiori dialogue.
const CUES = [
  { user: 'actually_andy', role: 'backseater', text: 'maybe check the old rules before adding more stuff' },
  { user: 'skillissue99', role: 'troll', text: 'the password form is winning this argument' },
  { user: 'dad_joke_dan', role: 'joker', text: 'your password has more requirements than my degree' },
  { user: 'random_tangent', role: 'bait', text: 'would you trust a human with your password' },
  { user: 'saw_it_first', role: 'spoiler', text: 'I have seen this bit before and you are going to hate it' },
];
// enabled: the Control Room's bot chat switch; a cue skipped while it is off is not sent later
export function createGameChat({ inbox, post, quiet = false, enabled = async () => true, log = () => {} }) {
  let highest = 0, index = 0;
  return async observation => {
    const next = Math.max(0, ...(observation.rules || []).map(r => r.number));
    if (quiet || next <= highest) return;
    highest = next;
    if (next < 3 || next % 2 || !await enabled()) return;
    const message = { ...CUES[index++ % CUES.length] };
    await post(message); inbox.add(message); log('bot_chat', message);
  };
}
