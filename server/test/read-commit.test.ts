// Reading a commit here as wisdom glance --commit prints it: from its own record, through a link or
// a squash only the code host knows of, checked against the sessions it cites, and for whom.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { sessionReader } from '../src/reader.ts';
import { shareFile } from '../../test/helpers/git.ts';
import { A, B, REC, sendItem, sha, shared, start as world } from '../../test/helpers/recorded.ts';

const hash = (n: number) => n.toString(16).padStart(64, '0');
/** A record as Wisdom writes one: `steps`, each [session, turn, the hash of the file it left]. */
const recordOf = (n: number, subject: string, steps: [session: string, turn: number, after: string][], { version = 1, unexplained = 0, path = 'pay.js', guide = '' } = {}) => ({ 'record.json': JSON.stringify({
  kind: 'wisdom-commit-record', version, commit: { sha: sha(n), parent: sha(0), subject, committedAt: '2026-12-01T10:00:00.000Z' }, made: 'commit', madeAt: '2026-12-01T10:00:00.000Z', recorder: REC,
  steps: steps.map(([session, turn, after]) => ({ session, position: `t${turn}/outside`, attribution: 'observed-during-tool', before: null, after })),
  files: [{ path, operation: 'modify', added: 2, removed: 1, complete: true, chain: steps.map((_, i) => i), pieces: [{ header: '@@ -1 +1,2 @@', steps: steps.map((_, i) => i), unexplained }] }],
  sessions: [...new Set(steps.map(([s]) => s))].map(id => ({ id, harness: 'claude-code', recorder: REC, positions: [], turns: [1, 2] })),
  ...(guide ? { guide: { text: guide, writer: 'Wisdom', writtenAt: '2026-12-01T10:00:00.000Z', problems: [] } } : {}),
}) });
const linkOf = (n: number, from: number[], more = {}) => ({ 'link.json': JSON.stringify({ kind: 'wisdom-commit-link', version: 1, commit: sha(n), from: from.map(sha), how: 'squash-merge', basis: 'github', pr: 12, writer: 'ci', writtenAt: '2026-12-01T10:00:00.000Z', ...more }) });
const session = (id: string, after: string, request = 'Pay once') => shared(shareFile(id, ['Look', request], { changes: [{ turn: 2, path: 'pay.js', before: null, after }] }), 'Ravi K');

async function start(t, reader?) {
  const w = await world(t, reader);
  w.gh.repos[0].branches.work = [...w.gh.repos[0].pulls[0].commits].reverse();
  const drop = (kind: string, id: string, repo = A) => w.app.team.send(repo, [], [{ kind, id }], 'ravi');
  const item = async (kind: string, id: string, files, repo = A) => { await drop(kind, id, repo); await sendItem(w.app, repo, kind, id, files); };
  const glance = (who: typeof w.asha, commit: string, more: Record<string, string> = {}, repo = A) => who(`repos/${repo}/commits/${commit}/glance`, more);
  return { ...w, item, drop, glance };
}

test('a commit with its own record: the steps are checked against the sessions here, and the host says the rest', async t => {
  const { asha, item, glance, app } = await start(t);
  await item('session', `${REC}/pays-0001`, session('pays-0001', hash(1)));
  await item('record', sha(903), recordOf(903, 'By hand', [['pays-0001', 2, hash(1)], ['gone-0001', 1, hash(2)]], { guide: '## Summary\nPays once.' }));
  const { status, body } = await glance(asha, sha(903));
  assert.equal(status, 200);
  assert.match(body.text, /^commit a+903 · By hand|^commit a{12} · By hand/);
  assert.match(body.text, /pay\.js[^]*@@ -1 \+1,2 @@ [^]*t2\/outside in session pays-000[^]*Pays once\./);
  assert.match(body.text, /recorder-1\/pays-0001/, 'the name that opens it here');
  assert.match(body.text, /1 [^\n]*not checked/, 'the one that is not here');
  assert.doesNotMatch(body.text, /changed since/);
  assert.deepEqual([body.sha, body.newer, body.unread, body.files, body.pull.number], [sha(903), false, [], undefined, 12]);
  assert.doesNotMatch(JSON.stringify(body), /private\.example/);

  // The session there now is another one than was recorded.
  await item('session', `${REC}/pays-0001`, session('pays-0001', hash(7)));
  assert.match((await glance(asha, sha(903))).body.text, /changed since the commit/);
  // One that does not open, and one whose file holds another session: not checked, and named.
  for (const files of [shared(Buffer.from('not one'), 'Ravi K'), session('other-0001', hash(1))]) {
    await item('session', `${REC}/pays-0001`, files);
    const { body: broken } = await glance(asha, sha(903));
    assert.deepEqual(broken.unread, [`${REC}/pays-0001`]);
    assert.match(broken.text, /2 [^\n]*not checked/);
  }
  assert.ok(app.reader.process, 'the reader goes on');
});

