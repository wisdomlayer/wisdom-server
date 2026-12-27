import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSession } from '../src/outline.ts';
import { readTurns } from '../src/turns.ts';
import { askedIn, wordIndex } from '../src/words.ts';
import { A, B, names, record, recording, refs, sendItem, sha, start } from '../../test/helpers/recorded.ts';

const texts = (l: any) => l.items.map(i => i.snippet && `${i.snippet.where}: ${i.snippet.text}`);
const under = (item: any) => (item.inside ?? []).map(i => i.ref);

test('words: names in code are found by their parts, a name typed whole first of all, and typed questions as they are', () => {
  const index = wordIndex(), all = new Set(['x']), find = (q: string, labels = all) => index.search(askedIn(q), labels).hits.map(h => h.place);
  index.put('x', [{ level: 'change', place: 'camel', code: 'const tokenExpiry = 1;' }, { level: 'change', place: 'snake', code: 'token_expiry = 1' }, { level: 'turn', place: 'prose', head: 'when is the expiry of a token' }, { level: 'turn', place: 'far', body: `token ${'word '.repeat(40)} expiry` }, { level: 'turn', place: 'other', head: 'Refunding orders' }]);
  assert.deepEqual(find('token expiry').sort(), ['camel', 'far', 'prose', 'snake']);
  assert.equal(find('token expiry')[0], 'prose', 'a request counts most');
  assert.equal(find('token expiry').at(-1), 'far', 'words far apart count least');
  assert.deepEqual(find('tokenExpiry'), ['camel', 'snake'], 'as typed, then written another way');
  assert.deepEqual(find('why was the refund made?'), ['other'], 'other forms of a word, and nothing for the words around it');
  assert.deepEqual(find('refu'), ['other'], 'the start of a word, where nothing has all of it');
  assert.deepEqual(find('"expiry of a token"'), ['prose']);
  assert.deepEqual([find('AND OR NOT ( " *'), find('* ^ - :'), find('')], [[], [], []], 'nothing typed is taken as an instruction');
  assert.deepEqual(find('token', new Set()), []);
  index.put('x', [{ level: 'turn', place: 'new', head: 'token' }]);
  assert.deepEqual(find('token'), ['new'], 'put again: in place of what was there');
  index.drop('x');
  assert.deepEqual([find('token'), index.size()], [[], 0]);
});

test('what others hold never moves a rank', () => {
  const index = wordIndex(), mine = new Set(['mine']), scores = () => index.search(askedIn('stripe refund'), mine).hits.map(h => [h.place, h.score.toFixed(3)]);
  index.put('mine', [{ level: 'turn', place: '1', head: 'stripe key' }, { level: 'turn', place: '2', head: 'refund key' }, { level: 'turn', place: '3', head: 'refund again' }, { level: 'turn', place: '4', head: 'other' }]);
  const before = scores();
  index.put('theirs', Array.from({ length: 50 }, (_, i) => ({ level: 'turn' as const, place: `${i}`, head: 'stripe key' })));
  assert.deepEqual(scores().map(s => s[0]), before.map(s => s[0]));
  assert.equal(before[0][0], '1', 'the rarer word, in what they may read');
});

test('a session\'s words: replies and commands, never output; not what git or a tool brought in', () => {
  const { outline, text } = readSession(recording('sess-0001', 1, [
    ['Merge main', { tool: 'Bash', command: 'cd x && git -C . merge origin/main', edits: ['theirs.js'], code: 'foreign' }, { says: 'Merged it.' }],
    ['Go on', { tool: 'Bash', command: 'git checkout -b new && node make.js', edits: ['ours.js', 'package-lock.json'], code: 'written' }]]));
  assert.deepEqual(outline.changes.map(c => [c.path, c.git]), [['theirs.js', 'merge'], ['ours.js', undefined], ['package-lock.json', undefined]]);
  assert.deepEqual(text.changes.map(c => c.code), ['', 'old\nwritten\nmore', '']);
  assert.deepEqual([text.turns[0].reply, text.turns[0].commands.length, JSON.stringify(text).includes('SECRET')], ['Merged it.', 1, false]);
});

test('a session Wisdom only found later, or a turn that was stopped: the reply is in the transcript, the date in the record', () => {
  const said = (text: string, uuid: string) => JSON.stringify({ uuid, message: { role: 'assistant', content: [{ type: 'text', text }] } });
  const lines = [said('Looking — first', 'a'), said('It cost ₹134.', 'b'), JSON.stringify({ uuid: 'c', message: { content: [{ type: 'tool_use', name: 'Bash' }] } })];
  let offset = 0;
  const sources = lines.map((l, i) => { const at = offset; offset += Buffer.byteLength(l) + 1; return { type: 'source_record', role: 'assistant', id: `s${i}`, requestId: 'r1', summary: 'cut', sourceOffset: at, sourceLength: Buffer.byteLength(l) + 1 }; });
  const file = zlib.gzipSync([{ kind: 'wisdom-share', format: 1 }, { kind: 'record', record: { type: 'input', id: 'r1', inputBasis: 'session-file', sourceTimestamp: '2026-12-01T10:00:00Z', observedAt: '2026-12-09T10:00:00Z', summary: 'What did it cost?' } },
    ...sources.map(record => ({ kind: 'record', record })), { kind: 'file', path: 'native-session.jsonl', encoding: 'utf8', content: lines.join('\n') + '\n' }].map(l => JSON.stringify(l)).join('\n'));
  assert.deepEqual(readTurns(file).map(t => [t.at, t.reply]), [['2026-12-01T10:00:00Z', 'It cost ₹134.']]);
  const { outline, text } = readSession(file);
  assert.deepEqual([outline.turns[0].at, text.turns[0].reply], ['2026-12-01T10:00:00Z', 'It cost ₹134.']);
});

