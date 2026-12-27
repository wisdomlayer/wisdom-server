// The client store against a real running server: what Wisdom does on push and on fetch,
// between two clones, through `stores['wisdom-server']` exactly as Wisdom loads it.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { stores } from '../src/index.ts';
import { createApp } from '../server/src/app.ts';
import { commitFiles, newRepo, SendFailed, shareFile, tempDir, testKit } from './helpers/git.ts';

const REPO = 'f72e9a94-test-repo';

async function start() {
  const app = createApp(tempDir('we-store-'));
  app.httpServer.keepAliveTimeout = 120_000;  // git runs in this process too: while it does, nobody hears that an idle connection was closed
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`;
  return { app, url, close: () => new Promise(resolve => app.httpServer.close(resolve)) };
}

function clone(url: string, token?: string) {
  const dir = newRepo('we-clone-');
  const kit = testKit();
  const remote = stores['wisdom-server'](dir, { version: 1, repoId: REPO, server: url }, undefined, kit);
  return { dir, kit, remote, store: kit.commitData(dir).store };
}

test('a push from one clone arrives in another; nothing else is needed', async t => {
  const { app, url, close } = await start();
  t.after(close);
  process.env.WISDOM_SERVER_TOKEN = app.people.add('alice', { repos: [REPO] }).token;
  t.after(() => delete process.env.WISDOM_SERVER_TOKEN);
  const alice = clone(url), bob = clone(url);

  // Alice's clone records a commit's record and her session, then pushes them.
  const record = commitFiles(alice.dir, { 'record.json': '{"commit":"abc"}' });
  const session = commitFiles(alice.dir, { 'session.wisdom-share': 'the evidence' });
  await alice.remote.send([{ kind: 'record', id: 'abc', version: record }, { kind: 'session', id: 'alice/s1', version: session }]);

  const index = await bob.remote.index();
  assert.equal(index.size, 2);
  assert.deepEqual(index.ids('session'), ['alice/s1']);
  assert.equal(await bob.remote.bring(index, [{ kind: 'record', id: 'abc' }, { kind: 'session', id: 'alice/s1' }]), 2);
  assert.equal(bob.store.version('records', 'team', 'abc'), record);
  assert.equal(bob.store.version('sessions', 'team', 'alice/s1'), session);
  assert.equal(await bob.remote.bring(index, [{ kind: 'record', id: 'abc' }]), 0, 'nothing twice');

  // A newer version builds on the old: only what is new travels.
  const record2 = commitFiles(alice.dir, { 'record.json': '{"commit":"abc","guide":"final"}' }, record);
  await alice.remote.send([{ kind: 'record', id: 'abc', version: record2 }]);
  const after = await bob.remote.index();
  await bob.remote.bringAll(after, ['record']);
  assert.equal(bob.store.version('records', 'team', 'abc'), record2);

  // A deletion: the item leaves the team's index.
  await alice.remote.send([], [{ kind: 'session', id: 'alice/s1' }]);
  assert.equal((await bob.remote.index()).has({ kind: 'session', id: 'alice/s1' }), false);
});

test('someone pushed first: the send fails with Wisdom\'s SendFailed, so Wisdom settles and retries', async t => {
  const { app, url, close } = await start();
  t.after(close);
  process.env.WISDOM_SERVER_TOKEN = app.people.add('alice', { repos: [REPO] }).token;
  t.after(() => delete process.env.WISDOM_SERVER_TOKEN);
  const alice = clone(url), bob = clone(url);

  const base = commitFiles(alice.dir, { 'record.json': 'base' });
  await alice.remote.send([{ kind: 'record', id: 'c1', version: base }]);
  await bob.remote.bring(await bob.remote.index(), [{ kind: 'record', id: 'c1' }]);

  const fromAlice = commitFiles(alice.dir, { 'record.json': 'alice' }, base);
  const fromBob = commitFiles(bob.dir, { 'record.json': 'bob' }, base);
  await alice.remote.send([{ kind: 'record', id: 'c1', version: fromAlice }]);
  await assert.rejects(bob.remote.send([{ kind: 'record', id: 'c1', version: fromBob }]), error => error instanceof SendFailed && /does not build on/.test(error.message));

  // Settled the way Wisdom does: a version built on both, then sent again.
  await bob.remote.bring(await bob.remote.index(), [{ kind: 'record', id: 'c1' }]);
  const merged = commitFiles(bob.dir, { 'record.json': 'merged' }, fromAlice);
  await bob.remote.send([{ kind: 'record', id: 'c1', version: merged }]);
  assert.equal((await alice.remote.index()).get({ kind: 'record', id: 'c1' }), merged);
});

test('a session that is not here is read on the server, and only what this person may read of this repository', async t => {
  const { app, url, close } = await start();
  t.after(close);
  process.env.WISDOM_SERVER_TOKEN = app.people.add('alice', { repos: [REPO] }).token;
  t.after(() => delete process.env.WISDOM_SERVER_TOKEN);
  app.people.add('bob', { repos: [REPO] });
  const long = Array.from({ length: 3000 }, (_, i) => `line ${i} of the reply, long enough to fill it`).join('\n');
  const file = (id: string) => shareFile(id, ['Look', 'Plan it'], { replies: ['Looked.', long] });
  for (const [who, id, repo] of [['alice', 'mine-0001', REPO], ['alice', 'else-0001', 'other-repo-9999'], ['bob', 'bobs-0001', REPO], ['bob', 'team-0001', REPO]] as const) app.sessions.push(who, id, file(id), { repo });
  app.sessions.share({ name: 'bob' }, 'team-0001', ['alice']);
  const { remote } = clone(url), signal = new AbortController().signal, read = (request: Parameters<NonNullable<typeof remote.read>>[0]) => remote.read!(request, signal);

  assert.match((await read({ capture: 'mine', glance: true }))!, /^from the Wisdom server: alice\/mine-0001 \(yours, version 1\)\nsession mine-0001[^]*Plan it/);
  assert.match((await read({ capture: 'team-0001', open: 't1' }))!, /^[^\n]*bob's, shared with you[^\n]*\nt1 [^]*Looked\./);
  for (const capture of ['bobs-0001', 'else-0001', 'none-0001']) assert.equal(await read({ capture, glance: true }), undefined, capture);
  // A long reply's own request, sent back as it is.
  const first = (await read({ capture: 'mine-0001', open: 't2' }))!, next = JSON.parse(/continue: (\{.*?\})/.exec(first)![1]);
  const last = Number([...first.matchAll(/line (\d+) of/g)].at(-1)![1]);
  assert.match((await read(next))!, new RegExp(`line ${last + 1} of`));
  assert.ok(await read({ capture: 'mine-0001', open: 't1', filter: ['test-failures'] }));
  assert.ok(await read({ capture: 'mine-0001', open: 't1', raw: true }));
  await assert.rejects(read({ capture: 'mine-0001', open: 't9' }), /t9 does not exist: this session has t1–t2/);
  await assert.rejects(read({ capture: 'mine-0001', open: 't1', filter: ['ours'] }), /No filter is named ours/);
  await assert.rejects(remote.read!({ capture: 'mine-0001', glance: true }, AbortSignal.abort()), /cannot be reached/);

  process.env.WISDOM_SERVER_TOKEN = app.people.add('eve', { repos: ['other-repo-9999'] }).token;
  await assert.rejects(clone(url).remote.read!({ capture: 'mine-0001', glance: true }, signal), /cannot read repository/);
  delete process.env.WISDOM_SERVER_TOKEN;
  await assert.rejects(clone(url).remote.read!({ capture: 'mine-0001', glance: true }, signal), /Not signed in/);
});

test('a server from before reads says so', async t => {
  const old = http.createServer((req, res) => { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not found"}'); });
  await new Promise<void>(resolve => old.listen(0, '127.0.0.1', resolve));
  t.after(() => { old.closeAllConnections(); old.close(); });
  process.env.WISDOM_SERVER_TOKEN = 'wse_x';
  t.after(() => delete process.env.WISDOM_SERVER_TOKEN);
  await assert.rejects(clone(`http://127.0.0.1:${(old.address() as AddressInfo).port}`).remote.read!({ capture: 'mine-0001', glance: true }, new AbortController().signal), /older than this package: an Admin has to update it/);
});

