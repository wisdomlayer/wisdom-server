import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createApp } from '../src/app.ts';
import { readTurns } from '../src/turns.ts';
import { fakeGitHub } from '../../test/helpers/fake-github.ts';
import { gitText, newRepo, objectsOf, shareFile, tempDir } from '../../test/helpers/git.ts';

const A = 'repo-aaaa-1111', REC = 'recorder-1';
const sha = n => String(n).padStart(40, 'a');

/** Puts an item on the server as Wisdom's store sends it: a git commit holding these files. */
async function sendItem(app, kind: string, id: string, files: Record<string, string | Uint8Array>) {
  const repo = sendItem.repo ??= newRepo();
  const tree = gitText(repo, ['mktree'], Object.entries(files).map(([name, bytes]) => `100644 blob ${gitText(repo, ['hash-object', '-w', '--stdin'], Buffer.from(bytes))}\t${name}`).join('\n') + '\n');
  const version = gitText(repo, ['commit-tree', tree, '-m', 'v']);
  app.team.receive(A, objectsOf(repo, [version]), 'ravi');
  await app.team.send(A, [{ kind, id, version }], [], 'ravi');
}
// `turns`: the session's [1, last point], as Wisdom 0.11 writes it; left out, as before 0.11 in these tests.
const record = (commit, { steps = [], files = [], session = 'sess-0001', turns, subject = 'as it was', ...more }: { steps?: string[]; files?: any[]; session?: string; turns?: number[]; subject?: string; [more: string]: unknown } = {}) => ({ 'record.json': JSON.stringify({
  kind: 'wisdom-commit-record', version: 1, commit: { sha: commit, subject }, recorder: REC,
  steps: steps.map(position => ({ session, position })), files, sessions: [{ id: session, harness: 'codex', recorder: REC, positions: steps, ...(turns ? { turns } : {}) }], ...more }) });
const link = (commit, from, how = 'squash-merge') => ({ 'link.json': JSON.stringify({ kind: 'wisdom-commit-link', version: 1, commit, from, how, basis: 'github', pr: 12 }) });

sendItem.repo = undefined as string | undefined;