test('a squash: by its link, by what the code host says of it, and through a link to a link', async t => {
  const { asha, item, glance } = await start(t);
  await item('record', sha(901), recordOf(901, 'Add the key', [['pays-0001', 1, hash(1)]]));
  await item('record', sha(902), recordOf(902, 'Use the key', [['pays-0001', 2, hash(2)]]));
  const linked = (await glance(asha, sha(1))).body;
  assert.match(linked.text, /no record of its own[^]*squash merge of PR #12[^]*── from: [^]*Add the key[^]*── from: [^]*Use the key/);
  assert.deepEqual([linked.files, linked.pull.state], [undefined, 'merged']);

  // No link stored: the pull request on GitHub names three commits, one of them without a record.
  const { asha: mira, item: put, drop, glance: look } = await start(t);
  await put('record', sha(901), recordOf(901, 'Add the key', [['pays-0001', 1, hash(1)]]));
  await drop('link', sha(1));
  const known = (await look(mira, sha(1))).body;
  assert.match(known.text, /squash merge of PR #12, from GitHub's pull request/);

  await put('link', sha(901), linkOf(901, [950], { how: 'amend', basis: 'git', pr: undefined }));
  await put('record', sha(901), recordOf(901, 'Add the key', [['pays-0001', 1, hash(1)]], { unexplained: 3 }));
  await put('record', sha(950), recordOf(950, 'Before the amend', [['pays-0001', 1, hash(3)]]));
  assert.match((await look(mira, sha(1))).body.text, /Before the amend/);
});

test('nothing recorded: it says so, with the files; and what this server cannot read is left out, not an error', async t => {
  const { asha, item, glance, gh } = await start(t);
  const bare = (await glance(asha, sha(903))).body;
  assert.match(bare.text, /no record of this commit was given/);
  assert.deepEqual([Array.isArray(bare.files), bare.newer], [true, false]);
  await item('record', sha(903), recordOf(903, 'By hand', [], { version: 2 }));
  assert.equal((await glance(asha, sha(903))).body.newer, true);
  await item('record', sha(903), recordOf(903, 'By hand', [['pays-0001', 1, hash(1)]]));
  for (const more of [{ basis: 'guess' }, { how: 'magic' }, { version: 9 }, { from: ['x'] }, { commit: sha(4) }]) {
    await item('link', sha(903), linkOf(903, [901], more));
    const { status, body } = await glance(asha, sha(903));
    assert.deepEqual([status, body.newer], [200, true], JSON.stringify(more));
    assert.match(body.text, /By hand/);
  }
  assert.ok(gh);
});

test('who may read it, short hashes, and a commit the code host no longer has', async t => {
  const { asha, ravi, mina, item, glance } = await start(t), gone = 'b1234567'.padEnd(40, '0');
  assert.equal((await glance(asha, sha(5), {}, B)).status, 403);
  assert.equal((await glance(ravi, sha(5), {}, B)).status, 200);
  assert.equal((await glance(mina, sha(1))).status, 403);
  assert.deepEqual(await glance(asha, sha(5)), { status: 404, body: { error: 'no such commit' } }, 'of another repository');
  const kept = JSON.parse(recordOf(903, 'Dropped since', [['pays-0001', 1, hash(1)]])['record.json']);
  await item('record', gone, { 'record.json': JSON.stringify({ ...kept, commit: { ...kept.commit, sha: gone } }) });
  const { body } = await glance(asha, 'b123456');
  assert.deepEqual([body.sha, body.author, /Dropped since/.test(body.text)], [gone, undefined, true]);
  await item('record', `${gone.slice(0, 39)}1`, recordOf(903, 'x', []));
  assert.match((await glance(asha, 'b123456')).body.error, /^more than one commit starts with b123456/);
  assert.equal((await glance(asha, sha(1), { from: 'x' })).status, 400);
});

test('a true merge names what it brought in; a record not as Wisdom writes it is said to be; and a code host that is silent stops nothing', async t => {
  const { asha, item, glance, gh } = await start(t), [project] = gh.repos;
  project.branches.main.unshift({ sha: sha(20), message: 'Merge pull request #13', parents: 2 });
  project.pulls.unshift({ number: 13, title: 'Fees', state: 'MERGED', author: 'ravi', commits: [{ sha: sha(902), message: 'Use the key' }], landed: sha(20), files: [] });
  const merge = (await glance(asha, sha(20))).body;
  assert.deepEqual([merge.merged, merge.pull.number, Array.isArray(merge.files)], [[sha(902)], 13, true]);
  assert.doesNotMatch(merge.text, /undefined/);

  await item('record', sha(903), { 'record.json': JSON.stringify({ kind: 'wisdom-commit-record', version: 1, commit: { sha: sha(903) }, recorder: REC, steps: [], files: [{}], sessions: [] }) });
  const odd = await glance(asha, sha(903));
  assert.equal(odd.status, 400); assert.match(odd.body.error, /^what is recorded for this commit is not as Wisdom writes it/);

  gh.down = true;
  await item('record', sha(902), recordOf(902, 'Use the key', [['pays-0001', 2, hash(2)]]));
  const alone = await glance(asha, sha(902));
  assert.deepEqual([alone.status, typeof alone.body.silent, alone.body.author], [200, 'string', undefined]);
  assert.match(alone.body.text, /Use the key/);
  assert.equal((await glance(asha, 'c'.repeat(40))).status, 503, 'whether there is such a commit is not known');
});

test('a long reply goes on from where it stopped', async t => {
  const { asha, item, glance } = await start(t), guide = Array.from({ length: 3000 }, (_, i) => `line ${i} of the guide, long enough to fill it`).join('\n');
  await item('record', sha(903), recordOf(903, 'By hand', [['pays-0001', 1, hash(1)]], { guide }));
  const first = (await glance(asha, sha(903))).body.text, next = JSON.parse(/continue: (\{.*?\})/.exec(first)![1]);
  assert.equal(next.commit, sha(903));
  const last = Number([...first.matchAll(/line (\d+) of/g)].at(-1)![1]);
  assert.match((await glance(asha, sha(903), { from: String(next.from) })).body.text, new RegExp(`line ${last + 1} of`));
});

test('the reader: the sessions of one commit stay under the limit together, and each is sent once', async t => {
  const reader = sessionReader({ most: 60_000 }), sent: string[] = [];
  t.after(() => reader.close());
  const all = Object.fromEntries(['size-aaaa', 'size-bbbb', 'size-cccc'].map((id, i) => [`${REC}/${id}`, shareFile(id, ['Look', randomBytes(i === 2 ? 100 : 10_000).toString('hex')], { changes: [{ turn: 2, path: 'pay.js', before: null, after: hash(i) }] })]));
  const steps = Object.keys(all).map((name, i) => [name.split('/')[1], 2, hash(i)] as [string, number, string]);
  const read = () => reader.readCommit({ request: { glance: true, commit: sha(903) }, records: { [sha(903)]: JSON.parse(recordOf(903, 'Big', steps)['record.json']) }, links: {}, files: Object.fromEntries(Object.keys(all).map(name => [name, name])), bytes: name => { sent.push(name.split('/')[1]); return all[name]; } });
  const { text, unread } = await read();
  assert.deepEqual([unread, sent], [[`${REC}/size-bbbb`], ['size-aaaa', 'size-bbbb', 'size-cccc']], 'the second does not fit beside the first; the small third does');
  assert.match(text, /1 [^\n]*not checked/);
  await read();
  assert.deepEqual(sent.slice(3), ['size-bbbb'], 'the others are open still');
});
