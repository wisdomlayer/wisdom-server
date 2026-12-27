import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.ts';
import { newOwners } from '../src/departure.ts';
import { shareFile, tempDir } from '../../test/helpers/git.ts';

const REPO_A = 'repo-aaaa-1111';
const REPO_B = 'repo-bbbb-2222';
const INTENT = '## Goal\nStop double refunds.\n\n## Outcome\nDone.';

async function start(t) {
  const app = createApp(tempDir('we-leave-'));
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const port = (app.httpServer.address() as AddressInfo).port;
  const join = (name, options) => {
    const { token } = app.people.add(name, options);
    const call = async (method: string, path: string, body?: unknown, raw?: Uint8Array<ArrayBuffer>): Promise<{ status: number; body: any }> => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
      return { status: res.status, body: (res.headers.get('content-type') ?? '').includes('json') ? await res.json() as any : Buffer.from(await res.arrayBuffer()) };
    };
    return Object.assign(call, { token, push: (id: string, repo?: string, turns?: string[]) => call('PUT', `/v1/sessions/${id}${repo ? `?repo=${repo}` : ''}`, undefined, shareFile(id, turns)) });
  };
  return { app, port, join, asha: join('asha', { admin: true, repos: ['*'] }), ravi: join('ravi', { repos: [REPO_A, REPO_B] }), priya: join('priya', { repos: [REPO_A] }), meera: join('meera', { repos: [REPO_B] }) };
}

test('a person who owns sessions is not removed until someone else owns them', async t => {
  const { app, asha, ravi, priya } = await start(t);
  await ravi.push('sess-0001', REPO_A, ['A secret plan']);
  const refused = await asha('DELETE', '/v1/people/ravi');
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /ravi owns 1 session \(1 not shared with anyone; from repo-aaaa-1111\)/);
  assert.doesNotMatch(JSON.stringify(refused.body), /secret/, 'what it is about stays private');
  assert.equal((await ravi('GET', '/v1/me')).status, 200, 'a refused removal changes nothing');
  assert.equal((await asha('DELETE', '/v1/people/ravi?to=ravi')).status, 400);
  assert.equal((await asha('DELETE', '/v1/people/ravi?to=nobody')).status, 400);
  assert.equal((await priya('DELETE', '/v1/people/ravi?to=priya')).status, 403, 'Admins only');
  assert.equal(app.sessions.ownedBy('ravi').length, 1);
  assert.equal((await asha('DELETE', '/v1/people/meera')).body.removed, true, 'nothing owned, nothing to ask');
  assert.equal((await asha('DELETE', '/v1/people/meera')).body.removed, false);
});

test('the new owner gets every version, name, tags and intent; the recorder stays on record', async t => {
  const { app, asha, ravi, priya, meera, join } = await start(t);
  const dev = join('dev', { repos: [REPO_A] });
  const one = shareFile('sess-0001', ['Fix it']), two = shareFile('sess-0001', ['Fix it', 'Test it']);
  await ravi('PUT', `/v1/sessions/sess-0001?repo=${REPO_A}`, undefined, one);
  await ravi('PUT', '/v1/sessions/sess-0001', undefined, two);
  await ravi('PATCH', '/v1/sessions/sess-0001', { name: 'Refund keys', tags: ['refunds'], intent: INTENT });
  await ravi('POST', '/v1/sessions/sess-0001/share', { with: ['dev', 'priya'] });
  const group = (await ravi('POST', '/v1/groups', { name: 'My secret group' })).body;
  await ravi('PATCH', '/v1/sessions/sess-0001', { group: group.id });
  await ravi.push('sess-0002');
  await priya.push('sess-0009', REPO_A);
  await priya('POST', '/v1/sessions/sess-0009/share', { with: ['ravi'] });

  const out = await asha('DELETE', '/v1/people/ravi?to=priya');
  assert.deepEqual(out.body, { removed: true, sessions: 2, owners: { priya: { sessions: 2, unshared: 1 } } });
  assert.equal((await ravi('GET', '/v1/me')).status, 401);

  const s = (await priya('GET', '/v1/sessions/priya/sess-0001')).body;
  assert.deepEqual([s.owner, s.recordedBy, s.name, s.tags, s.intent.text, s.versions, s.group], ['priya', 'ravi', 'Refund keys', ['refunds'], INTENT, 2, null]);
  assert.deepEqual(s.sharedWith, ['dev'], 'its other readers stay');
  assert.deepEqual(s.handed.map(({ from, to, by }) => ({ from, to, by })), [{ from: 'ravi', to: 'priya', by: 'asha' }]);
  assert.deepEqual((await priya('GET', '/v1/sessions/priya/sess-0001/file?version=1')).body, one);
  assert.deepEqual((await dev('GET', '/v1/sessions/priya/sess-0001/file')).body, two);
  assert.equal((await asha('GET', '/v1/sessions/priya/sess-0002')).status, 404, 'the Admin who removed them still reads nothing');
  assert.equal((await priya('PATCH', '/v1/sessions/sess-0002', { name: 'Mine now' })).body.name, 'Mine now');

  // Someone new under the same name starts with nothing of theirs.
  assert.deepEqual(app.shelf.list('sessions/ravi'), []);
  const again = join('ravi', { repos: ['*'] });
  assert.deepEqual((await again('GET', '/v1/sessions?scope=shared')).body.sessions, []);
  assert.deepEqual((await again('GET', '/v1/groups')).body.groups, []);

  // The record of it, for everyone.
  const [entry] = (await meera('GET', '/v1/people/removed')).body.removed;
  assert.deepEqual([entry.name, entry.by, entry.sessions, entry.owners], ['ravi', 'asha', 2, { priya: { sessions: 2, unshared: 1 } }]);
});

