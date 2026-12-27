import test from 'node:test';
import assert from 'node:assert/strict';
import { outlineOf } from '../src/outline.ts';
import { readTurns } from '../src/turns.ts';
import { A, B, KEY, REC, names, recording, refs, sha, at, start } from '../../test/helpers/recorded.ts';

test('an outline gives each change the position Wisdom gives it, and keeps no output', () => {
  const o = outlineOf(recording('sess-0001', 1, KEY, ['README.md']));
  assert.deepEqual(o.changes.map(c => [c.position, c.path, c.turn, c.added, c.removed]), [['t1/c2', 'src/pay.js', 1, 2, 1], ['t2/c1', 'src/pay.js', 2, 2, 1], ['t2/c1', 'docs/pay.md', 2, 2, 1], ['a1/c1', 'src/fee.js', 2, 2, 1], ['outside', 'README.md', undefined, 2, 1]]);
  assert.deepEqual(o.failed, [{ position: 't1/c1', turn: 1, name: 'Bash', command: 'npm test' }]);
  assert.equal(JSON.stringify(o).includes('SECRET'), false);
});

test('from a pull request down to a change, and back up', async t => {
  const { asha } = await start(t), go = async (of: string) => (await asha('links', { of, repo: A })).body;
  const pull = await go('#12');
  assert.deepEqual([pull.item.title, pull.item.state, names(pull.down)], ['Refund once', 'merged', ['commit 901', 'commit 902', 'commit 903']]);
  assert.deepEqual(pull.down.items.map(c => [c.recorded, c.became?.length, c.unrecorded?.[0].path]), [[true, 1, undefined], [true, 1, 'src/pay.js'], [false, undefined, undefined]]);

  const commit = await go(sha(902));
  assert.deepEqual([names(commit.up), names(commit.later)], [['pull #12'], ['commit 1']]);
  assert.deepEqual(refs(commit.down), ['sess-0001', 'sess-0001/t2/c1:src/pay.js', 'sess-0001/a1/c1:src/fee.js']);
  assert.equal(commit.down.items[0].upTo, 2);

  const landed = await go(sha(1));
  assert.deepEqual([names(landed.up), names(landed.earlier), landed.item.recorded], [['pull #12'], ['commit 901', 'commit 902'], true]);
  assert.deepEqual(refs(landed.down), ['sess-0001', 'sess-0001/t1/c2:src/pay.js', 'sess-0001/t2/c1:src/pay.js', 'sess-0001/a1/c1:src/fee.js'], 'a squash leads to what it was made from');

  const session = await go('sess-0001');
  assert.deepEqual([names(session.up), refs(session.down)], [['commit 902', 'commit 901'], ['sess-0001/t1', 'sess-0001/t2']]);
  const turn = await go('sess-0001/t1');
  assert.deepEqual([names(turn.up), refs(turn.down), refs(turn.later), turn.item.failed[0].command], [['session sess-0001', 'commit 901'], ['sess-0001/t1/c2:src/pay.js'], ['sess-0001/t2'], 'npm test']);
  const change = await go('sess-0001/a1/c1');
  assert.deepEqual([change.item.path, names(change.up)], ['src/fee.js', ['turn sess-0001/t2', 'commit 902']], 'a subagent\'s change belongs to the turn it ran in');
});

test('a file\'s changes lead to one another across sessions, in the order they were made', async t => {
  const { app, asha } = await start(t);
  app.sessions.push('asha', 'sess-0002', recording('sess-0002', 3, [['Tidy', { edits: ['src/pay.js'] }]]), { repo: A });
  const middle = (await asha('links', { of: 'sess-0001/t2/c1:src/pay.js', repo: A })).body;
  assert.deepEqual([refs(middle.earlier), refs(middle.later)], [['sess-0001/t1/c2:src/pay.js'], ['sess-0002/t1/c1:src/pay.js']]);
  assert.deepEqual(names((await asha('links', { of: 'sess-0002/t1/c1' })).body.up), ['turn sess-0002/t1'], 'not committed: no commit');
});

