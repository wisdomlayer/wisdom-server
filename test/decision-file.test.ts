// The file of a decision: what is written is read back the same, and a mistake is named by its line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDecision, shortIds, TEMPLATE, wholeId, writeDecision, type DecisionFile } from '../src/decision-file.ts';

const S = 'd49ef98a-0dee-4666-8a1a-ba1b971e0f51', NEAR = 'd49ef98a-0dee-4666-8a1a-ba1b971e0f52';

test('a decision as a file, and back', () => {
  const file: DecisionFile = { decision: 3, version: 1, folder: 'sessions', text: { title: 'How do sessions leave the laptop?', turnedDown: ['Live sync: too much hassle'], alsoKnownAs: ['push'], links: [{ type: 'relies-on', to: 'D-5' }, { type: 'carried-out-by', to: '#12' }],
    points: [{ id: 1, text: 'Only when the owner pushes.', why: 'Live is a hassle.', sources: [{ session: S, turn: 30 }, { proposal: 7 }] }, { text: 'Secrets are replaced.', sources: [{ note: 'session of "2026-12-13", in\nthe evening' }] }] }, changed: 'Nobody watched live.' };
  const written = writeDecision(file);
  assert.equal(written, `---
decision: D-3
version: 1
folder: sessions
---
# How do sessions leave the laptop?

- (1) Only when the owner pushes.
  Why: Live is a hassle.
  Source: d49ef98a t30, P-7
- Secrets are replaced.
  Source: note "session of \\"2026-12-13\\", in\\nthe evening"

## Turned down

- Live sync: too much hassle

## Also known as

- push

## Links

- relies-on D-5
- carried-out-by #12

## What changed since

Nobody watched live.
`);
  file.text.points[0].sources[0] = { session: 'd49ef98a', turn: 30 };
  assert.deepEqual(readDecision(written), file);
  assert.deepEqual(readDecision(`\uFEFF${written.replaceAll('\n', '\r\n')}`), file, 'as Windows saves it');
});

test('words that look like the format come back as they were', () => {
  const words = ['Why: x', 'Source: y', '\\Why: z', '(4) not a number', '\\(4) nor this', '- a dash', '## a head', '# one', '---', '', '  in deep', ' why: deep', '<b>', 'plain', '\\', '\\# h', '\tSources: tab'];
  let seed = 7;
  const pick = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const some = () => Array.from({ length: 1 + pick(5) }, () => words[pick(words.length)]).join('\n').trim() || 'x';
  for (let i = 0; i < 3000; i++) {
    const file: DecisionFile = { ...(pick(2) ? { decision: 1 + pick(9), version: 1 + pick(3) } : {}), text: { title: words[pick(3)], links: [], ...(pick(2) ? { turnedDown: [some(), some()] } : {}), points: Array.from({ length: 1 + pick(3) }, () => ({ ...(pick(2) ? { id: 1 + pick(20) } : {}), text: some(), ...(pick(2) ? { why: some() } : {}), sources: pick(2) ? [{ session: 'abcdefgh', turn: 1 + pick(9) }] : [] })) }, ...(pick(2) ? { changed: some() } : {}) };
    assert.deepEqual(readDecision(writeDecision(file)), file, writeDecision(file));
  }
});

test('a mistake is named by its line', () => {
  const ok = '# Q?\n\n- One.\n';
  for (const [text, says] of [['', /question this answers is missing/], [TEMPLATE, /^line 2: name the folder/], [TEMPLATE.replace(/^folder.*\n/m, '').replace('<session> t<turn>', 'abcdefgh t1'), /^line 5: this point still has/], ['# Q?\n', /decides nothing/], ['One.', /^line 1: first comes the question/],
    [`${ok}and more`, /^line 4: this line has no place/], [`${ok}  Source: t4\n`, /^line 4: a source is a session and a turn/], [`${ok}  Source: abcdefgh t1 t2\n`, /^line 4: a source/], [`${ok}  Why: a\n  Why: b\n`, /^line 5: .*two reasons/], [`${ok}\n# Another?\n`, /^line 5: one file/], [`${ok}## Notes\n`, /^line 4: there is no part called Notes/],
    [`${ok}## Links\n- D-5\n`, /^line 5: a link is written/], ['---\nstate: current\n---\n', /^line 2: there is no state:/], ['---\ndecision: 3\n---\n', /^line 2: decision: is written D-3/], ['---\nfolder: x\n', /has no end/], ['#\0 \0', /UTF-8/]] as [string, RegExp][]) assert.throws(() => readDecision(text), (e: Error) => says.test(e.message) || assert.fail(`${JSON.stringify(text)}: ${e.message}`));
});

test('sessions are named by as little as tells them apart', () => {
  assert.deepEqual([S, 'aaaaaaaa-1'].map(shortIds([S, 'aaaaaaaa-1'])), ['d49ef98a', 'aaaaaaaa']);
  assert.deepEqual([S, NEAR].map(shortIds([S, NEAR])), [S, NEAR]);
  assert.deepEqual([wholeId('d49ef98a', [S, S]), wholeId('d49ef98a', [S, NEAR]), wholeId('ffffffff', [S]), wholeId(S, [S, `${S}-2`])], [S, 'd49ef98a', 'ffffffff', S]);
});
