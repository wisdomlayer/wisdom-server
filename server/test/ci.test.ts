import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { fakeGitHub } from '../../test/helpers/fake-github.ts';
import { commitFiles, newRepo, objectsOf, shareFile, tempDir } from '../../test/helpers/git.ts';

const A = 'repo-aaaa-1111', B = 'repo-bbbb-2222';

async function listen(t, app) {
  app.httpServer.keepAliveTimeout = 120_000;  // git runs in this process too: see helpers/git.ts
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const url = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1`;
  return async (token: string, method: string, at: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(url + at, { method, headers: { authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() as any };
  };
}

test('a CI token reads one repository\'s team data and adds links to it, and nothing else', async t => {
  const app = createApp(tempDir('we-ci-')), call = await listen(t, app), repo = newRepo();
  const asha = app.people.add('asha', { admin: true, repos: ['*'] }).token, ravi = app.people.add('ravi', { repos: [A] }).token;
  app.sessions.push('asha', 's-one', shareFile('s-one'), { repo: A });
  assert.equal((await call(ravi, 'POST', '/ci', { repo: A })).status, 403, 'Admins only');
  assert.equal((await call(ravi, 'GET', '/ci')).status, 403);
  assert.equal((await call(asha, 'POST', '/ci', {})).status, 400);
  const { body: made } = await call(asha, 'POST', '/ci', { repo: A, name: 'GitHub Actions' });
  assert.match(made.token, /^wsc_/);
  const ci = made.token;

  const record = commitFiles(repo, { 'record.json': '1' }), link = commitFiles(repo, { 'link.json': '1' });
  const objects = objectsOf(repo, [record, link]).map(o => ({ name: o.name, type: o.type, bytes: o.bytes.toString('base64') }));
  await call(asha, 'POST', `/repos/${A}/objects`, { objects });
  await call(asha, 'POST', `/repos/${A}/send`, { put: [{ kind: 'record', id: 'abc', version: record }] });

  assert.deepEqual((await call(ci, 'GET', `/repos/${A}/index`)).body.items, { 'record:abc': record });
  assert.ok((await call(ci, 'POST', `/repos/${A}/fetch`, { versions: [record] })).body.objects.length > 2);
  assert.equal((await call(ci, 'POST', `/repos/${A}/objects`, { objects })).status, 200);
  assert.equal((await call(ci, 'POST', `/repos/${A}/send`, { put: [{ kind: 'link', id: 'def', version: link }] })).status, 200);
  for (const body of [{ put: [{ kind: 'record', id: 'abc', version: link }] }, { remove: [{ kind: 'record', id: 'abc' }] }, { put: [{ kind: 'link', id: 'x', version: link }, { kind: 'session', id: 'y', version: link }] }]) {
    assert.equal((await call(ci, 'POST', `/repos/${A}/send`, body)).status, 403);
  }
  assert.deepEqual(app.team.index(A), { 'record:abc': record, 'link:def': link });

  assert.equal((await call(ci, 'GET', `/repos/${B}/index`)).status, 403, 'another repository');
  for (const [method, at] of [['GET', '/me'], ['GET', '/sessions'], ['GET', '/sessions/asha/s-one'], ['GET', '/team'], ['GET', '/handoffs'], ['GET', '/ci'], ['POST', '/ci'], ['GET', '/live'], ['GET', '/audit'], ['GET', '/repos'], ['GET', '/connections'], ['GET', '/backups'], ['POST', '/sign-out']]) {
    assert.equal((await call(ci, method, at)).status, 403, `${method} ${at}`);
  }
  assert.equal((await call('', 'POST', '/sign-in', { token: ci })).status, 401, 'not a way into the dashboard');

  const { tokens } = (await call(asha, 'GET', '/ci')).body;
  assert.deepEqual(tokens.map(({ at, ...x }) => x), [{ id: made.id, name: 'GitHub Actions', repo: A, repoName: A, by: 'asha', works: true }], 'neither the token nor its hash');
  const audit = JSON.stringify((await call(asha, 'GET', '/audit')).body.events);
  assert.match(audit, /"by":"ci:GitHub Actions"/);
  assert.ok(!audit.includes(ci));
  assert.equal((await call(asha, 'DELETE', `/ci/${made.id}`)).status, 200);
  assert.equal((await call(ci, 'GET', `/repos/${A}/index`)).status, 401);
});

test('it lasts no longer than its maker\'s own access: narrowed, then removed, then someone of the same name', async t => {
  const app = createApp(tempDir('we-ci-')), call = await listen(t, app);
  const asha = app.people.add('asha', { admin: true, repos: ['*'] }).token, priya = app.people.add('priya', { admin: true, repos: [A] }).token;
  assert.equal((await call(priya, 'POST', '/ci', { repo: B })).status, 403, 'not for a repository she cannot read');
  const { token } = (await call(priya, 'POST', '/ci', { repo: A })).body, index = () => call(token, 'GET', `/repos/${A}/index`).then(r => r.status);
  assert.equal(await index(), 200);
  app.people.update('priya', { repos: [B] }, 'asha');
  assert.equal(await index(), 403);
  assert.equal((await call(asha, 'GET', '/ci')).body.tokens[0].works, false);
  app.people.update('priya', { repos: [A] }, 'asha');
  assert.equal(await index(), 200);
  assert.deepEqual((await call(asha, 'GET', '/people/priya/departure')).body.ciTokens, [A]);
  app.departure.remove('priya', { by: 'asha' });
  assert.equal(await index(), 401);
  app.people.add('priya', { repos: [A] });
  assert.equal(await index(), 401);
  assert.deepEqual(app.ci.list(), []);
});

test('with GitHub, it reads while GitHub lets its maker read the repository', async t => {
  const gh = await fakeGitHub(t);
  gh.user('Asha-Dev', 101);
  const pay = gh.repo('acme/payments', 1, { readers: ['Asha-Dev'], repoId: A });
  const clock = { ms: Date.now() }, app = createApp(tempDir('we-ci-'), { host: gh.host(), publicUrl: 'http://127.0.0.1:1', now: () => clock.ms });
  const call = await listen(t, app);
  app.people.addFromHost('asha', { admin: true, github: { id: 101, login: 'Asha-Dev' } }, 'setup');
  await app.access.connect('acme/payments', 'asha');
  const { token } = app.ci.add({ repo: A }, 'asha'), index = () => call(token, 'GET', `/repos/${A}/index`).then(r => r.status);
  assert.equal(await index(), 200);
  assert.equal(app.ci.list()[0].repoName, 'acme/payments');
  pay.readers = [];
  clock.ms += 11 * 60_000;
  assert.equal(await index(), 403);
});