test('filters: a file, what failed, what is unexplained, dates, and what they belong to', async t => {
  const { asha } = await start(t), find = async (q: Record<string, string>) => (await asha('search', { repo: A, ...q })).body;
  assert.deepEqual(refs(await find({ file: 'pay.js' })), ['sess-0001/t2/c1:src/pay.js', 'sess-0001/t1/c2:src/pay.js']);
  assert.equal((await find({ file: './src\\' })).total, 3, 'a folder, however it is written');
  assert.equal((await find({ file: 'src/pay' })).total, 2, 'a file without its extension');
  assert.equal((await find({ file: 'src/pa' })).total, 0);
  assert.equal((await find({ file: 'ay.js' })).total, 0, 'whole parts of a path only');
  assert.deepEqual((await find({ file: 'src', level: 'session' })).items.map(i => [i.ref, i.matches]), [['sess-0001', 3]]);
  assert.deepEqual((await find({ file: 'src/fee.js', level: 'pull' })).items.map(i => [i.ref, i.title]), [['#12', 'Refund once']]);
  assert.deepEqual(names(await find({ failed: '1' })), ['turn sess-0001/t1']);
  assert.equal((await find({ failed: '1', file: 'docs' })).total, 0, 'both, in the same turn');
  assert.deepEqual(names(await find({ unexplained: '1' })), ['commit 902']);
  assert.deepEqual(names(await find({ unexplained: '1', in: '#12' })), ['commit 903', 'commit 902'], 'in a pull request, also what has no record at all');
  assert.deepEqual(names(await find({ in: sha(901) })), ['turn sess-0001/t1'], 'a commit\'s history ends at its last point');
  assert.deepEqual(refs(await find({ in: sha(901), file: 'src' })), ['sess-0001/t1/c2:src/pay.js']);
  assert.deepEqual(refs(await find({ in: 'sess-0001/t2', level: 'change' })).sort(), ['sess-0001/a1/c1:src/fee.js', 'sess-0001/t2/c1:docs/pay.md', 'sess-0001/t2/c1:src/pay.js']);
  assert.deepEqual([(await find({ file: 'src', since: at(2) })).total, (await find({ file: 'src', until: at(2) })).total, (await find({ file: 'src', by: 'ravi' })).total, (await find({ file: 'src', by: 'mina' })).total], [0, 3, 3, 0]);
  for (const bad of [{}, { file: 'x', level: 'line' }, { failed: '1', level: 'change' }, { failed: '1', unexplained: '1' }, { file: 'x', since: 'soon' }, { in: 'sess-0001/t1/c2' }]) assert.equal((await asha('search', { repo: A, ...bad as Record<string, string> })).status, 400, JSON.stringify(bad));
});

test('nobody finds, or is told of, what they may not read', async t => {
  const { gh, app, asha, ravi, mina } = await start(t);
  assert.equal((await ravi('search', { file: 'src/pay.js' })).body.total, 3);
  assert.equal((await asha('search', { file: 'src/pay.js' })).body.total, 2, 'one of the three is in a repository asha cannot read');
  assert.equal((await asha('links', { of: 'sess-0009' })).status, 404);
  assert.equal((await asha('links', { of: sha(5) })).status, 404);
  assert.equal((await asha('search', { file: 'src', repo: B })).status, 403);
  assert.equal((await mina('search', { file: 'src' })).status, 403, 'reads no repository at all');

  // Private until shared, Admins included; then gone again.
  app.sessions.push('ravi', 'sess-0007', recording('sess-0007', 4, [['A private try', { edits: ['src/pay.js'] }]]), { repo: A });
  const seen = async () => [(await asha('links', { of: 'sess-0007' })).status, (await asha('search', { file: 'src/pay.js', repo: A })).body.total];
  assert.deepEqual(await seen(), [404, 2]);
  assert.equal((await asha('links', { of: 'sess-0001/t2/c1:src/pay.js', repo: A })).body.later.total, 0, 'nor is it counted');
  app.sessions.share({ name: 'ravi' }, 'sess-0007', ['asha']);
  assert.deepEqual(await seen(), [200, 3]);
  app.sessions.unshare({ name: 'ravi' }, 'sess-0007', ['asha']);
  assert.deepEqual(await seen(), [404, 2]);

  // Access to the repository lost, or the session deleted for the team.
  await app.team.send(A, [], [{ kind: 'session', id: `${REC}/sess-0001` }], 'ravi');
  assert.equal((await asha('links', { of: 'sess-0001/t1', repo: A })).status, 404, 'deleted');
  const left = (await asha('links', { of: 'sess-0001', repo: A })).body;
  assert.deepEqual([left.item.here, left.item.open, refs(left.down).length], [false, undefined, 3], 'only what the commits\' records say');
  gh.repos[0].readers = ['ravi'];
  await app.access.again();
  assert.equal((await asha('search', { file: 'src' })).status, 403);
});

