// script.json: the fixed tier list (segments, cards, cues). See the data diagram in resources/spec/diagrams.
import { readFileSync } from 'node:fs';
import { checkCues } from '../../chat/bots.mjs';

export const TIERS = ['S', 'A', 'B', 'C', 'D', 'F'];

export const loadScript = (file = new URL('./lineup.json', import.meta.url)) => JSON.parse(readFileSync(file, 'utf8'));

// the cards in show order: segment by segment, in each segment's own order
export const showOrder = ({ segments, cards }) =>
  [...segments].sort((a, b) => a.order - b.order).flatMap(s => s.cards.map(id => cards.find(c => c.id === id)));

// -> list of problems ([] = fine)
export function checkScript({ segments = [], cards = [], cues = [] }) {
  const ids = cards.map(c => c.id);
  const listed = segments.flatMap(s => s.cards);
  const problems = [
    ...ids.filter((id, i) => ids.indexOf(id) !== i).map(id => `duplicate card ${id}`),
    ...listed.filter(id => !ids.includes(id)).map(id => `segment lists unknown card ${id}`),
  ];
  for (const c of cards) {
    const seg = segments.find(s => s.id === c.segment);
    const paused = cues.some(q => q.card === c.id && q.phase === 'pause');
    problems.push(...[
      !c.name && 'no name',
      !(seg && seg.cards[c.order - 1] === c.id && listed.filter(id => id === c.id).length === 1) && 'segment and order do not match the segment list',
      !(TIERS.includes(c.first_tier) && TIERS.includes(c.final_tier)) && 'unknown tier',
      !c.angle && 'no angle',
      !(c.facts?.length === 2) && 'needs 2 facts',
      !c.tags?.length && 'no tags',
      // chat is what makes her react: quiet cards get a story instead, every other card needs pause cues
      // fast cards are a lightning round: placed in one short turn, with no chat (their cues are not played)
      c.fast && c.quiet && 'fast card cannot be quiet',
      c.fast && c.first_tier !== c.final_tier && 'fast card cannot flip',
      c.quiet && paused && 'quiet card has pause cues',
      !c.quiet && !c.fast && !paused && 'no pause cues but not marked quiet or fast',
      c.quiet && c.first_tier !== c.final_tier && 'quiet card cannot flip',
    ].filter(Boolean).map(p => `card ${c.id}: ${p}`));
  }
  return [...problems, ...checkCues(cues, ids)];
}