test('a session goes only to someone who can read its repository', async t => {
  const { app, asha, ravi } = await start(t);
  await ravi.push('sess-0001', REPO_A);
  await ravi.push('sess-0002', REPO_B);
  const refused = await asha('DELETE', '/v1/people/ravi?to=priya');
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /priya cannot read repository repo-bbbb-2222/);
  assert.equal(app.sessions.ownedBy('ravi').length, 2, 'all or none: nothing moved');
  const out = await asha('DELETE', `/v1/people/ravi?to=priya&to=${REPO_B}:meera`);
  assert.deepEqual(Object.keys(out.body.owners).sort(), ['meera', 'priya']);
  assert.deepEqual(app.sessions.ownedBy('meera').map(s => s.id), ['sess-0002']);
});

test('a session id the new owner already has: both are kept', async t => {
  const { app, asha, ravi, priya } = await start(t);
  await ravi.push('sess-0001', REPO_A, ['From Ravi']);
  await priya.push('sess-0001', REPO_A, ['From Priya']);
  await asha('DELETE', '/v1/people/ravi?to=priya');
  assert.deepEqual((await priya('GET', '/v1/sessions')).body.sessions.map(s => [s.id, s.name, s.recordedBy]), [['sess-0001', 'From Priya', 'priya'], ['sess-0001-2', 'From Ravi', 'ravi']]);
});

test('stopped halfway at any step, nothing is lost, and asking again finishes it', async t => {
  for (let stopAt = 1; ; stopAt++) {
    const { app, ravi } = await start(t);
    await ravi.push('sess-0001', REPO_A, ['One']);
    await ravi.push('sess-0001', REPO_A, ['One', 'Two']);
    await ravi.push('sess-0002', REPO_A);
    const kept = { put: app.shelf.put, write: app.shelf.write, delete: app.shelf.delete };
    let steps = 0, stopped = false;
    for (const k of Object.keys(kept)) app.shelf[k] = function (...args) { if (++steps === stopAt) { stopped = true; throw new TypeError('stopped'); } return kept[k].apply(this, args); };
    try { app.departure.remove('ravi', { to: ['priya'], by: 'asha' }); } catch (error) { if (!stopped) throw error; }
    Object.assign(app.shelf, kept);
    if (!stopped) { assert.ok(stopAt > 8); break; }
    app.departure.remove('ravi', { to: ['priya'], by: 'asha' });
    const mine = app.sessions.list({ name: 'priya' });
    assert.deepEqual(mine.map(s => [s.id, s.versions]), [['sess-0001', 2], ['sess-0002', 1]], `stopped at step ${stopAt}`);
    for (const s of mine) for (let n = 1; n <= s.versions; n++) assert.ok(app.sessions.version({ name: 'priya' }, 'priya', s.id, n).bytes.length);
    assert.deepEqual(app.shelf.list('sessions/ravi'), []);
    assert.equal(app.people.get('ravi'), undefined);
    assert.ok(app.departure.removed().some(r => r.sessions === 2 && r.owners.priya.sessions === 2), `all counted, stopped at step ${stopAt}`);
  }
});

test('a push still arriving when its owner is removed is refused, not left without an owner', async t => {
  const { app, port, asha, ravi } = await start(t);
  const bytes = shareFile('sess-0001');
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', method: 'PUT', path: '/v1/sessions/sess-0001', headers: { authorization: `Bearer ${ravi.token}`, 'content-length': bytes.length } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.write(bytes.subarray(0, 10), async () => {
      await new Promise(r => setTimeout(r, 100));
      assert.equal((await asha('DELETE', '/v1/people/ravi')).body.removed, true);
      req.end(bytes.subarray(10));
    });
  });
  assert.equal(status, 401);
  assert.deepEqual(app.sessions.ownedBy('ravi'), []);
});

test('who owns them now, as written', () => {
  assert.deepEqual(newOwners(['priya', ` ${REPO_B}:meera `, '']), { all: 'priya', repos: new Map([[REPO_B, 'meera']]) });
  assert.throws(() => newOwners(['priya', 'meera']), /two new owners/);
  assert.throws(() => newOwners([':meera']), /not a new owner/);
  assert.throws(() => newOwners([`${REPO_B}:`]), /not a new owner/);
});