test('what asks for an answer is not what it is about, and reading Wisdom is not work', () => {
  assert.deepEqual(askedIn('Which commit added live, and which PR merged it?').words.map(w => w.text), ['added', 'live', 'merged']);
  assert.deepEqual(askedIn('which commit').words.map(w => w.text), ['commit']);
  const { text } = readSession(recording('sess-0001', 1, [['Look', { tool: 'Bash', command: 'cd ../x && wisdom glance --search "stripe"' }, { tool: 'Bash', command: 'wisdom-enterprise search stripe' }, { tool: 'Bash', command: 'wisdom server search stripe' }, { tool: 'Bash', command: 'npm test' }]]));
  assert.deepEqual(text.turns[0].commands, ['npm test']);
});

/** As `start`, with words at every level: only the pull request's description says "idempotent". */
async function told(t) {
  const s = await start(t), pull = s.gh.repos[0].pulls[0];
  Object.assign(pull, { body: 'Makes refunds idempotent, for the Zürich ledger.', updatedAt: '2026-12-02T10:00:00Z' });
  await sendItem(s.app, A, 'session', 'recorder-1/sess-0003', { 'meta.json': JSON.stringify({ identity: { name: 'Ravi K' } }), 'session.wisdom-share': recording('sess-0003', 2, [
    ['Why does the export time out?', { says: 'The nightly export reads every invoice at once. I will page it.' }, { edits: ['src/export.js'], code: 'const invoicePageSize = 500;' }], ['thanks', { says: 'Done.' }]]) });
  await sendItem(s.app, A, 'record', sha(3), record(3, 2, 'Page the export', 1, ['t1/c1'], [{ path: 'src/export.js', operation: 'modify', chain: [0], pieces: [{ steps: [0], unexplained: 0 }] }], 'sess-0003'));
  s.gh.repos[0].branches.main.unshift({ sha: sha(3), message: 'Page the export\n\nInvoices no longer time out.' }, { sha: sha(4), message: 'Bump the linter\n\nNo session made this.' });
  const find = async (q: string, more: Record<string, string> = {}, who = s.asha) => (await who('search', { q, repo: A, ...more })).body;
  return { ...s, find };
}

test('all levels are searched at once, and what is found stands under the highest thing it belongs to', async t => {
  const { find } = await told(t);
  const refund = await find('idempotent refund key');
  assert.deepEqual([names(refund), refund.items[0].title, refund.items[0].state], [['pull #12'], 'Refund once', 'merged']);
  assert.match(texts(refund)[0], /^(description|title): /);
  assert.ok(under(refund.items[0]).includes('sess-0001/t1'), 'a turn that led to it, though only its commits say so');

  const page = await find('why does the invoice export time out');
  assert.deepEqual([names(page), page.items[0].without], [['commit 3'], undefined]);
  assert.deepEqual(under(page.items[0]), ['sess-0003/t1'], 'the change has too few of the words to be shown beside it');
  assert.deepEqual(names(await find('invoice page size')), ['commit 3'], 'a name in the code, by its parts');
  assert.deepEqual(names(await find('linter')), ['commit 4'], 'a commit nobody recorded');
  assert.deepEqual(names(await find('zurich')), ['pull #12'], 'accents aside');

  const some = await find('export kubernetes');
  assert.deepEqual([some.nowhere, some.items[0].without], [['kubernetes'], ['kubernetes']]);
  const none = await find('kubernetes autoscaling');
  assert.deepEqual([none.total, none.nowhere], [0, ['kubernetes', 'autoscaling']]);
});

test('words with a level, inside something, and with the filters', async t => {
  const { find } = await told(t);
  assert.deepEqual(names(await find('invoice', { level: 'turn' })), ['turn sess-0003/t1']);
  assert.deepEqual(names(await find('invoice', { level: 'change' })), ['change sess-0003/t1/c1:src/export.js']);
  assert.deepEqual(names(await find('refund key', { level: 'session' })), ['session sess-0001']);
  assert.deepEqual(names(await find('key', { level: 'pull' })), ['pull #12']);
  assert.deepEqual(names(await find('refund', { in: 'sess-0001' })), ['turn sess-0001/t1'], 'inside something: the matches themselves');
  assert.deepEqual(names(await find('invoice', { in: '#12' })), []);
  assert.deepEqual([names(await find('add key', { file: 'src/export.js' })), names(await find('add key', { failed: '1', level: 'turn' }))], [[], ['turn sess-0001/t1']]);
  assert.deepEqual([(await find('export', { until: '2026-12-01T23:00:00Z' })).total, (await find('export', { by: 'mina' })).total, (await find('export', { by: 'ravi' })).total], [0, 0, 1]);
  assert.deepEqual(names(await find('use key', { unexplained: '1' })), ['pull #12']);
});