async function start(t, { now }: { now?: () => number } = {}) {
  const gh = await fakeGitHub(t);
  gh.user('asha', 101); gh.user('ravi', 102);
  const main: { sha: string; message: string; files?: any[] }[] = Array.from({ length: 60 }, (_, i) => ({ sha: sha(i + 1), message: `Commit ${i + 1}\n\nWhy it was made\nWisdom-Record: r-123456789abc` }));
  main[0].files = [{ filename: 'src/pay.js', status: 'modified', additions: 2, deletions: 1, patch: '@@ -1 +1,2 @@\n-a\n+b\n+c' }, { filename: 'logo.png', status: 'added', additions: 0, deletions: 0 }];
  gh.repo('acme/payments', 1, { readers: ['asha'], repoId: A, branches: { main, 'fix/bank-file': [main[5]] } });
  gh.repo('acme/empty', 2, { readers: ['asha', 'ravi'], repoId: 'repo-eeee-0000' });
  const app = createApp(tempDir('we-commits-'), { host: gh.host(), publicUrl: 'http://127.0.0.1', now });
  app.httpServer.keepAliveTimeout = 120_000;  // git runs in this process too: see helpers/git.ts
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const join = (name: string, id: number, admin?: boolean) => {
    app.people.addFromHost(name, { admin, github: { id, login: name } }, 'setup');
    const { token } = app.people.addLaptop(name, 'test');
    return async (at: string, { method = 'GET', body }: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> => { const res = await fetch(`http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1${at}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: res.status, body: await res.json() as any }; };
  };
  const asha = join('asha', 101, true), ravi = join('ravi', 102);
  for (const name of ['acme/payments', 'acme/empty']) await app.access.connect(name, 'asha');
  return { gh, app, asha, ravi, join, at: `/repos/${A}` };
}

test('a branch, page by page; only for those who can read the repository', async t => {
  const { gh, asha, ravi, at } = await start(t);
  assert.deepEqual((await asha(`${at}/branch-names`)).body, { main: 'main', names: ['main', 'fix/bank-file'] });
  const first = (await asha(`${at}/commits?per=25`)).body, last = (await asha(`${at}/commits?per=25&page=3`)).body;
  assert.deepEqual([first.commits.length, first.pages, last.commits.length, last.pages], [25, 3, 10, 3]);
  assert.deepEqual([first.commits[0].subject, first.commits[0].recorded], ['Commit 1', false]);
  assert.equal(JSON.stringify(first).includes('private@example.com'), false);
  const asked = gh.calls.length;
  await asha(`${at}/commits?per=25`);
  assert.equal(gh.calls.length, asked, 'held a while');
  assert.equal((await asha(`${at}/commits?branch=${encodeURIComponent('fix/bank-file')}`)).body.commits.length, 1);
  assert.equal((await asha(`${at}/commits?branch=gone`)).status, 404);
  for (const bad of ['per=7', 'page=0', 'page=x']) assert.equal((await asha(`${at}/commits?${bad}`)).status, 400, bad);
  assert.equal((await asha('/repos/repo-eeee-0000/commits')).status, 404);
  for (const path of ['/branches', '/branch-names', '/branches/main', '/commits', `/commits/${sha(1)}`, `/sessions/${REC}/sess-0001`, `/sessions/${REC}/sess-0001/turns/1`]) assert.equal((await ravi(at + path)).status, 403, path);
});

test('a commit says which turns made each file, and opens the session behind it', async t => {
  const { app, asha, at } = await start(t);
  await sendItem(app, 'record', sha(1), record(sha(1), { steps: ['t2/c1', 't3/c4', 'outside'], guide: { text: '## Summary\nWhy', writer: 'Wisdom, no model', problems: [] },
    files: [{ path: 'src/pay.js', complete: false, pieces: [{ steps: [0, 1], unexplained: 0 }, { steps: [], unexplained: 2 }] }, { path: 'logo.png', complete: false, chain: [] }] }));
  let c = (await asha(`${at}/commits/${sha(1)}`)).body;
  assert.deepEqual(c.files[0].turns.map(x => [x.recorder, x.session, x.turn]), [[REC, 'sess-0001', 2], [REC, 'sess-0001', 3]]);
  assert.deepEqual([c.files[0].pieces, c.files[0].unexplained, c.files[1].turns.length, c.files[1].unexplained], [2, 1, 0, 1]);
  assert.equal(c.message, 'Commit 1\n\nWhy it was made');
  assert.equal((await asha(`${at}/commits`)).body.commits[0].partly, true, 'a list says when part of a change is not recorded');
  assert.deepEqual([c.recorded, c.guides[0].writer, c.sessions[0].lastPoint, c.sessions[0].here], [true, 'Wisdom, no model', 3, false], 'no turns in the record: the latest turn it cites');
  assert.equal((await asha(`${at}/sessions/${REC}/sess-0001`)).status, 404, 'not pushed yet');

  await sendItem(app, 'session', `${REC}/sess-0001`, { 'meta.json': JSON.stringify({ harness: 'codex', identity: { name: 'Ravi K', email: 'ravi@private.example' } }), 'session.wisdom-share': shareFile('sess-0001', ['One', 'Two', 'Three']) });
  c = (await asha(`${at}/commits/${sha(1)}`)).body;
  assert.deepEqual([c.sessions[0].here, c.sessions[0].by], [true, 'Ravi K']);
  const s = (await asha(`${at}/sessions/${REC}/sess-0001`)).body;
  assert.deepEqual([s.turns.length, s.turns[1].request, s.by], [3, 'Two', 'Ravi K']);
  assert.equal((await asha(`${at}/sessions/${REC}/sess-0001/turns/2`)).body.request, 'Two');
  assert.equal((await asha(`${at}/sessions/${REC}/sess-0001/turns/9`)).status, 404);
  assert.equal(JSON.stringify([c, s]).includes('private.example'), false, 'no email address');
  const row = (await asha(`${at}/commits`)).body.commits[0];
  assert.deepEqual([row.recorded, row.sessions], [true, 1]);
  await app.team.send(A, [], [{ kind: 'session', id: `${REC}/sess-0001` }], 'ravi');
  assert.equal((await asha(`${at}/sessions/${REC}/sess-0001`)).status, 404, 'deleted for the team');
});

test('a squashed or rebased commit leads back to the commits it came from, loops included', async t => {
  const { app, asha, at } = await start(t);
  await sendItem(app, 'link', sha(1), link(sha(1), [sha(901), sha(902)]));
  await sendItem(app, 'link', sha(902), link(sha(902), [sha(903), sha(1)], 'rebase'));
  await sendItem(app, 'record', sha(901), record(sha(901), { steps: ['t1/c1'], files: [{ path: 'src/pay.js', complete: true, pieces: [{ steps: [0], unexplained: 0 }] }] }));
  await sendItem(app, 'record', sha(903), record(sha(903), { session: 'sess-0002', steps: ['t7/c1'], files: [{ path: 'src/pay.js', complete: true, pieces: [{ steps: [0], unexplained: 0 }] }] }));
  const c = (await asha(`${at}/commits/${sha(1)}`)).body;
  assert.deepEqual(c.files[0].turns.map(x => `${x.session} t${x.turn}`), ['sess-0001 t1', 'sess-0002 t7']);
  assert.deepEqual([c.cameFrom.how, c.cameFrom.pr, c.sessions.length], ['squash-merge', 12, 2]);
  // In a list too: the sessions, their last points, and what it was made from.
  const row = (await asha(`${at}/commits`)).body.commits[0];
  assert.deepEqual(row.behind.map(x => [x.id, x.lastPoint, x.here]), [['sess-0001', 1, false], ['sess-0002', 7, false]]);
  assert.deepEqual([row.sessions, row.partly, row.from], [2, false, [sha(901), sha(902)]]);
});

test('a commit is a checkpoint: each session shows its last point, the latest of the commits it came from', async t => {
  const { app, asha, at } = await start(t);
  // Made at t4 and t6, though only t2 and t5 changed a file: everything up to the last point is its history.
  await sendItem(app, 'record', sha(901), record(sha(901), { steps: ['t2/c1'], turns: [1, 4], subject: 'Add the key' }));
  await sendItem(app, 'record', sha(902), record(sha(902), { steps: ['t5/c1'], turns: [1, 6], subject: 'Use it' }));
  await sendItem(app, 'link', sha(1), link(sha(1), [sha(901), sha(902)]));
  const c = (await asha(`${at}/commits/${sha(1)}`)).body;
  assert.deepEqual(c.sessions.map(s => [s.id, s.lastPoint]), [['sess-0001', 6]], 'a squash: the latest last point of each session');
  assert.equal((await asha(`${at}/commits`)).body.commits[0].behind[0].lastPoint, 6);
  assert.equal('turns' in c.sessions[0], false, 'no turns picked out');
});

test('a session\'s turns name the commits whose last point they are, only for those who may read the repository', async t => {
  const { gh, app, asha, ravi, at } = await start(t);
  gh.repos[0].readers = ['asha', 'ravi'];
  await app.access.connect('acme/payments', 'asha');
  await sendItem(app, 'record', sha(901), record(sha(901), { steps: ['t2/c1'], turns: [1, 2], subject: 'Add the key' }));
  await sendItem(app, 'record', sha(902), record(sha(902), { steps: ['t3/c1'], turns: [1, 3], subject: 'Use it' }));
  await sendItem(app, 'record', sha(903), record(sha(903), { steps: ['t3/c2'], turns: [1, 3], subject: 'Tidy' }));
  await sendItem(app, 'link', sha(1), link(sha(1), [sha(902)]));
  await sendItem(app, 'link', sha(2), link(sha(2), [sha(1)], 'rebase'));
  const ends = turns => turns.filter(x => x.ends).map(x => [x.n, x.ends.map(e => [e.sha, e.subject, e.became])]);
  const want = [[2, [[sha(901), 'Add the key', undefined]]], [3, [[sha(902), 'Use it', [sha(2)]], [sha(903), 'Tidy', undefined]]]];

  // Pushed with its commits: the session under a commit.
  await sendItem(app, 'session', `${REC}/sess-0001`, { 'meta.json': JSON.stringify({ harness: 'codex' }), 'session.wisdom-share': shareFile('sess-0001', ['One', 'Two', 'Three', 'Four']) });
  assert.deepEqual(ends((await asha(`${at}/sessions/${REC}/sess-0001`)).body.turns), want, 'named as it is now, after the squash and the rebase');

  // One's own session, pushed to the server: the same tags, on its own page.
  app.sessions.push('asha', 'sess-0001', shareFile('sess-0001', ['One', 'Two', 'Three', 'Four']), { repo: A });
  app.sessions.share(app.people.get('asha')!, 'sess-0001', ['ravi']);
  assert.deepEqual(ends((await asha('/sessions/asha/sess-0001/turns')).body.turns), want);
  assert.deepEqual(ends((await ravi('/sessions/asha/sess-0001/turns')).body.turns), want, 'shared, and ravi reads the repository');
  gh.repos[0].readers = ['asha'];
  await app.access.connect('acme/payments', 'asha');
  assert.equal((await ravi('/sessions/asha/sess-0001/turns')).status, 404, 'no longer reads the repository: neither the session nor its commits');
});

test('a pull request has one intent, citing its sessions up to their last points, sent by its author or a reviewer', async t => {
  let clock = Date.parse('2026-12-19T10:00:00Z');
  const { gh, app, asha, ravi, join, at } = await start(t, { now: () => clock });
  gh.user('mina', 103);
  gh.repos[0].readers = ['asha', 'ravi', 'mina'];
  await app.access.connect('acme/payments', 'asha');
  const mina = join('mina', 103);
  const pull = { number: 7, state: 'OPEN', title: 'Pay once', body: '', author: 'ravi', asked: ['asha'], commits: [{ sha: sha(7001), message: 'Add the key' }, { sha: sha(7002), message: 'Use it' }], files: [] };
  gh.repos[0].pulls = [pull];
  await sendItem(app, 'record', sha(7001), record(sha(7001), { steps: ['t2/c1'], turns: [1, 2] }));
  await sendItem(app, 'record', sha(7002), record(sha(7002), { steps: ['t4/c1'], turns: [1, 4] }));
  await sendItem(app, 'session', `${REC}/sess-0001`, { 'meta.json': JSON.stringify({ harness: 'codex' }), 'session.wisdom-share': shareFile('sess-0001', ['One', 'Two', 'Three', 'Four', 'Five']) });
  const text = '## Goal\nPay once.\n\n## What happened\n1. Talked it through, then added the key and used it [t1–t4 sess-0001].\n\n## Outcome\nDone.';
  const put = (who, body) => who(`${at}/pulls/7/intent`, { method: 'PUT', body });

  const before = (await asha(`${at}/pulls/7`)).body;
  assert.deepEqual([before.intent, before.mayAcceptIntent, before.reviewers], [null, true, ['asha']], 'asked to review');
  assert.equal((await mina(`${at}/pulls/7`)).body.mayAcceptIntent, false);
  const refused = await put(mina, { text });
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /only the pull request's author \(ravi\) or a reviewer \(asha\)/);
  assert.match((await put(ravi, { text: text.replace('t1–t4', 't1–t5') })).body.error, /goes past t4, session sess-000's last point/);
  assert.match((await put(ravi, { text: text.replace(' [t1–t4 sess-0001]', ' (t2)') })).body.error, /cites no session range/);

  const sent = await put(ravi, { text });
  assert.equal(sent.status, 200);
  assert.deepEqual([sent.body.intent.text, sent.body.intent.by, sent.body.intent.head, sent.body.intent.after], [text, 'ravi', sha(7002), 0]);
  assert.deepEqual((await mina(`${at}/pulls/7`)).body.intent.text, text, 'every reader of the repository reads it');

  // A commit after it: kept, and how many came after is said.
  pull.commits.push({ sha: sha(7003), message: 'Tidy' });
  clock += 10 * 60_000;
  assert.equal((await asha(`${at}/pulls/7`)).body.intent.after, 1);
  // Rewritten so its commit is gone: still kept, with no count.
  pull.commits = [{ sha: sha(7004), message: 'All in one' }];
  clock += 10 * 60_000;
  assert.equal((await asha(`${at}/pulls/7`)).body.intent.after, null);

  const cleared = await put(asha, { text: '' });
  assert.equal(cleared.body.intent, null, 'a reviewer may remove it');
  assert.equal((await ravi(`${at}/pulls/7`)).body.intent, null);
  assert.deepEqual(app.events.day('2026-12-19').filter(e => e.what.startsWith('pr-intent')).map(e => [e.what, e.by, e.pull]), [['pr-intent', 'ravi', 7], ['pr-intent-clear', 'asha', 7]], 'in the audit log');
});

test('a record this server cannot read is said to be newer, and a wrong one is not believed', async t => {
  const { app, asha, at } = await start(t);
  await sendItem(app, 'record', sha(1), record(sha(1), { version: 2 }));
  await sendItem(app, 'record', sha(2), record(sha(3)));
  await sendItem(app, 'record', sha(4), { 'record.json': '{"kind":' });
  await sendItem(app, 'record', sha(5), { 'record.json': JSON.stringify({ kind: 'wisdom-commit-record', version: 1, commit: { sha: sha(5) }, steps: 'x', files: [{ path: 'a', pieces: 7 }], sessions: null }) });
  const rows = (await asha(`${at}/commits`)).body.commits;
  assert.deepEqual(rows.slice(0, 5).map(r => [r.recorded, !!r.newer]), [[false, true], [false, false], [false, false], [false, false], [true, false]]);
  for (const n of [1, 2, 4, 5]) assert.equal((await asha(`${at}/commits/${sha(n)}`)).status, 200);
  assert.equal((await asha(`${at}/commits/${sha(999)}`)).status, 404);
});

test("a subagent's request is not a turn, as Wisdom counts them", () => {
  const lines = [{ type: 'input', id: 'a', summary: 'One' }, { type: 'input', id: 'b', agentId: 'sub', summary: 'From the agent' }, { type: 'file_change', requestId: 'b', path: 'x', operation: 'modify' }, { type: 'input', id: 'c', summary: 'Two' }];
  const turns = readTurns(zlib.gzipSync(lines.map(record => JSON.stringify({ kind: 'record', record })).join('\n')));
  assert.deepEqual(turns.map(x => [x.n, x.request, x.changes.length]), [[1, 'One', 1], [2, 'Two', 0]]);
});

const made = (session, turn) => ({ session, steps: [`t${turn}/c1`], files: [{ path: 'src/pay.js', complete: true, pieces: [{ steps: [0], unexplained: 0 }] }] });

test('pull requests: open, merged and closed apart, with counts, page by page', async t => {
  const { gh, app, asha, ravi, at } = await start(t), repo = gh.repos[0];
  const pull = (number: number, state: string, more?: object) => ({ number, state, title: `Pull ${number}`, commits: [{ sha: sha(2000 + number), message: 'Work' }], ...more });
  repo.pulls = [pull(500, 'OPEN', { draft: true }), pull(499, 'CLOSED'), ...Array.from({ length: 230 }, (_, i) => pull(400 - i, 'MERGED'))];
  await sendItem(app, 'record', sha(2500), record(sha(2500), made('sess-0001', 2)));
  const open = (await asha(`${at}/pulls`)).body;
  assert.deepEqual([open.counts, open.pulls.length, open.pulls[0].draft, open.pulls[0].sessions, open.pulls[0].recorded, open.pulls[0].count], [{ open: 1, merged: 230, closed: 1 }, 1, true, 1, 1, 1]);
  const numbers = async q => (await asha(`${at}/pulls?state=merged&${q}`)).body.pulls.map(p => p.number);
  const first = await numbers('per=50'), second = await numbers('per=50&page=2');
  assert.deepEqual([first[0], first.length, second[0]], [400, 50, 350]);
  assert.deepEqual((await numbers('per=100&page=3')).slice(0, 2), [200, 199], 'straight to a page nobody turned to');
  assert.deepEqual(await numbers('per=100&page=9'), [], 'past the end');
  assert.equal((await asha(`${at}/pulls?state=merged&per=50&page=5`)).body.pages, 5);
  assert.equal((await asha(`${at}/pulls?state=all`)).status, 400);
  for (const path of ['/pulls', '/pulls/500']) assert.equal((await ravi(at + path)).status, 403, path);
});

test('a pull request gathers the turns and sessions of all its commits', async t => {
  const { gh, app, asha, at } = await start(t);
  gh.repos[0].pulls = [{ number: 12, state: 'OPEN', title: 'Match payouts', body: 'Why', commits: Array.from({ length: 130 }, (_, i) => ({ sha: sha(3000 + i), message: `Step ${i}` })), files: [{ filename: 'src/pay.js', status: 'modified', additions: 1, deletions: 0 }, { filename: 'by-hand.js', status: 'added', additions: 1, deletions: 0 }] }];
  await sendItem(app, 'record', sha(3000), record(sha(3000), made('sess-0001', 2)));
  await sendItem(app, 'record', sha(3129), record(sha(3129), made('sess-0002', 5)));
  const p = (await asha(`${at}/pulls/12`)).body;
  assert.deepEqual([p.commits.length, p.commits[129].sessions, p.commits[1].recorded, p.body], [130, 1, false, 'Why']);
  assert.deepEqual(p.files.map(f => f.turns.map(x => `${x.session} t${x.turn}`)), [['sess-0001 t2', 'sess-0002 t5'], []]);
  assert.deepEqual(p.sessions.map(s => s.id), ['sess-0001', 'sess-0002']);
  assert.equal((await asha(`${at}/pulls/13`)).status, 404);
});

test('what a merge made on GitHub leads back through its pull request, without CI having linked it', async t => {
  const { gh, app, asha, at } = await start(t), [squash, rebase, merge, plain] = gh.repos[0].branches.main;
  const branch = [{ sha: sha(4001), message: 'One' }, { sha: sha(4002), message: 'Two' }];
  merge.parents = 2; rebase.message = 'Two';
  gh.repos[0].pulls = [{ number: 1, state: 'MERGED', title: 'S', landed: squash.sha, commits: branch }, { number: 2, state: 'MERGED', title: 'R', landed: rebase.sha, commits: branch }, { number: 3, state: 'MERGED', title: 'M', landed: merge.sha, commits: branch }, { number: 4, state: 'OPEN', title: 'O', commits: [plain] }];
  await sendItem(app, 'record', sha(4001), record(sha(4001), made('sess-0001', 1)));
  await sendItem(app, 'record', sha(4002), record(sha(4002), made('sess-0002', 2)));
  const get = async c => (await asha(`${at}/commits/${c.sha}`)).body;
  const s = await get(squash), r = await get(rebase), m = await get(merge), o = await get(plain);
  assert.deepEqual([s.cameFrom.how, s.cameFrom.pr, s.sessions.length], ['squash-merge', 1, 2]);
  assert.deepEqual([r.cameFrom.how, r.sessions.map(x => x.id)], ['rebase-merge', ['sess-0002']], 'only the commit it stands for');
  assert.deepEqual([m.cameFrom.how, m.sessions.length], ['merge', 2]);
  assert.deepEqual([o.cameFrom, o.pull.number, o.recorded], [undefined, 4, false], 'being in a pull request is not having come from it');
  assert.deepEqual((await asha(`${at}/commits`)).body.commits.slice(0, 4).map(c => c.sessions), [2, 1, 2, 0]);
});

test('an App without the pull request permission still shows commits, and says what is missing', async t => {
  const { gh, asha, at } = await start(t);
  t.mock.method(console, 'error', () => {});
  gh.lacks = ['pull_requests'];
  assert.equal((await asha(`${at}/commits`)).body.commits.length, 25);
  assert.equal((await asha(`${at}/commits/${sha(1)}`)).status, 200);
  const no = await asha(`${at}/pulls`);
  assert.deepEqual([no.status, /lacks a permission: contents, pull requests/.test(no.body.error)], [503, true]);
});

test('branches: last worked on first, compared with main, with their pull request and sessions', async t => {
  const { gh, app, asha, at } = await start(t), repo = gh.repos[0], main = repo.branches.main;
  repo.branches = { main };
  for (let i = 0; i < 130; i++) repo.branches[`old/${i}`] = [{ sha: sha(6000 + i), message: 'Old', at: '2026-01-01T10:00:00Z' }, ...main];
  repo.branches['feat/pay "now"'] = [{ sha: sha(5002), message: 'Two', at: '2026-12-10T10:00:00Z', files: [{ filename: 'src/pay.js', status: 'modified', additions: 1, deletions: 0 }] }, { sha: sha(5001), message: 'One' }, ...main.slice(2)];
  repo.pulls = [{ number: 8, state: 'OPEN', title: 'Pay', branch: 'feat/pay "now"', commits: [] }];
  await sendItem(app, 'record', sha(5001), record(sha(5001), made('sess-0001', 2)));
  const first = (await asha(`${at}/branches?per=100`)).body, b = first.branches[0];
  assert.deepEqual([first.main, first.total, first.pages, first.branches.length], ['main', 131, 2, 100]);
  assert.deepEqual([b.name, b.ahead, b.behind, b.sessions, b.recorded, b.pull.number], ['feat/pay "now"', 2, 2, 1, 1, 8]);
  assert.equal((await asha(`${at}/branches?per=100&page=2`)).body.branches.length, 31);
  assert.ok(!first.branches.some(x => x.name === 'main'), 'main is what they are compared with');
  assert.deepEqual((await asha(`${at}/branches?search=PAY`)).body.branches.map(x => x.name), ['feat/pay "now"']);

  const one = (await asha(`${at}/branches/${encodeURIComponent('feat/pay "now"')}`)).body;
  assert.deepEqual([one.commits.map(c => c.subject), one.behind, one.sessions[0].id, one.files[0].turns[0].turn, one.pull.state], [['One', 'Two'], 2, 'sess-0001', 2, 'open']);
  assert.equal((await asha(`${at}/branches/nope`)).status, 404);

  t.mock.method(console, 'error', () => {});
  gh.lacks = ['pull_requests'];
  const without = await asha(`${at}/branches?search=old/1&per=10`);
  assert.deepEqual([without.status, without.body.branches.length, without.body.branches[0].pull], [200, 10, undefined], 'no permission for pull requests: branches all the same');
});

test('a branch of many commits keeps its files', async t => {
  const { gh, asha, at } = await start(t), repo = gh.repos[0];
  repo.branches.long = [...Array.from({ length: 230 }, (_, i) => ({ sha: sha(7000 + i), message: `Step ${230 - i}`, files: i ? [] : [{ filename: 'a.js', status: 'added', additions: 1, deletions: 0 }] })), ...repo.branches.main];
  const long = (await asha(`${at}/branches/long`)).body;
  assert.deepEqual([long.commits.length, long.commits[0].subject, long.files.length, long.ahead], [230, 'Step 1', 1, 230]);
});

test('an empty repository is a project without branches', async t => {
  const { gh, asha, at } = await start(t);
  gh.repos[0].branches = {};
  assert.deepEqual((await asha(`${at}/branch-names`)).body, { names: [] });
  assert.deepEqual((await asha(`${at}/branches`)).body.branches, []);
});

test('a handoff sorted by what became of the work: open, merged, closed, only in commits, nowhere yet', async t => {
  const { gh, app, asha } = await start(t);
  gh.repos[0].readers = ['asha', 'ravi'];
  await app.access.connect('acme/payments', 'asha');  // asks again who reads it
  const person = app.people.get('asha'), ids = ['open', 'both', 'merged', 'amended', 'closed', 'commit', 'none'].map(x => `sess-${x}`);
  for (const id of ids) app.sessions.push('asha', id, shareFile(id, [id]), { repo: A });
  const commit = { open: 8001, both: 8002, merged: 8003, amended: 8004, closed: 8006, commit: 8007 };
  for (const [id, n] of Object.entries(commit)) await sendItem(app, 'record', sha(n), record(sha(n), { session: `sess-${id}`, steps: ['t1/c1'] }));
  await sendItem(app, 'record', sha(8008), record(sha(8008), { session: 'sess-both', steps: ['t1/c2'] }));
  await sendItem(app, 'link', sha(8005), link(sha(8005), [sha(8004)], 'amend'));
  const pull = (number, state, ...n) => ({ number, state, title: `P${number}`, commits: n.map(x => ({ sha: sha(x), message: 'x' })) });
  gh.repos[0].pulls = [pull(5, 'OPEN', 8001, 8002), pull(4, 'MERGED', 8003, 8008), pull(3, 'MERGED', 8005), pull(2, 'CLOSED', 8006)];
  const { id } = app.handoffs.offer(person!, { to: 'ravi', sessions: ids }), at = `/handoffs/${id}/pulls`;
  gh.lacks = ['pull_requests'];
  const silent = (await asha(at)).body;
  assert.match(silent.silent, /lacks a permission/);
  assert.deepEqual(silent.groups.map(g => g.state), ['commits', 'none'], 'the work is there, unsorted, and it says why');
  gh.lacks = [];
  const got = (await asha(at)).body;
  assert.deepEqual(Object.fromEntries(got.groups.map(g => [g.state, g.sessions])), { open: ['sess-open', 'sess-both'], merged: ['sess-merged', 'sess-amended'], closed: ['sess-closed'], commits: ['sess-commit'], none: ['sess-none'] });
  assert.deepEqual(got.pulls['sess-both'].map(p => [p.number, p.state]), [[5, 'open'], [4, 'merged']], 'each once, with every pull request it is behind');

  // Under its new owner, who already had a session of that name, it is still found.
  app.sessions.push('ravi', 'sess-open', shareFile('sess-open', ['Mine']), { repo: A });
  app.handoffs.accept(app.people.get('ravi')!, id);
  const after = (await asha(at)).body;
  assert.deepEqual(after.groups[0], { state: 'open', sessions: ['sess-open-2', 'sess-both'] });
});
