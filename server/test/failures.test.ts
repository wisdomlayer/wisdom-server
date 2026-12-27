import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { backups } from '../src/backup.ts';
import { tempDir } from '../../test/helpers/git.ts';

const A = 'repo-aaaa-1111', DAY = 24 * 60 * 60 * 1000;

async function start(t, now?: () => number) {
  const app = createApp(tempDir('we-failures-'), { now });
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const url = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1`;
  const as = (token?: string) => async (method: string, at: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(url + at, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() as any };
  };
  const ravi = app.people.add('ravi', { repos: [A] }).token;
  return { app, url, as, ravi, asha: as(app.people.add('asha', { admin: true, repos: ['*'] }).token), kept: () => app.shelf.keys('failures').map(k => app.shelf.get(k)!.toString('utf8')).join('') };
}

test('what is refused or fails is noted, with who, on what and which kind; what succeeds is not', async t => {
  const { as, ravi, asha } = await start(t), he = as(ravi);
  assert.equal((await he('GET', '/me')).status, 200);
  assert.equal((await he('GET', '/people')).status, 403);
  assert.equal((await he('GET', '/sessions/ravi/none-0001')).status, 404);
  assert.equal((await he('GET', '/what/is/this')).status, 404);
  assert.equal((await asha('DELETE', '/people/asha')).status, 409);
  assert.equal((await asha('POST', '/people', { name: 'No Good' })).status, 400);
  const { body } = await asha('GET', '/failures');
  assert.deepEqual(body.failures.map(f => [f.by, f.kind, f.status, f.method, f.path]), [
    ['asha', 'not understood', 400, 'POST', '/v1/people'],
    ['asha', 'refused', 409, 'DELETE', '/v1/people/asha'],
    ['ravi', 'not found', 404, 'GET', 'an unknown address'],
    ['ravi', 'not found', 404, 'GET', '/v1/sessions/ravi/none-0001'],
    ['ravi', 'not allowed', 403, 'GET', '/v1/people'],
  ]);
  assert.deepEqual([body.total, body.keptDays], [5, 30]);
  assert.deepEqual((await asha('GET', '/failures?by=ravi')).body.failures.map(f => f.by), ['ravi', 'ravi', 'ravi']);
});

test('a CI job\'s are noted too', async t => {
  const { app, as, asha } = await start(t);
  const { token } = app.ci.add({ repo: A, name: 'deploy' }, 'asha');
  assert.equal((await as(token)('GET', '/me')).status, 403);
  const [one] = (await asha('GET', '/failures')).body.failures;
  assert.deepEqual([one.by, one.path], ['ci:deploy', '/v1/me']);
});

test('no line holds content: no body, search words, message, token, sign-in code or address', async t => {
  const { as, ravi, kept } = await start(t), he = as(ravi);
  await he('GET', '/search?page=0&q=wombat');
  await he('GET', '/search?page=wombat&q=wombat');
  await he('POST', '/groups', { name: 'wombat '.repeat(100) });
  await he('POST', '/laptops/WOMB-ATTT');
  await he('GET', '/wombat?wombat=1');
  await he('GET', `/sessions/ravi/${'x'.repeat(5000)}`);
  const text = kept();
  assert.match(text, /"\/v1\/laptops\/…"/);
  assert.match(text, /"\/v1\/groups"/);
  assert.doesNotMatch(text, /womb|127\.0\.0\.1/i);
  assert.ok(!text.includes(ravi));
  for (const line of text.trim().split('\n')) { assert.ok(line.length < 600); assert.deepEqual(Object.keys(JSON.parse(line)), ['at', 'by', 'method', 'path', 'status', 'kind']); }
});

test('nobody signed in: nothing is noted', async t => {
  const { as, url, kept } = await start(t);
  assert.equal((await as()('GET', '/sessions')).status, 401);
  assert.equal((await as('wse_wrong')('GET', '/sessions')).status, 401);
  assert.equal((await as()('POST', '/sign-in', { token: 'wrong' })).status, 401);
  assert.equal((await as()('GET', '/what')).status, 404);
  assert.equal((await fetch(url.replace('/v1', '/wp-login.php'))).status, 404);
  assert.equal(kept(), '');
});

test('only Admins read them', async t => {
  const { as, ravi, asha } = await start(t);
  assert.equal((await as(ravi)('GET', '/failures')).status, 403);
  assert.equal((await asha('GET', '/failures?since=soon')).status, 400);
});

test('they go after 30 days, and no backup holds them', async t => {
  let at = Date.parse('2026-01-10T12:00:00Z');
  const { app, as, ravi, asha } = await start(t, () => at);
  await as(ravi)('GET', '/people');
  const kept = backups(path.join(tempDir('we-backup-'), 'kept')), made = await kept.make(app.shelf), into = tempDir('we-back-');
  kept.restore(made.name, into);
  assert.deepEqual(createApp(into).shelf.keys('failures'), []);
  assert.ok(createApp(into).people.get('ravi'), 'the rest is there');

  at += 8 * DAY;
  assert.equal((await asha('GET', '/failures')).body.total, 0, 'the last 7 days, if not asked otherwise');
  assert.equal((await asha('GET', '/failures?since=2026-01-01')).body.total, 1);
  at += 22 * DAY;
  app.failures.expire();
  assert.equal(app.shelf.keys('failures').length, 1, 'day 30: still there');
  at += DAY;
  assert.equal((await asha('GET', '/failures?since=2026-01-01')).body.total, 0, 'not shown any more, swept or not');
  app.failures.expire();
  assert.deepEqual(app.shelf.keys('failures'), []);
});

test('an answer does not wait on the log: where it cannot be written, the person still gets theirs', async t => {
  const { app, as, ravi } = await start(t), say = console.error;
  t.after(() => { console.error = say; });
  let said = '';
  console.error = (...x) => { said += x.join(' '); };
  app.shelf.append = () => { throw new Error('disk full'); };
  assert.equal((await as(ravi)('GET', '/people')).status, 403);
  assert.match(said, /not noted: disk full/);
});
