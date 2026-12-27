// Sessions that went with commits, listed for who sent them.
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { fakeGitHub } from '../../test/helpers/fake-github.ts';
import { gitText, newRepo, objectsOf, shareFile, tempDir } from '../../test/helpers/git.ts';

const A = 'repo-aaaa-1111', B = 'repo-bbbb-2222';
const sha = n => String(n).padStart(40, 'a');

async function start(t) {
  const gh = await fakeGitHub(t), dir = tempDir('we-in-commits-'), git = newRepo();
  gh.user('asha', 101); gh.user('ravi', 102);
  const main = [{ sha: sha(1), message: 'Add the key' }];
  gh.repo('acme/payments', 1, { readers: ['asha', 'ravi'], repoId: A, branches: { main } });
  gh.repo('acme/web', 2, { readers: ['asha', 'ravi'], repoId: B, branches: { main } });
  const open = async () => {
    const app = createApp(dir, { host: gh.host(), publicUrl: 'http://127.0.0.1' });
    app.httpServer.keepAliveTimeout = 120_000;  // git runs in this process too: see helpers/git.ts
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
    const as = (name: string) => {
      const { token } = app.people.addLaptop(name, 'test');
      return async (path: string, method = 'GET', body?: unknown): Promise<{ status: number; body: any }> => {
        const res = await fetch(`http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json() };
      };
    };
    return { app, as };
  };
  const { app, as } = await open();
  app.people.addFromHost('asha', { admin: true, github: { id: 101, login: 'asha' } }, 'setup');
  app.people.addFromHost('ravi', { github: { id: 102, login: 'ravi' } }, 'setup');
  for (const name of ['acme/payments', 'acme/web']) await app.access.connect(name, 'asha');
  const sendItem = async (by: string, kind: string, id: string, files: Record<string, string | Uint8Array>, repo = A) => {
    const tree = gitText(git, ['mktree'], Object.entries(files).map(([name, bytes]) => `100644 blob ${gitText(git, ['hash-object', '-w', '--stdin'], Buffer.from(bytes))}\t${name}`).join('\n') + '\n');
    const was = app.team.index(repo)[`${kind}:${id}`];  // a newer version is built on the one there
    const version = gitText(git, ['commit-tree', tree, ...(was ? ['-p', was] : []), '-m', 'v']);
    app.team.receive(repo, objectsOf(git, [version]), by);
    await app.team.send(repo, [{ kind, id, version }], [], by);
  };
  // The git name in every one of them is Ravi's: it is not what decides whose they are.
  const session = (by: string, id: string, { recorder = 'rec-1', requests = ['Add the key'], repo = A, pushedAt = '2026-12-02T09:00:00.000Z' } = {}) =>
    sendItem(by, 'session', `${recorder}/${id}`, { 'session.wisdom-share': shareFile(id, requests), 'meta.json': JSON.stringify({ harness: 'claude-code', pushedAt, identity: { name: 'Ravi' } }) }, repo);
  const record = (by: string, commit: string, id: string, last: number, subject: string) => sendItem(by, 'record', commit, { 'record.json': JSON.stringify({
    kind: 'wisdom-commit-record', version: 1, commit: { sha: commit, subject }, recorder: 'rec-1', steps: [], files: [], sessions: [{ id, recorder: 'rec-1', turns: [1, last] }] }) });
  const link = (commit: string, from: string[]) => sendItem('ci', 'link', commit, { 'link.json': JSON.stringify({ kind: 'wisdom-commit-link', version: 1, commit, from, how: 'squash-merge' }) });
  return { gh, app, as, open, session, record, link };
}
const ids = (found: { body: any }) => found.body.sessions.map(s => s.id);
const SCOPE = '/sessions?scope=commits';

test('a person sees what they sent, with its commits; the git name in it decides nothing', async t => {
  const { as, session, record, link } = await start(t), asha = as('asha'), ravi = as('ravi');
  assert.deepEqual((await asha(SCOPE)).body, { sessions: [] });
  await session('asha', 'sess-0001', { requests: ['Add the key', 'And a test'] });
  await record('asha', sha(1), 'sess-0001', 1, 'Add the key');
  await record('asha', sha(2), 'sess-0001', 2, 'Test it');
  await link(sha(3), [sha(2)]);
  await session('asha', 'sess-0002', { repo: B, pushedAt: '2026-12-05T09:00:00.000Z' });
  await session('ravi', 'sess-0003', { recorder: 'rec-2' });

  const mine = await asha(SCOPE);
  assert.deepEqual(ids(mine), ['sess-0002', 'sess-0001'], 'newest first, across projects');
  const { recorded, ...s } = mine.body.sessions[1];
  assert.deepEqual(s, { repo: A, repoName: 'acme/payments', recorder: 'rec-1', id: 'sess-0001', name: 'Add the key', pushedAt: '2026-12-02T09:00:00.000Z',
    commits: [{ sha: sha(2), subject: 'Test it', became: [sha(3)], turn: 2 }, { sha: sha(1), subject: 'Add the key', turn: 1 }] });
  assert.deepEqual([recorded.turns, recorded.harness, recorded.firstRequest], [2, 'claude-code', 'Add the key']);
  assert.deepEqual(ids(await ravi(SCOPE)), ['sess-0003']);
  await session('ravi', 'sess-0001');  // sent again by someone else: still hers
  assert.deepEqual(ids(await ravi(SCOPE)), ['sess-0003']);
});

test('it and a private push of the same session stay apart, and each names the other', async t => {
  const { app, as, session } = await start(t), asha = as('asha'), ravi = as('ravi');
  await session('asha', 'sess-0001');
  assert.equal((await asha(`/repos/${A}/sessions/rec-1/sess-0001`)).body.yours, undefined);
  app.sessions.push('asha', 'sess-0001', shareFile('sess-0001', ['Add the key', 'More, not committed']), { repo: A });
  app.sessions.share({ name: 'asha' }, 'sess-0001', ['ravi']);
  const [s] = (await asha(SCOPE)).body.sessions;
  assert.deepEqual([s.yours, s.recorded.turns], ['sess-0001', 1]);
  assert.deepEqual((await asha('/sessions/asha/sess-0001')).body.inCommits, { repo: A, recorder: 'rec-1', id: 'sess-0001' });
  assert.equal((await asha(`/repos/${A}/sessions/rec-1/sess-0001`)).body.yours, 'sess-0001');
  assert.equal((await ravi('/sessions/asha/sess-0001')).body.inCommits, undefined, 'only for its owner');
  assert.equal((await ravi(`/repos/${A}/sessions/rec-1/sess-0001`)).body.yours, undefined);
  await asha('/sessions/sess-0001', 'DELETE');
  assert.deepEqual(ids(await asha(SCOPE)), ['sess-0001'], 'deleting the private copy leaves the one with the code');
});

test('gone with the repository, or when the team deletes it; a restart forgets nothing', async t => {
  const { app, as, open, session } = await start(t), asha = as('asha');
  await session('asha', 'sess-0001');
  await session('asha', 'sess-0002', { repo: B });
  await session('asha', 'sess-0004');
  await app.team.send(A, [], [{ kind: 'session', id: 'rec-1/sess-0004' }], 'asha');
  assert.deepEqual(ids(await asha(SCOPE)).sort(), ['sess-0001', 'sess-0002']);
  const later = await open();
  assert.deepEqual(ids(await later.as('asha')(SCOPE)).sort(), ['sess-0001', 'sess-0002']);
  app.access.disconnect(B, 'asha');
  assert.deepEqual(ids(await asha(SCOPE)), ['sess-0001']);
});

test('someone given a removed person\'s name does not get their sessions', async t => {
  const { app, as, session } = await start(t);
  await session('ravi', 'sess-0001');
  assert.deepEqual(ids(await as('ravi')(SCOPE)), ['sess-0001']);
  await new Promise(resolve => setTimeout(resolve, 5));
  app.departure.remove('ravi', { to: [], by: 'asha' });
  app.people.addFromHost('ravi', { github: { id: 102, login: 'ravi' } }, 'asha');
  assert.deepEqual(ids(await as('ravi')(SCOPE)), []);
});

test('without a code host there is nothing to open them through, and the server says so', async t => {
  const app = createApp(tempDir('we-in-commits-'));
  app.httpServer.keepAliveTimeout = 120_000;  // git runs in this process too: see helpers/git.ts
    await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const { token } = app.people.add('asha', { repos: [A] });
  const res = await fetch(`http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1${SCOPE}`, { headers: { authorization: `Bearer ${token}` } });
  assert.match((await res.json() as any).error, /no code host/);
});