test('what is named outright comes first', async t => {
  const { find, ravi } = await told(t);
  for (const q of ['#12', 'PR 12', 'what was pull request #12 for?']) assert.equal(names(await find(q))[0], 'pull #12', q);
  assert.equal(names(await find(`export ${sha(901)}`))[0], 'commit 901');
  assert.deepEqual(names(await find(sha(4).slice(0, 39))).length, 0, 'the start of several commits names none');
  assert.equal((await find('sess-0003/t2')).items[0].ref, 'sess-0003/t2');
  assert.equal(names((await ravi('search', { q: '#12' })).body)[0], 'pull #12', 'in whichever repository has it');
  assert.deepEqual(names(await find('invoice 500')), ['commit 3'], 'a number is a word too');
});

test('words of what a person may not read find nothing, and go when it goes', async t => {
  const { gh, app, asha, ravi, mina, find } = await told(t);
  const all = async (who, q: string) => (await who('search', { q })).body;
  gh.repos[1].pulls = [{ number: 5, title: 'Hush', state: 'OPEN', body: 'clandestine', commits: [], updatedAt: '2026-12-03T10:00:00Z' }];
  assert.equal((await all(ravi, 'hide')).total, 1);
  assert.deepEqual([(await all(asha, 'hide')).total, (await all(asha, 'hide')).nowhere, (await all(asha, 'clandestine')).total], [0, ['hide'], 0]);
  assert.equal((await mina('search', { q: 'refund' })).status, 403);

  app.sessions.push('ravi', 'sess-0007', recording('sess-0007', 4, [['Try the marmalade cache']]), { repo: A });
  app.sessions.setAttributes({ name: 'ravi' }, 'sess-0007', { name: 'Quince', tags: ['damson'], intent: '## Goal\nLess waiting for elderberry.\n\n## Outcome\nFaster (t1).' });
  const seen = async (who = asha) => Promise.all(['marmalade', 'quince', 'damson', 'elderberry'].map(async q => (await find(q, {}, who)).total));
  assert.deepEqual([await seen(), await seen(ravi)], [[0, 0, 0, 0], [1, 1, 1, 1]]);
  assert.deepEqual((await find('marmalade')).nowhere, ['marmalade']);
  app.sessions.share({ name: 'ravi' }, 'sess-0007', ['asha']);
  assert.deepEqual(await seen(), [1, 1, 1, 1]);
  app.sessions.setAttributes({ name: 'ravi' }, 'sess-0007', { name: 'Medlar', tags: [], intent: null });
  assert.deepEqual([await seen(), (await find('medlar')).total], [[1, 0, 0, 0], 1], 'what it was called before is gone');
  app.sessions.unshare({ name: 'ravi' }, 'sess-0007', ['asha']);
  assert.deepEqual(await seen(), [0, 0, 0, 0]);

  app.pullIntents.set(A, 12, { text: '## Goal\nNo loganberry twice.', by: 'ravi' });
  assert.deepEqual([names(await find('loganberry')), texts(await find('loganberry'))[0].slice(0, 7)], [['pull #12'], 'intent:']);
  app.pullIntents.set(A, 12, { text: '', by: 'ravi' });
  assert.equal((await find('loganberry')).total, 0);
  await app.team.send(A, [], [{ kind: 'session', id: 'recorder-1/sess-0003' }], 'ravi');
  assert.deepEqual((await find('nightly')).total, 0, 'deleted for the team');
});

test('what GitHub says is held in memory only, follows what changes there, and its silence is told', async t => {
  const { gh, app, find } = await told(t);
  assert.equal((await find('idempotent')).total, 1);
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  const root = app.shelf.root;
  assert.ok(root && files(root).length > 5, 'the folder is really looked through');
  assert.deepEqual(files(root).filter(f => /idempotent|No session made this/.test(fs.readFileSync(f, 'latin1'))), []);

  Object.assign(gh.repos[0].pulls[0], { body: 'Now about tamarind.', updatedAt: '2026-12-05T10:00:00Z' });
  app.commits!.forget(A);
  assert.deepEqual([(await find('tamarind')).total, (await find('idempotent')).total], [1, 0]);
  gh.down = true;
  app.commits!.forget(A);
  const still = await find('tamarind');
  assert.deepEqual([still.total, typeof still.silent], [1, 'string'], 'what is known stays, and it says so');
  assert.equal((await find('invoice')).total, 1);
});