test('a session pushed privately and with a commit is one result, with what only its owner has', async t => {
  const { app, asha, ravi } = await start(t);
  app.sessions.push('ravi', 'sess-0001', recording('sess-0001', 1, [...KEY, ['And one more', { edits: ['src/pay.js'] }]]), { repo: A, name: 'Refund keys' });
  const mine = (await ravi('links', { of: 'sess-0001', repo: A })).body, theirs = (await asha('links', { of: 'sess-0001', repo: A })).body;
  assert.deepEqual([mine.item.title, mine.down.total, mine.up.total, mine.item.open], ['Refund keys', 3, 2, { owner: 'ravi', id: 'sess-0001' }]);
  assert.deepEqual([theirs.item.title, theirs.down.total], ['Add a key per refund', 2]);
  assert.equal((await ravi('search', { file: 'pay.js', repo: A })).body.total, 3);
  assert.equal((await asha('search', { file: 'pay.js', repo: A })).body.total, 2);
});

test('short names: the start of an id is enough, and what could be two things is asked about', async t => {
  const { app, asha, ravi } = await start(t);
  app.sessions.push('asha', 'sess-0002', recording('sess-0002', 3, [['Tidy', { edits: ['a.js', 'b.js'] }]]), { repo: A });
  assert.match((await asha('links', { of: 'sess-000', repo: A })).body.error, /could be .*sess-0001.*sess-0002/);
  assert.match((await asha('links', { of: 'sess-0002/t1/c1', repo: A })).body.error, /could be .*:a\.js.*:b\.js/);
  assert.equal((await asha('links', { of: 'sess-0001/t1/c1', repo: A })).body.item.ref, 'sess-0001/t1', 'a call that changed nothing: its turn');
  assert.match((await ravi('links', { of: '#12' })).body.error, /say which repository/);
  assert.equal((await asha('links', { of: '#12' })).body.item.ref, '#12', 'asha reads only one');
  for (const [of, status] of [['', 400], ['abc', 400], ['nothing-here', 404], ['sess-0001/t9', 404], ['#99', 404]] as const) assert.equal((await asha('links', { of, repo: A })).status, status, of);
});

test('reading through search is in the log; when the host is silent the answer says so', async t => {
  const { gh, app, asha } = await start(t);
  await asha('links', { of: 'sess-0001/t1', repo: A });
  const day = app.events.days().at(-1)!;
  assert.deepEqual(app.events.day(day).filter(e => e.what === 'search').map(e => [e.by, e.read]), [['asha', [`${REC}/sess-0001`]]]);
  gh.down = true;
  const { status, body } = await asha('links', { of: sha(901), repo: A });
  assert.deepEqual([status, body.up.total, typeof body.silent, body.down.total], [200, 0, 'string', 2]);
});

test('what a search finds opens where it stands: a step of its turn, and what a squashed commit became', async t => {
  const bytes = recording('sess-0001', 1, KEY), turns = readTurns(bytes), outline = outlineOf(bytes);
  for (const c of outline.changes) assert.ok(turns[c.turn! - 1].changes.some(x => x.path === c.path && x.position === c.position), `${c.position}:${c.path}`);
  for (const c of outline.failed) assert.ok(turns[c.turn! - 1].tools.some(x => x.position === c.position && x.failed), c.position);
  assert.ok(turns[1].tools.some(x => x.position === 'a1/c1'), 'a subagent\'s call too');
  const { gh, asha } = await start(t);
  gh.repos[0].branches.refund = [{ sha: sha(901), message: 'Add the key' }];  // GitHub keeps what was squashed
  const found = (await asha('search', { file: 'src/fee.js' })).body.items[0];
  assert.equal(found.turn, 2, 'the turn a subagent\'s change was made in');
  const [before, landed] = [await asha(`repos/${A}/commits/${sha(901)}`, {}), await asha(`repos/${A}/commits/${sha(1)}`, {})];
  assert.deepEqual([before.status, before.body.became], [200, [sha(1)]]);
  assert.deepEqual([landed.status, landed.body.became], [200, undefined]);
});
