import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { githubFromEnv } from '../src/hosts/github.ts';
import { fakeGitHub } from '../../test/helpers/fake-github.ts';
import { shareFile, tempDir } from '../../test/helpers/git.ts';

const A = 'repo-aaaa-1111', B = 'repo-bbbb-2222', MINUTE = 60_000;
const freePort = () => new Promise<number>(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => resolve(port)); }); });

/** A browser: keeps cookies as one does, and follows GitHub there and back. */
function browser(base) {
  const jar = new Map();
  const go = async (url, { method = 'GET', body, headers = {}, crossSite = false }: { method?: string; body?: unknown; headers?: Record<string, string>; crossSite?: boolean } = {}) => {
    const cookie = [...jar].filter(([name, c]) => new URL(url).pathname.startsWith(c.path) && url.startsWith(base) && !(crossSite && c.strict)).map(([name, c]) => `${name}=${c.value}`).join('; ');
    const res = await fetch(url, { method, redirect: 'manual', body: body ? JSON.stringify(body) : undefined, headers: { cookie, 'x-wisdom-dashboard': '1', ...headers } });
    for (const line of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      if (/Max-Age=0/.test(line)) jar.delete(name); else jar.set(name, { value, path: /Path=([^;]+)/.exec(line)![1], strict: /SameSite=Strict/.test(line) });
    }
    return res;
  };
  return {
    jar, go,
    api: async (method: string, at: string, body?: unknown): Promise<{ status: number; body: any }> => { const res = await go(`${base}/v1${at}`, { method, body }); return { status: res.status, body: await res.json() as any }; },
    /** Presses "Sign in with GitHub"; returns where it ends. */
    async github() {
      const there = await go(`${base}/v1/sign-in/host`);
      const back = await fetch(there.headers.get('location')!, { redirect: 'manual' });
      return (await go(back.headers.get('location'), { crossSite: true })).headers.get('location');
    },
  };
}

