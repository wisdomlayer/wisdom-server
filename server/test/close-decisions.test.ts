import test from 'node:test';
import assert from 'node:assert/strict';
import { closeDecisions } from '../src/close-decisions.ts';
import { ASKED, KNOWN, type Asked, type Known } from './data/close-decisions.ts';

const REPO = 'repo-test-1234';
const text = ({ title, points, aka }: Known | Asked) => ({ title, alsoKnownAs: aka, points: points.map((text, i) => ({ id: i + 1, text, sources: [] })), links: [] });
const among = KNOWN.map(d => ({ number: d.n, version: { n: 1, ...text(d) } }));

/** How many it had to bring up it did, and what it brought up for nothing. */
function measure(asked: Asked[], of = (_: Asked) => among) {
  const close = closeDecisions(), missed: string[] = [], noise: string[] = [];
  for (const a of asked) {
    const found = close(REPO, text(a), of(a)).map(c => c.number);
    if (a.must.some(n => !found.includes(n))) missed.push(a.title);
    noise.push(...found.filter(n => !a.must.includes(n) && !a.may?.includes(n)).map(n => `${a.title} ${n}`));
  }
  return { missed, noise };
}

test('it brings up what a proposal goes against, in other words, and little else', () => {
  // Two of twenty share next to no word with the decision they are about. If one is found one day, lower this.
  const { missed, noise } = measure(ASKED);
  assert.deepEqual(missed.length <= 2 && noise.length <= 5, true, JSON.stringify({ missed, noise }, null, 1));
  assert.ok(measure(ASKED.filter(a => a.held)).missed.length <= 1, 'those it was not tuned with');
  const alone = measure(ASKED.filter(a => a.must.length), a => among.filter(x => a.must.includes(x.number) || x.number % 7 === 1));
  assert.ok(alone.missed.length <= 2, `the same where a project has only a few: ${alone.missed}`);
});

test('the same decision again is always found, first, whatever else the draft says', () => {
  const close = closeDecisions();
  for (const d of KNOWN) assert.equal(close(REPO, text(d), among)[0].number, d.n, d.title);
  const long = { title: 'What changes for the summer release?', points: [{ id: 1, text: 'The colours are new. Invoices are sent weekly. A shared session is sent live to whoever may watch it. The office is closed in August.' }, ...Array.from({ length: 9 }, (_, i) => ({ id: i + 2, text: `Unrelated matter ${i} about lunch and parking.` }))] };
  const found = close(REPO, long, among).find(c => c.number === 11);
  assert.deepEqual(found?.points, [1], 'one sentence in a long draft, and the point it is close to');
});

test('only what holds now is compared: a version that was replaced is forgotten', () => {
  const close = closeDecisions(), one = (n: number, t: string) => [{ number: 1, version: { n, title: 'Which colour?', points: [{ id: 1, text: t, sources: [] }], links: [], turnedDown: ['Vermilion'] } }];
  const ask = (t: string, a) => close(REPO, { title: 'Is it right?', points: [{ id: 1, text: t }] }, a).length;
  assert.equal(ask('Turquoise buttons', one(1, 'Turquoise buttons.')), 1);
  assert.equal(ask('Turquoise buttons', one(2, 'Crimson lines.')), 0);
  assert.equal(ask('Vermilion', one(2, 'Crimson lines.')), 1, 'what was turned down is close too');
  assert.equal(ask('Crimson lines', []), 0);
});

test('a long draft among many decisions is checked in good time', () => {
  const close = closeDecisions(), words = ['session', 'server', 'owner', 'search', 'commit', 'turn', 'push', 'copy', 'token', 'folder', 'review', 'agent'], some = (n: number, seed: number) => Array.from({ length: n }, (_, i) => `${words[(seed * 7 + i * 5) % 12]}${(seed + i) % 40}`).join(' ');
  const many = Array.from({ length: 300 }, (_, n) => ({ number: n + 1, version: { n: 1, title: some(6, n), points: Array.from({ length: 5 }, (_, i) => ({ id: i + 1, text: some(15, n + i), sources: [] })), links: [] } }));
  const draft = { title: some(8, 3), alsoKnownAs: Array.from({ length: 20 }, (_, i) => some(3, i)), points: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, text: `${some(20, i)}. ${some(20, i + 9)}.` })) };
  close(REPO, { title: 'x', points: [] }, many);
  const began = performance.now();
  close(REPO, draft, many);
  const took = performance.now() - began;
  assert.ok(took < 3000, `${Math.round(took)} ms`);
});
