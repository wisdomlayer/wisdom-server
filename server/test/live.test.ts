import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { createApp } from '../src/app.ts';
import { fakeGitHub } from '../../test/helpers/fake-github.ts';
import { shareFile, tempDir } from '../../test/helpers/git.ts';

const A = 'repo-aaaa-1111', sha = n => String(n).padStart(40, 'a');

async function start(t, { askEvery = 60_000, askRarely, secret = true }: { askEvery?: number; askRarely?: number; secret?: boolean } = {}) {
  const gh = await fakeGitHub(t);
  for (const [name, id] of [['asha', 101], ['ravi', 102], ['priya', 103]]) gh.user(name, id);
  const repo = gh.repo('acme/payments', 1, { readers: ['asha', 'ravi'], repoId: A, branches: { main: [{ sha: sha(1), message: 'One' }] }, pulls: [{ number: 5, state: 'OPEN', title: 'P', commits: [{ sha: sha(2), message: 'x' }] }] });
  gh.repo('acme/other', 2, { readers: ['priya'], repoId: 'repo-bbbb-2222' });
  if (!secret) gh.webhookSecret = undefined;
  const app = createApp(tempDir('we-live-'), { host: gh.host(), publicUrl: 'http://127.0.0.1', live: { soon: 50, askEvery, askRarely } });
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const base = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1`;
  const join = (name, id) => {
    app.people.addFromHost(name, { admin: name === 'asha', github: { id, login: name } }, 'setup');
    const headers = { authorization: `Bearer ${app.people.addLaptop(name, 'test').token}` };
    const get = async at => { const res = await fetch(base + at, { headers }); return { status: res.status, body: await res.json() as any }; };
    /** What arrives on an open connection, as it comes. */
    const listen = async (project?: string) => {
      const res = await fetch(`${base}/live${project ? `?project=${project}` : ''}`, { headers }), got: string[] = [];
      const ended = (async () => { let text = ''; for await (const part of res.body!) { text += Buffer.from(part).toString(); for (let i; (i = text.indexOf('\n\n')) >= 0; text = text.slice(i + 2)) if (text.startsWith('data: ')) got.push(Object.keys(JSON.parse(text.slice(6, i)))[0]); } })().catch(() => {});
      return { got, ended, status: res.status };
    };
    return { get, listen };
  };
  const people = { asha: join('asha', 101), ravi: join('ravi', 102), priya: join('priya', 103) };
  for (const name of ['acme/payments', 'acme/other']) await app.access.connect(name, 'asha');
  await wait(120);
  return { gh, repo, app, base, ...people };
}
const until = async (what: () => unknown, why?: string) => { for (let i = 0; i < 200; i++) { if (await what()) return; await wait(15); } assert.fail(why); };

test('a push on GitHub shows at once, to those who can read the project and have it open', async t => {
  const { gh, repo, base, asha, ravi, priya } = await start(t);
  const a = await asha.listen(A), elsewhere = await ravi.listen(), p = await priya.listen(A);
  const at = `/repos/${A}/commits`;
  assert.equal((await asha.get(at)).body.commits.length, 1);
  repo.branches.main.unshift({ sha: sha(9), message: 'Nine' });
  assert.equal((await asha.get(at)).body.commits.length, 1, 'held until something says otherwise');
  const call = async ([headers, body]) => (await fetch(`${base}/host/events`, { method: 'POST', headers, body })).status;
  const push = { ref: 'refs/heads/main', repository: { id: 1, full_name: 'acme/payments' } };

  assert.equal(await call(gh.call('push', push, 'someone else')), 401);
  assert.equal((await fetch(`${base}/host/events`, { method: 'POST', body: '{}' })).status, 401);
  await wait(150);
  assert.deepEqual(a.got, [], 'a call GitHub did not sign changes nothing');
  assert.deepEqual(await Promise.all(Array.from({ length: 5 }, () => call(gh.call('push', push)))), [200, 200, 200, 200, 200]);
  await until(() => a.got.length, 'told');
  assert.equal((await asha.get(at)).body.commits[0].subject, 'Nine');
  await wait(150);
  assert.deepEqual(a.got, ['project'], 'once for five calls');
  assert.deepEqual([elsewhere.got, p.got], [[], []], 'not on another page, and not someone who cannot read it');
  assert.equal(await call(gh.call('push', { repository: { id: 999 } })), 200, 'a repository that is not connected');
});

test('GitHub cannot reach the server: it is asked while someone has the project open, and only then', async t => {
  const { gh, repo, asha } = await start(t, { askEvery: 40, secret: false });
  const pulses = () => gh.queries.filter(q => /query Pulse/.test(q)).length;
  await wait(120);
  assert.equal(pulses(), 0, 'nobody is looking');
  const a = await asha.listen(A);
  await until(() => pulses() > 2, 'asked again and again');
  assert.deepEqual(a.got, [], 'nothing moved');
  const moved = async (change, why) => { const before = a.got.length; change(); await until(() => a.got.length > before, why); };
  await moved(() => { repo.pushedAt = '2026-12-02T10:00:00Z'; }, 'a push');
  await moved(() => { repo.checks[sha(2)] = [{ name: 'test', state: 'PENDING' }]; }, 'a check began');
  assert.equal((await asha.get(`/repos/${A}/pulls`)).body.pulls[0].checks, 'running');
  await moved(() => { repo.checks[sha(2)] = [{ name: 'test', state: 'SUCCESS' }]; }, 'it passed');
  assert.equal((await asha.get(`/repos/${A}/pulls`)).body.pulls[0].checks, 'passed');
  await moved(() => { repo.branches.next = repo.branches.main; }, 'a branch');
});

test('while GitHub calls, it is hardly asked; when its calls stop arriving, often again', async t => {
  const { gh, repo, base, asha } = await start(t, { askEvery: 20, askRarely: 400 });
  const pulses = () => gh.queries.filter(q => /query Pulse/.test(q)).length;
  const a = await asha.listen(A);
  await until(() => pulses() > 2, 'asked often before the first call');
  const [headers, body] = gh.call('push', { repository: { id: 1 } });
  assert.equal((await fetch(`${base}/host/events`, { method: 'POST', headers, body })).status, 200);
  await wait(60);
  const before = pulses();
  await wait(200);
  assert.ok(pulses() - before <= 1, 'hardly asked');
  a.got.length = 0;
  repo.pushedAt = '2026-12-03T10:00:00Z';  // and no call comes
  await until(() => a.got.length, 'found all the same');
  const after = pulses(), since = Date.now();
  await until(() => pulses() - after >= 3, 'and asked often from then on');
  assert.ok(Date.now() - since < 2 * 400, 'sooner than three times at the slow pace');
});

test('checks one by one on a pull request; without the permission, everything but the checks', async t => {
  const { gh, repo, asha } = await start(t);
  repo.checks[sha(2)] = [{ name: 'test', state: 'SUCCESS' }, { name: 'lint', state: 'FAILURE' }, { name: 'ci/old', state: 'PENDING', status: true }];
  gh.lacks = ['checks', 'statuses'];
  t.mock.method(console, 'error', () => {});
  const without = (await asha.get(`/repos/${A}/pulls/5`)).body;
  assert.deepEqual([without.title, without.checks], ['P', undefined]);
  assert.equal((await asha.get(`/repos/${A}/pulls`)).body.pulls[0].checks, undefined);
  gh.lacks = ['statuses'];
  assert.deepEqual((await asha.get(`/repos/${A}/pulls/5`)).body.checks.map(c => [c.name, c.state]), [['test', 'passed'], ['lint', 'failed'], ['ci/old', 'running']]);
});

test('sessions, handoffs and the team: told to those they concern, never what it is about', async t => {
  const { app, asha, ravi, priya } = await start(t);
  const [a, r, p] = await Promise.all([asha.listen(), ravi.listen(), priya.listen()]);
  const all = [a, r, p], clear = () => { for (const l of all) l.got.length = 0; }, after = async work => { clear(); work(); await wait(150); return all.map(l => l.got.join()); };
  const person = app.people.get('asha');
  assert.deepEqual(await after(() => app.sessions.push('asha', 'sess-0001', shareFile('sess-0001', ['Private']), { repo: A })), ['yours', '', ''], 'a private session is nobody else\'s news');
  assert.deepEqual(await after(() => app.sessions.share(person!, 'sess-0001', ['ravi'])), ['yours', 'yours', '']);
  assert.deepEqual(await after(() => app.sessions.setAttributes(person!, 'sess-0001', { name: 'Renamed' })), ['yours', 'yours', '']);
  assert.deepEqual(await after(() => app.sessions.turns({ name: 'ravi' }, 'asha', 'sess-0001')), ['', '', ''], 'reading changes nothing');
  let h;
  assert.deepEqual(await after(() => { h = app.handoffs.offer(person!, { to: 'ravi', sessions: ['sess-0001'] }); }), ['yours', 'yours', '']);
  assert.deepEqual(await after(() => app.handoffs.close({ name: 'ravi' }, h.id, 'declined')), ['yours', 'yours', '']);
  assert.deepEqual(await after(() => app.sessions.delete(person!, 'sess-0001')), ['yours', 'yours', '']);
  assert.deepEqual(await after(() => app.people.addFromHost('lena', { github: { id: 104, login: 'lena' } }, 'asha')), ['team', 'team', 'team']);
});

test('only for someone signed in; and closing the server ends the connections', async t => {
  const { app, base, asha } = await start(t);
  assert.equal((await fetch(`${base}/live`)).status, 401);
  const a = await asha.listen(A);
  assert.equal(a.status, 200);
  const closed = new Promise(resolve => app.httpServer.close(resolve));
  await a.ended;
  app.httpServer.closeIdleConnections();
  await closed;
});