async function start(t) {
  const gh = await fakeGitHub(t);
  for (const [login, id] of [['Asha-Dev', 101], ['ravi-k', 102], ['priya', 103], ['stranger', 999]]) gh.user(login, id);
  const pay = gh.repo('acme/payments', 1, { readers: ['Asha-Dev', 'ravi-k', 'priya'], repoId: A });
  const bank = gh.repo('acme/bank', 2, { readers: ['Asha-Dev', 'ravi-k'], repoId: B });
  const clock = { ms: Date.now() }, port = await freePort(), url = `http://127.0.0.1:${port}`;
  const app = createApp(tempDir('we-gh-'), { host: gh.host(), publicUrl: url, now: () => clock.ms });
  await new Promise<void>(resolve => app.httpServer.listen(port, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  app.people.addFromHost('asha', { admin: true, github: { id: 101, login: 'Asha-Dev' } }, 'setup');
  const signedIn = async login => { gh.who = login; const b = browser(url); assert.equal(await b.github(), `${url}/`); return b; };
  return { gh, app, url, clock, pay, bank, signedIn, browser: () => browser(url) };
}
const team = async s => {
  const asha = await s.signedIn('Asha-Dev');
  for (const name of ['acme/payments', 'acme/bank']) assert.equal((await asha.api('POST', '/connections', { name })).status, 200);
  for (const [name, github] of [['ravi', 'ravi-k'], ['priya', 'priya']]) assert.equal((await asha.api('POST', '/people', { name, github })).status, 200);
  return { asha, ravi: await s.signedIn('ravi-k'), priya: await s.signedIn('priya') };
};

test('signing in with GitHub: who they are comes from GitHub, being on the team from an Admin', async t => {
  const s = await start(t);
  const asha = await s.signedIn('Asha-Dev');
  const me = (await asha.api('GET', '/me')).body;
  assert.deepEqual([me.name, me.admin, me.host, me.github], ['asha', true, 'GitHub', { id: 101, login: 'Asha-Dev' }]);
  s.gh.who = 'stranger';
  const other = s.browser();
  assert.equal(await other.github(), `${s.url}/?refused=not-on-team&login=stranger`);
  assert.equal((await other.api('GET', '/me')).status, 401);
  s.gh.who = undefined;
  assert.equal(await other.github(), `${s.url}/?refused=cancelled`);
  const kept = fs.readdirSync(s.app.shelf.root, { recursive: true }).map(f => path.join(s.app.shelf.root, f)).filter(f => fs.statSync(f).isFile());
  assert.ok(kept.length);
  assert.equal(kept.some(f => /gh[us]_/.test(fs.readFileSync(f, 'utf8'))), false, 'no GitHub token is kept');
});

test('people who read a repository through the organization count; without Members GitHub hides them', async t => {
  const gh = await fakeGitHub(t);
  for (const [login, id] of [['owner', 201], ['added', 202]]) gh.user(login, id);
  gh.repo('acme/payments', 1, { readers: ['added'], through: ['owner'], repoId: A });
  const full = gh.host();
  assert.equal(await full.seesMembers(), true);
  assert.deepEqual([...(await full.readers([1])).get(1).readers].sort(), [201, 202]);
  gh.lacks.push('members');
  const narrow = gh.host();
  assert.equal(await narrow.seesMembers(), false, 'admin.ts github says so');
  assert.deepEqual([...(await narrow.readers([1])).get(1).readers], [202]);
});

test('a renamed account is the same person; its old name, taken by another, is not', async t => {
  const s = await start(t);
  await team(s);
  s.gh.user('ravi-new', 102);
  s.gh.user('ravi-k', 555);
  assert.equal((await (await s.signedIn('ravi-new')).api('GET', '/me')).body.github.login, 'ravi-new');
  s.gh.who = 'ravi-k';
  assert.match((await s.browser().github())!, /refused=not-on-team/);
});

test('the way back from GitHub works once, only in the browser that started, and only with its state', async t => {
  const s = await start(t);
  s.gh.who = 'Asha-Dev';
  const b = s.browser(), there = await b.go(`${s.url}/v1/sign-in/host`);
  const back = (await fetch(there.headers.get('location')!, { redirect: 'manual' })).headers.get('location');
  assert.match((await s.browser().go(back)).headers.get('location')!, /refused=again/, 'another browser');
  const wrong = new URL(back!); wrong.searchParams.set('state', 'x');
  const kept = new Map(b.jar);
  assert.match((await b.go(wrong.href)).headers.get('location')!, /refused=again/);
  for (const [k, v] of kept) b.jar.set(k, v);
  assert.equal((await b.go(back)).headers.get('location'), `${s.url}/`);
  for (const [k, v] of kept) b.jar.set(k, v);
  assert.match((await b.go(back)).headers.get('location')!, /refused=again/, 'the code was used');
});

test('GitHub decides who reads a repository; leaving it there ends access within ten minutes', async t => {
  const s = await start(t), { asha, ravi, priya } = await team(s);
  s.app.sessions.push('ravi', 'sess-0001', shareFile('sess-0001'), { repo: A });
  s.app.sessions.push('ravi', 'sess-0002', shareFile('sess-0002'), { repo: B });
  assert.equal((await ravi.api('POST', '/sessions/sess-0001/share', { with: ['priya'] })).status, 200);
  const refused = await ravi.api('POST', '/sessions/sess-0002/share', { with: ['priya'] });
  assert.match(refused.body.error, /priya cannot read repository acme\/bank/);
  assert.deepEqual((await ravi.api('GET', `/teammates?repo=${B}`)).body.teammates, ['asha']);
  assert.equal((await priya.api('GET', `/repos/${B}/index`)).status, 403);
  assert.equal((await priya.api('GET', '/sessions/ravi/sess-0001')).status, 200);

  s.pay.readers = ['Asha-Dev', 'ravi-k'];
  const asked = s.gh.calls.length;
  assert.equal((await priya.api('GET', '/sessions/ravi/sess-0001')).status, 200);
  assert.equal(s.gh.calls.length, asked, 'GitHub is not asked on every request');
  s.clock.ms += 10 * MINUTE;
  const out = await priya.api('GET', '/sessions/ravi/sess-0001');
  assert.deepEqual([out.status, /does not let priya read any/.test(out.body.error)], [403, true]);
  assert.equal((await priya.api('GET', '/connections')).body.connected.length, 0);
  assert.equal((await asha.api('GET', '/connections')).body.connected.length, 2);
});

test('someone who can read no connected repository any more cannot open even their own sessions', async t => {
  const s = await start(t), asha = await s.signedIn('Asha-Dev');
  s.app.sessions.push('asha', 'sess-0009', shareFile('sess-0009'), {});
  assert.equal((await asha.api('GET', '/sessions/asha/sess-0009')).status, 200, 'nothing is connected yet: nobody is shut out');
  const { priya, ravi } = await team(s);
  s.app.sessions.push('priya', 'sess-0001', shareFile('sess-0001'), { repo: A });
  await asha.api('PATCH', '/people/ravi', { repos: [] });
  assert.equal((await ravi.api('GET', '/sessions')).status, 200, 'narrowed by an Admin is not shut out');
  assert.equal((await priya.api('GET', '/sessions')).body.sessions.length, 1);
  s.pay.readers = ['Asha-Dev'];
  s.clock.ms += 10 * MINUTE;
  for (const at of ['/sessions', '/sessions/priya/sess-0001', '/sessions/priya/sess-0001/file', '/groups', '/handoffs']) assert.equal((await priya.api('GET', at)).status, 403, at);
  const me = await priya.api('GET', '/me');
  assert.deepEqual([me.status, /Ask for access/.test(me.body.shutOut)], [200, true], 'they are told why');
  t.mock.method(console, 'error', () => {});
  s.gh.down = true;
  s.clock.ms += 40 * MINUTE;
  assert.equal((await priya.api('GET', '/sessions')).status, 403, 'GitHub going silent does not let them back in');
  s.gh.down = false;
  s.pay.readers.push('priya');
  s.clock.ms += MINUTE;
  assert.equal((await priya.api('GET', '/sessions')).body.sessions.length, 1, 'nothing was lost');
  assert.deepEqual((await asha.api('DELETE', '/people/priya?to=asha')).body.owners.asha.sessions, 1);
});

test('an Admin narrows what someone reads, and can never widen it', async t => {
  const s = await start(t), { asha, ravi, priya } = await team(s);
  const reads = async (who, repo) => (await who.api('GET', `/repos/${repo}/index`)).status;
  assert.deepEqual([await reads(ravi, A), await reads(ravi, B), await reads(priya, B)], [200, 200, 403]);
  await asha.api('PATCH', '/people/ravi', { repos: [A] });
  await asha.api('PATCH', '/people/priya', { repos: [A, B] });
  assert.deepEqual([await reads(ravi, A), await reads(ravi, B), await reads(priya, B)], [200, 403, 403]);
});

test('connecting: an Admin only, and the id comes from the repository itself', async t => {
  const s = await start(t), { asha, ravi } = await team(s);
  assert.equal((await ravi.api('POST', '/connections', { name: 'acme/bank' })).status, 403);
  assert.equal((await ravi.api('GET', '/connections/available')).status, 403);
  s.gh.repo('acme/copy', 3, { open: true, repoId: B });
  s.gh.repo('acme/plain', 4);
  assert.deepEqual((await asha.api('GET', '/connections/available')).body.available, ['acme/copy', 'acme/plain']);
  const copy = await asha.api('POST', '/connections', { name: 'acme/copy' });
  assert.equal(copy.status, 409, 'an open copy does not open the private one');
  assert.match(copy.body.error, /acme\/bank is already connected/);
  assert.match((await asha.api('POST', '/connections', { name: 'acme/plain' })).body.error, /no wisdom-team\.yaml/);
  assert.equal((await asha.api('POST', '/connections', { name: 'other/thing' })).status, 400);
  s.bank.full_name = 'acme/banking';  // a rename keeps the number, so access stays
  s.clock.ms += 10 * MINUTE;
  assert.equal((await ravi.api('GET', `/repos/${B}/index`)).status, 200);
  assert.equal((await asha.api('DELETE', `/connections/${B}`)).status, 200);
  const gone = await asha.api('GET', `/repos/${B}/index`);
  assert.deepEqual([gone.status, /not connected/.test(gone.body.error)], [403, true]);
});

test('GitHub down: its last answer holds for half an hour, then nothing is readable, and it says why', async t => {
  const s = await start(t), { ravi } = await team(s);
  t.mock.method(console, 'error', () => {});
  s.app.sessions.push('ravi', 'sess-0001', shareFile('sess-0001'), { repo: A });
  s.gh.down = true;
  s.clock.ms += 20 * MINUTE;
  assert.equal((await ravi.api('GET', `/repos/${A}/index`)).status, 200);
  s.clock.ms += 11 * MINUTE;
  const closed = await ravi.api('GET', `/repos/${A}/index`);
  assert.deepEqual([closed.status, /GitHub cannot be reached/.test(closed.body.error)], [503, true]);
  assert.equal((await ravi.api('GET', '/sessions/ravi/sess-0001')).status, 200, 'their own stay');
  const before = s.gh.calls.length;
  await ravi.api('GET', '/me');
  assert.equal(s.gh.calls.length, before, 'not asked again at once');
  s.gh.down = false;
  s.clock.ms += MINUTE;
  assert.equal((await ravi.api('GET', `/repos/${A}/index`)).status, 200);
});

test('no Admin can sign in as someone who uses GitHub, or change whose account it is', async t => {
  const s = await start(t), { asha, ravi } = await team(s);
  assert.equal((await asha.api('POST', '/people/ravi/token')).status, 409);
  assert.deepEqual((await asha.api('PATCH', '/people/ravi', { github: { id: 101 } })).body.github.id, 102);
  assert.match((await asha.api('POST', '/people', { name: 'ravi2', github: 'ravi-k' })).body.error, /already ravi/);
  assert.match((await asha.api('POST', '/people', { name: 'eve' })).body.error, /GitHub username/);
  assert.match((await asha.api('POST', '/people', { name: 'eve', github: 'nobody-here' })).body.error, /no account/);
  assert.equal((await ravi.api('POST', '/people/asha/sign-out')).status, 403);
  assert.equal((await asha.api('POST', '/people/ravi/sign-out')).status, 200);
  assert.equal((await ravi.api('GET', '/me')).status, 401);
});

test('someone who had a token connects their GitHub account once, themselves', async t => {
  const s = await start(t);
  await team(s);
  const { token } = s.app.people.add('meera', { repos: ['*'] });
  const b = s.browser();
  await b.go(`${s.url}/v1/sign-in`, { method: 'POST', body: { token } });
  assert.match((await b.api('GET', `/repos/${A}/index`)).body.error, /connect your GitHub account/);
  s.gh.who = 'priya';
  assert.match((await b.github())!, /refused=taken&login=priya/);
  s.gh.user('meera-g', 104); s.pay.readers.push('meera-g');
  s.gh.who = 'meera-g';
  assert.equal(await b.github(), `${s.url}/`);
  s.clock.ms += 10 * MINUTE;
  assert.equal((await b.api('GET', `/repos/${A}/index`)).status, 200);
  assert.equal((await (await s.signedIn('meera-g')).api('GET', '/me')).body.name, 'meera');
});

test('a command line signs in with a code the person types in the dashboard, once', async t => {
  const s = await start(t), { asha, ravi } = await team(s);
  const open = async (at, body) => { const res = await fetch(`${s.url}/v1/sign-in/laptop${at}`, { method: 'POST', body: JSON.stringify(body) }); return { status: res.status, body: await res.json() as any }; };
  const ask = (await open('', { laptop: 'ravis-laptop' })).body;
  assert.match(ask.code, /^[A-Z]{4}-[A-Z]{4}$/);
  assert.deepEqual((await open('/collect', { secret: ask.secret })).body, { waiting: true });
  assert.equal((await ravi.api('GET', `/laptops/${ask.code.toLowerCase()}`)).body.laptop, 'ravis-laptop');
  assert.equal((await ravi.api('POST', `/laptops/${ask.code}`)).status, 200);
  assert.equal((await asha.api('POST', `/laptops/${ask.code}`)).status, 404, 'already answered');
  const { name, token } = (await open('/collect', { secret: ask.secret })).body;
  assert.equal(name, 'ravi');
  assert.equal((await open('/collect', { secret: ask.secret })).status, 400, 'once');
  const cli = async (method, at) => (await fetch(`${s.url}/v1${at}`, { method, headers: { authorization: `Bearer ${token}` } }));
  assert.equal((await cli('GET', '/me')).status, 200);
  const next = (await open('', {})).body;
  assert.equal((await cli('POST', `/laptops/${next.code}`)).status, 403, 'an agent does not approve sign-ins');
  s.clock.ms += 11 * MINUTE;
  assert.equal((await ravi.api('POST', `/laptops/${next.code}`)).status, 404);
  assert.deepEqual(await (await cli('POST', '/sign-out')).json(), { ended: true });
  assert.equal((await cli('GET', '/me')).status, 401);
});

test('more readers than one page; a half-finished setup is refused at the start', async t => {
  const s = await start(t), logins = Array.from({ length: 205 }, (_, i) => `dev${i}`);
  logins.forEach((l, i) => s.gh.user(l, 2000 + i));
  s.pay.readers = logins;
  assert.equal((await s.gh.host().readers([1])).get(1).readers.size, 205);
  assert.equal(githubFromEnv({}, () => ''), undefined);
  assert.throws(() => githubFromEnv({ WISDOM_GITHUB_OWNER: 'acme' }, () => ''), /Also needed: WISDOM_GITHUB_CLIENT_ID.*WISDOM_PUBLIC_URL/);
  await assert.rejects(s.gh.host({ owner: 'nobody' }).repositories(), /not installed on nobody/);
});
