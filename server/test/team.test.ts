import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { shareFile, tempDir } from '../../test/helpers/git.ts';

const A = 'repo-aaaa-1111', B = 'repo-bbbb-2222';

async function start(t) {
  const app = createApp(tempDir('we-team-'));
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const as = token => async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(`http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() as any };
  };
  const join = (name, options) => as(app.people.add(name, options).token);
  return { app, as, asha: join('asha', { admin: true, repos: ['*'] }), ravi: join('ravi', { repos: [A, B] }), priya: join('priya', { repos: [A] }) };
}

test('the team: everyone sees who is on it; access and leaving are for Admins and the person', async t => {
  const { app, asha, ravi, priya } = await start(t);
  app.sessions.push('ravi', 'sess-0001', shareFile('sess-0001'), { repo: A });
  app.sessions.share({ name: 'ravi' }, 'sess-0001', ['priya']);
  assert.equal((await asha('PATCH', '/people/ravi', { leaving: true })).body.leaving, true);
  const seen = async who => (await who('GET', '/team')).body.team.find(p => p.name === 'ravi');
  const priyaSees = await seen(priya);
  assert.deepEqual([priyaSees.sessions, priyaSees.sharedWithYou, 'repos' in priyaSees, 'leaving' in priyaSees], [1, 1, false, false]);
  assert.equal('repos' in (await priya('GET', '/team')).body, false);
  assert.equal((await seen(ravi)).leaving, true);
  assert.deepEqual((await seen(asha)).repos, [A, B]);
  assert.deepEqual((await asha('GET', '/team')).body.repos, [A, B]);
  assert.equal((await ravi('GET', '/me')).body.leaving, true, 'they are told');
  assert.equal((await asha('PATCH', '/people/ravi', { leaving: false })).body.leaving, undefined);
});

test('only Admins change people; adding never replaces someone', async t => {
  const { asha, priya } = await start(t);
  for (const [method, path, body] of [['POST', '/people', { name: 'eve' }], ['PATCH', '/people/priya', { admin: true }], ['POST', '/people/asha/token'], ['GET', '/people/ravi/departure'], ['DELETE', '/people/ravi']] as [string, string, unknown?][]) {
    assert.equal((await priya(method, path, body)).status, 403, `${method} ${path}`);
  }
  assert.equal((await asha('POST', '/people', { name: 'priya', admin: true })).status, 409);
  assert.equal((await priya('GET', '/me')).body.admin, false);
  assert.equal((await asha('POST', '/people', { name: 'No Good' })).status, 400);
  assert.equal((await asha('PATCH', '/people/nobody', { admin: true })).status, 400);
});

test('there is always an Admin, and nobody removes themselves', async t => {
  const { asha, ravi } = await start(t);
  assert.equal((await asha('DELETE', '/people/asha')).status, 409);
  const last = await asha('PATCH', '/people/asha', { admin: false });
  assert.equal(last.status, 400);
  assert.match(last.body.error, /only Admin/);
  await asha('PATCH', '/people/ravi', { admin: true });
  assert.equal((await ravi('PATCH', '/people/asha', { admin: false })).status, 200);
  assert.equal((await asha('GET', '/people')).status, 403, 'at once');
});

test('losing a repository ends reading sessions shared from it', async t => {
  const { app, asha, priya } = await start(t);
  app.sessions.push('ravi', 'sess-0001', shareFile('sess-0001'), { repo: A });
  app.sessions.push('ravi', 'sess-0002', shareFile('sess-0002'));
  for (const id of ['sess-0001', 'sess-0002']) app.sessions.share({ name: 'ravi' }, id, ['priya']);
  assert.equal((await priya('GET', '/sessions?scope=shared')).body.sessions.length, 2);
  await asha('PATCH', '/people/priya', { repos: [B] });
  assert.deepEqual((await priya('GET', '/sessions?scope=shared')).body.sessions.map(s => s.id), ['sess-0002']);
  assert.equal((await priya('GET', '/sessions/ravi/sess-0001')).status, 404);
  assert.equal((await priya('GET', '/sessions/ravi/sess-0001/turns')).status, 404);
  await asha('PATCH', '/people/priya', { repos: ['*'] });
  assert.equal((await priya('GET', '/sessions/ravi/sess-0001')).status, 200);
});

test('a new token replaces the old ones', async t => {
  const { app, as, asha, priya } = await start(t);
  const browser = app.people.signIn('priya', 1000);
  const { token } = (await asha('POST', '/people/priya/token')).body;
  assert.equal((await priya('GET', '/me')).status, 401);
  assert.equal(app.people.whoWeb(browser), undefined);
  assert.equal((await as(token)('GET', '/me')).body.name, 'priya');
  assert.ok(!JSON.stringify(app.events.day(new Date().toISOString().slice(0, 10))).includes(token), 'never in the log');
});

test('before a removal: how many, from where, and who could own them; not what they say', async t => {
  const { app, asha } = await start(t);
  app.sessions.push('ravi', 'sess-0001', shareFile('sess-0001', ['A secret plan']), { repo: B });
  app.sessions.push('ravi', 'sess-0002', shareFile('sess-0002'));
  const { body } = await asha('GET', '/people/ravi/departure');
  assert.deepEqual(body.groups.sort((a, b) => String(a.repo).localeCompare(String(b.repo))), [
    { repo: null, sessions: 1, unshared: 1, canOwn: ['asha', 'priya'] },
    { repo: B, sessions: 1, unshared: 1, canOwn: ['asha'] },
  ]);
  assert.doesNotMatch(JSON.stringify(body), /secret/);
});