test('clear messages when the server is not named, not signed in, unreachable, or not allowed', async t => {
  const { app, url, close } = await start();
  t.after(close);
  const kit = testKit();
  const dir = newRepo('we-clone-');
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  delete process.env.WISDOM_SERVER_URL;
  delete process.env.WISDOM_SERVER_TOKEN;
  process.env.WISDOM_ENTERPRISE_HOME = tempDir('we-home-');

  await assert.rejects(stores['wisdom-server'](dir, { repoId: REPO }, undefined, kit).index(), /No Wisdom server named/);
  await assert.rejects(stores['wisdom-server'](dir, { repoId: REPO, server: url }, undefined, kit).index(), /Not signed in/);

  process.env.WISDOM_SERVER_TOKEN = app.people.add('eve', { repos: ['other-repo-9999'] }).token;
  await assert.rejects(stores['wisdom-server'](dir, { repoId: REPO, server: url }, undefined, kit).index(), /does not let you read this repository/);

  const down = stores['wisdom-server'](dir, { repoId: REPO, server: 'http://127.0.0.1:9' }, undefined, kit);
  await assert.rejects(down.index(), /cannot be reached/);
  await assert.rejects(down.send([{ kind: 'record', id: 'x', version: commitFiles(dir, { a: '1' }) }]), SendFailed);
});
