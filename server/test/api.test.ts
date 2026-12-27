import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { shareFile, tempDir } from '../../test/helpers/git.ts';

const REPO_A = 'repo-aaaa-1111';
const REPO_B = 'repo-bbbb-2222';

async function start() {
  const app = createApp(tempDir('we-api-'));
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`;
  const as = token => async (method: string, path: string, body?: unknown, raw?: Uint8Array<ArrayBuffer>): Promise<{ status: number; body: any }> => {
    const res = await fetch(url + path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, body: type.includes('json') ? await res.json() as any : Buffer.from(await res.arrayBuffer()) };
  };
  return { app, url, as, close: () => new Promise(resolve => app.httpServer.close(resolve)) };
}

test('sign-in: health is open, everything else needs a valid token', async t => {
  const { as, close } = await start();
  t.after(close);
  assert.equal((await as('none')('GET', '/v1/health')).status, 200);
  assert.equal((await as('wse_wrong')('GET', '/v1/me')).status, 401);
});

test('people: the first Admin adds a member; members cannot manage people', async t => {
  const { app, as, close } = await start();
  t.after(close);
  const { token: adminToken } = app.people.add('asha', { admin: true, repos: ['*'] });
  const admin = as(adminToken);
  assert.equal((await admin('GET', '/v1/me')).body.name, 'asha');
  const added = await admin('POST', '/v1/people', { name: 'ravi', repos: [REPO_A] });
  assert.equal(added.status, 200);
  const ravi = as(added.body.token);
  assert.equal((await ravi('GET', '/v1/me')).body.admin, false);
  assert.equal((await ravi('GET', '/v1/people')).status, 403);
  assert.equal((await ravi('POST', '/v1/people', { name: 'eve', repos: ['*'] })).status, 403);
  const audit = await admin('GET', '/v1/audit');
  assert.ok(audit.body.events.some(e => e.what === 'person' && e.name === 'ravi' && e.by === 'asha'));
});

test('team data follows repository access', async t => {
  const { app, as, close } = await start();
  t.after(close);
  const ravi = as(app.people.add('ravi', { repos: [REPO_A] }).token);
  assert.equal((await ravi('GET', `/v1/repos/${REPO_A}/index`)).status, 200);
  assert.equal((await ravi('GET', `/v1/repos/${REPO_B}/index`)).status, 403);
  assert.equal((await ravi('POST', `/v1/repos/${REPO_B}/send`, { put: [] })).status, 403);
});

test('own sessions: private, versioned, shared, unshared and deleted', async t => {
  const { app, as, close } = await start();
  t.after(close);
  const asha = as(app.people.add('asha', { admin: true, repos: ['*'] }).token);
  const ravi = as(app.people.add('ravi', { repos: [REPO_A] }).token);
  const meera = as(app.people.add('meera', { repos: [REPO_B] }).token);

  const one = shareFile('sess-0001', ['Fix login']), two = shareFile('sess-0001', ['Fix login', 'Add a test']);
  const v1 = await asha('PUT', `/v1/sessions/sess-0001?repo=${REPO_A}&name=Fix%20login`, undefined, one);
  assert.equal(v1.status, 200);
  assert.equal(v1.body.versions, 1);
  assert.equal((await asha('PUT', '/v1/sessions/sess-0001', undefined, two)).body.versions, 2);

  // Private: nobody else sees it, an Admin included. Asha is an Admin; Ravi asks.
  assert.equal((await ravi('GET', '/v1/sessions/asha/sess-0001')).status, 404);
  assert.deepEqual((await ravi('GET', '/v1/sessions?scope=shared')).body.sessions, []);

  // Shared only with someone who can read its repository.
  assert.equal((await asha('POST', '/v1/sessions/sess-0001/share', { with: ['meera'] })).status, 400);
  assert.deepEqual((await asha('POST', '/v1/sessions/sess-0001/share', { with: ['ravi'] })).body.sharedWith, ['ravi']);
  assert.equal((await meera('GET', '/v1/sessions/asha/sess-0001')).status, 404);

  const latest = await ravi('GET', '/v1/sessions/asha/sess-0001/file');
  assert.deepEqual(latest.body, two);
  assert.deepEqual((await ravi('GET', '/v1/sessions/asha/sess-0001/file?version=1')).body, one);
  assert.equal((await ravi('GET', '/v1/sessions?scope=shared')).body.sessions[0].name, 'Fix login');

  // Only the owner shares or deletes.
  assert.equal((await ravi('POST', '/v1/sessions/sess-0001/share', { with: ['ravi'] })).status, 404);
  assert.equal((await ravi('DELETE', '/v1/sessions/sess-0001')).status, 404);

  await asha('POST', '/v1/sessions/sess-0001/unshare', { with: ['ravi'] });
  assert.equal((await ravi('GET', '/v1/sessions/asha/sess-0001/file')).status, 404);

  assert.equal((await asha('DELETE', '/v1/sessions/sess-0001')).status, 200);
  assert.equal((await asha('GET', '/v1/sessions/asha/sess-0001')).status, 404);
  assert.deepEqual(app.shelf.list('sessions/asha'), []);
});

test('a session pushed to a repository the person cannot read is refused', async t => {
  const { app, as, close } = await start();
  t.after(close);
  const ravi = as(app.people.add('ravi', { repos: [REPO_A] }).token);
  assert.equal((await ravi('PUT', `/v1/sessions/sess-0002?repo=${REPO_B}`, undefined, shareFile('sess-0002'))).status, 403);
});

const INTENT = '## Goal\nStop double refunds after a crash.\n\n## What happened\n1. Found where a retry pays twice (t1).\n2. Added the key (t2).\n\n## Outcome\nDone; not committed yet.';

test('attributes: the name is the first request until renamed; tags and intent are the owner\'s', async t => {
  const { app, as, close } = await start();
  t.after(close);
  const asha = as(app.people.add('asha', { repos: [REPO_A] }).token);
  const ravi = as(app.people.add('ravi', { repos: [REPO_A] }).token);

  const pushed = await asha('PUT', `/v1/sessions/sess-0003?repo=${REPO_A}`, undefined, shareFile('sess-0003', ['Make   the refund\nworker idempotent', 'Add the key'], { harness: 'codex', status: 'recording' }));
  assert.equal(pushed.body.name, 'Make the refund worker idempotent', 'the first request, on one line');
  assert.equal(pushed.body.named, false);
  assert.deepEqual(pushed.body.recorded, { harness: 'codex', startedAt: '2026-12-01T09:00:00.000Z', status: 'recording', turns: 2, firstRequest: 'Make the refund worker idempotent' });
  assert.deepEqual(pushed.body.tags, []);
  assert.equal(pushed.body.intent, null, 'empty by default, and empty means nothing');

  const set = await asha('PATCH', '/v1/sessions/sess-0003', { name: 'Refund keys', tags: ['payments', 'Refunds', 'payments', ' refunds '], intent: INTENT });
  assert.equal(set.status, 200);
  assert.equal(set.body.name, 'Refund keys');
  assert.deepEqual(set.body.tags, ['payments', 'Refunds']);
  assert.equal(set.body.intent.text, INTENT);
  assert.equal(set.body.intent.by, 'owner', 'whoever drafted it, the owner sent it');

  // A new version keeps the attributes, and its recorded facts follow the new file.
  const v2 = await asha('PUT', '/v1/sessions/sess-0003', undefined, shareFile('sess-0003', ['Make the refund worker idempotent', 'Add the key', 'Run the tests'], { harness: 'codex' }));
  assert.equal(v2.body.name, 'Refund keys');
  assert.deepEqual(v2.body.tags, ['payments', 'Refunds']);
  assert.equal(v2.body.recorded.turns, 3);

  // Readers see them; only the owner changes them.
  await asha('POST', '/v1/sessions/sess-0003/share', { with: ['ravi'] });
  assert.equal((await ravi('GET', '/v1/sessions/asha/sess-0003')).body.intent.text, INTENT);
  assert.equal((await ravi('PATCH', '/v1/sessions/sess-0003', { name: 'mine now' })).status, 404);
  assert.equal((await ravi('GET', '/v1/sessions?scope=shared&tag=refunds')).body.sessions.length, 1);
  assert.equal((await ravi('GET', '/v1/sessions?scope=shared&tag=other')).body.sessions.length, 0);

  // Emptied: the name goes back to the first request, the intent to nothing.
  const cleared = await asha('PATCH', '/v1/sessions/sess-0003', { name: '', intent: '' });
  assert.equal(cleared.body.name, 'Make the refund worker idempotent');
  assert.equal(cleared.body.intent, null);
  assert.deepEqual(cleared.body.tags, ['payments', 'Refunds'], 'what was not given stays');

  assert.equal((await asha('PATCH', '/v1/sessions/sess-0003', { tags: ['<script>'] })).status, 400);
  assert.equal((await asha('PATCH', '/v1/sessions/sess-0003', { intent: 'Stop double refunds.' })).status, 400, 'not in the format');
  const tooFar = await asha('PATCH', '/v1/sessions/sess-0003', { intent: INTENT.replace('(t2)', '(t9)') });
  assert.equal(tooFar.status, 400);
  assert.match(tooFar.body.error, /cites t9, but the session has 3 turns/);
  assert.ok(app.events.day(new Date().toISOString().slice(0, 10)).some(e => e.what === 'session-attributes' && (e.intent as { text?: string } | null | undefined)?.text === INTENT), 'kept as events, to rebuild from');
});

test('a push that is not a share file, or holds another session, is refused', async t => {
  const { app, as, close } = await start();
  t.after(close);
  const asha = as(app.people.add('asha', { repos: [REPO_A] }).token);
  assert.equal((await asha('PUT', '/v1/sessions/sess-0004', undefined, Buffer.from('plain text'))).status, 400);
  assert.equal((await asha('PUT', '/v1/sessions/sess-0004', undefined, shareFile('sess-9999'))).status, 400);
});

test('groups: each person\'s own, one per session, never seen by anyone else', async t => {
  const { app, as, close } = await start();
  t.after(close);
  const asha = as(app.people.add('asha', { repos: [REPO_A] }).token);
  const ravi = as(app.people.add('ravi', { repos: [REPO_A] }).token);
  for (const id of ['sess-0101', 'sess-0102', 'sess-0103']) await asha('PUT', `/v1/sessions/${id}?repo=${REPO_A}`, undefined, shareFile(id));
  await ravi('PUT', `/v1/sessions/sess-0201?repo=${REPO_A}`, undefined, shareFile('sess-0201'));

  const spikes = (await asha('POST', '/v1/groups', { name: 'Queue spikes', about: 'Trying queues for webhooks' })).body;
  assert.match(spikes.id, /^g-[0-9a-f]{8}$/);
  assert.equal((await asha('POST', '/v1/groups', { name: 'queue SPIKES' })).status, 400, 'names are unique, case aside');
  assert.equal((await asha('POST', '/v1/groups', { name: '<script>' })).status, 400);
  const wip = (await asha('POST', '/v1/groups', { name: 'Refunds WIP' })).body;

  // One group per session: filing again moves it.
  assert.equal((await asha('PATCH', '/v1/sessions/sess-0101', { group: spikes.id })).body.group, spikes.id);
  await asha('PATCH', '/v1/sessions/sess-0102', { group: spikes.id });
  assert.equal((await asha('PATCH', '/v1/sessions/sess-0102', { group: wip.id })).body.group, wip.id);
  const counts = Object.fromEntries((await asha('GET', '/v1/groups')).body.groups.map(g => [g.name, g.sessions]));
  assert.deepEqual(counts, { 'Queue spikes': 1, 'Refunds WIP': 1 });
  assert.deepEqual((await asha('GET', `/v1/sessions?group=${spikes.id}`)).body.sessions.map(s => s.id), ['sess-0101']);
  assert.deepEqual((await asha('GET', '/v1/sessions?group=none')).body.sessions.map(s => s.id), ['sess-0103']);

  // All or nothing: a refused tag leaves the session where it was, and an unknown group leaves its name.
  assert.equal((await asha('PATCH', '/v1/sessions/sess-0101', { group: wip.id, tags: ['<x>'] })).status, 400);
  assert.equal((await asha('PATCH', '/v1/sessions/sess-0101', { group: 'g-00000000', name: 'Lost' })).status, 404);
  const same = (await asha('GET', '/v1/sessions/asha/sess-0101')).body;
  assert.deepEqual([same.group, same.named], [spikes.id, false]);

  // Filing does not touch the other attributes, and they do not touch the group.
  const named = await asha('PATCH', '/v1/sessions/sess-0101', { name: 'Queue try' });
  assert.equal(named.body.group, spikes.id);
  assert.equal(named.body.name, 'Queue try');

  // Private: a reader of the session never sees its group; nobody files what is not theirs.
  await asha('POST', '/v1/sessions/sess-0101/share', { with: ['ravi'] });
  const asRavi = (await ravi('GET', '/v1/sessions/asha/sess-0101')).body;
  assert.equal('group' in asRavi, false);
  assert.equal((await ravi('GET', '/v1/sessions?scope=shared')).body.sessions.some(s => 'group' in s), false);
  assert.deepEqual((await ravi('GET', '/v1/groups')).body.groups, []);
  assert.equal((await ravi('PATCH', '/v1/sessions/sess-0101', { group: spikes.id })).status, 404);
  assert.equal((await ravi('PATCH', '/v1/sessions/sess-0201', { group: spikes.id })).status, 404, 'another person\'s group is not found');
  assert.equal((await ravi('PATCH', `/v1/groups/${spikes.id}`, { name: 'mine' })).status, 404);

  // Rename keeps the sessions; delete leaves them, ungrouped; a deleted session leaves no trace.
  assert.equal((await asha('PATCH', `/v1/groups/${spikes.id}`, { name: 'Webhook queues' })).body.name, 'Webhook queues');
  assert.equal((await asha('GET', '/v1/sessions/asha/sess-0101')).body.group, spikes.id);
  await asha('DELETE', `/v1/groups/${spikes.id}`);
  assert.equal((await asha('GET', '/v1/sessions/asha/sess-0101')).body.group, null);
  assert.equal((await asha('GET', '/v1/sessions')).body.sessions.length, 3, 'no session deleted with its group');
  await asha('DELETE', '/v1/sessions/sess-0102');
  assert.equal((await asha('GET', '/v1/groups')).body.groups[0].sessions, 0);
  assert.equal((await asha('PATCH', '/v1/sessions/sess-0103', { group: null })).body.group, null);
});
