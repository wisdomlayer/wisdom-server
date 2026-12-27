import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createApp } from '../src/app.ts';
import { people as peopleOf } from '../src/people.ts';
import { folderShelf } from '../src/shelf/folder.ts';
import { readTurns } from '../src/turns.ts';
import { shareFile, tempDir } from '../../test/helpers/git.ts';

const REPO_A = 'repo-aaaa-1111', REPO_B = 'repo-bbbb-2222';

async function start(t) {
  const app = createApp(tempDir('we-web-'));
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const url = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, { body, ...headers }: { body?: unknown; [header: string]: any } = {}): Promise<{ status: number; headers: Headers; body: any }> => {
    const res = await fetch(url + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, headers: res.headers, body: (res.headers.get('content-type') ?? '').includes('json') ? await res.json() as any : await res.text() };
  };
  const signIn = async token => {
    const res = await call('POST', '/v1/sign-in', { body: { token } });
    return { ...res, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  return { app, call, signIn };
}

/** A session with one turn that ran a tool, failed another and changed a file, in share format 1. */
function workedSession(id) {
  const record = r => ({ kind: 'record', captureId: id, record: r });
  const file = (ref, content) => ({ kind: 'file', captureId: id, path: `payloads/${ref}`, encoding: 'utf8', content });
  return zlib.gzipSync([
    { kind: 'wisdom-share', format: 1, sessions: [{ captureId: id, harness: 'codex' }] },
    record({ type: 'input', id: 'i1', dataRef: 'a', summary: '<ide_opened_file>The user opened x', observedAt: '2026-12-01T09:00:00.000Z' }),
    record({ type: 'tool_started', toolCallId: 'c1', toolName: 'Bash', dataRef: 'b', requestId: 'i1' }),
    record({ type: 'tool_finished', toolCallId: 'c1', isError: false, dataRef: 'c', requestId: 'i1' }),
    record({ type: 'file_change', operation: 'modify', path: 'src/pay.js', patchRef: 'd', requestId: 'i1' }),
    record({ type: 'tool_started', toolCallId: 'c2', toolName: 'Read', requestId: 'i1' }),
    record({ type: 'tool_finished', toolCallId: 'c2', isError: true, requestId: 'i1' }),
    record({ type: 'agent_settled', dataRef: 'e', summary: 'Added…', requestId: 'i1' }),
    record({ type: 'input', id: 'i2', summary: 'And now?' }),
    file('a', JSON.stringify({ text: '<ide_opened_file>The user opened x</ide_opened_file>\nAdd the key' })),
    file('b', JSON.stringify({ input: { command: 'npm test' } })),
    file('c', JSON.stringify({ response: { stdout: 'ok 3', stderr: '' } })),
    file('d', '--- a\n+++ b\n+key'),
    file('e', JSON.stringify({ lastAssistantMessage: 'Added the key to every call.' })),
  ].map(l => JSON.stringify(l)).join('\n'));
}

test('the dashboard is served by the server, and loads nothing from elsewhere', async t => {
  const { call } = await start(t);
  for (const path of ['/', '/app.js', '/app.css']) {
    const res = await call('GET', path);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy')!, /default-src 'none'/);
    // The one address in it is a link to the source, which loads nothing.
    assert.doesNotMatch(res.body.replace('<a class="link" href="https://github.com/wisdomlayer/wisdom-server" target="_blank" rel="noreferrer">Source</a>', ''), /https?:\/\//, path);
  }
  const font = await call('GET', '/fonts/plex-sans-400.woff2');
  assert.deepEqual([font.status, font.headers.get('content-type')], [200, 'font/woff2']);
  for (const path of ['/fonts/LICENSE', '/../src/app.js', '/src/app.js', '/../src/app.ts', '/src/app.ts', '/constructor', '/index.html']) assert.equal((await call('GET', path)).status, 404, path);
});

test('signing in trades the token for a cookie; signing out ends that browser only', async t => {
  const { app, call, signIn } = await start(t);
  const { token } = app.people.add('asha', { repos: [REPO_A] });
  assert.equal((await signIn('wse_wrong')).status, 401);
  assert.equal((await call('POST', '/v1/sign-in', { body: { token: 'x'.repeat(5000) } })).status, 413);
  const one = await signIn(token), two = await signIn(token);
  assert.equal(one.body.name, 'asha');
  assert.match(one.headers.get('set-cookie')!, /; HttpOnly; SameSite=Strict; Max-Age=604800$/);
  assert.ok(!one.cookie!.includes(token), 'the token itself is not kept in the browser');
  assert.equal((await call('GET', '/v1/me', { cookie: one.cookie })).body.name, 'asha');
  assert.equal((await call('GET', '/v1/me', { authorization: `Bearer ${one.cookie!.split('=')[1]}` })).status, 401, 'a cookie is not a token');
  assert.ok(!JSON.stringify(app.shelf.read('people.json').bytes!.toString()).includes(one.cookie!.split('=')[1]), 'only its hash is kept');

  // Another site can make a browser send the cookie, but not our header.
  assert.equal((await call('POST', '/v1/groups', { cookie: one.cookie, body: { name: 'WIP' } })).status, 403);
  assert.equal((await call('POST', '/v1/groups', { cookie: one.cookie, 'x-wisdom-dashboard': '1', body: { name: 'WIP' } })).status, 200);

  const out = await call('POST', '/v1/sign-out', { cookie: one.cookie, 'x-wisdom-dashboard': '1' });
  assert.match(out.headers.get('set-cookie')!, /^wisdom=;.*Max-Age=0/);
  assert.equal((await call('GET', '/v1/me', { cookie: one.cookie })).status, 401);
  assert.equal((await call('GET', '/v1/me', { cookie: two.cookie })).status, 200);
  app.departure.remove('asha', { by: 'setup' });
  assert.equal((await call('GET', '/v1/me', { cookie: two.cookie })).status, 401, 'removed: signed out everywhere');
});

test('a browser is signed in for a week at most', () => {
  let at = 1_000_000;
  const people = peopleOf(folderShelf(tempDir('we-web-')), { now: () => at });
  people.add('asha');
  const secret = people.signIn('asha', 100);
  assert.equal(people.whoWeb(secret)!.name, 'asha');
  at += 101;
  assert.equal(people.whoWeb(secret), undefined);
});

test('turns: what was asked, done and answered, for those who may read the session', async t => {
  const { app, call } = await start(t);
  const asha = { authorization: `Bearer ${app.people.add('asha', { repos: [REPO_A] }).token}` }, ravi = { authorization: `Bearer ${app.people.add('ravi', { repos: [REPO_A] }).token}` };
  const pushed = app.sessions.push('asha', 'sess-0001', workedSession('sess-0001'), { repo: REPO_A });
  assert.equal(pushed.name, 'Add the key', 'what was asked, without the editor\'s note');
  const { body } = await call('GET', '/v1/sessions/asha/sess-0001/turns', asha);
  assert.deepEqual(body.turns, [
    { n: 1, at: '2026-12-01T09:00:00.000Z', request: 'Add the key', reply: 'Added the key to every call.', tools: 2, failed: 1, changes: 1 },
    { n: 2, request: 'And now?', tools: 0, failed: 0, changes: 0 },
  ]);
  const one = (await call('GET', '/v1/sessions/asha/sess-0001/turns/1', asha)).body;
  assert.deepEqual(one.tools, [{ name: 'Bash', position: 't1/c1', input: '{\n  "command": "npm test"\n}', output: 'ok 3', failed: false }, { name: 'Read', position: 't1/c2', failed: true }]);
  assert.deepEqual(one.changes, [{ operation: 'modify', path: 'src/pay.js', position: 't1', patch: '--- a\n+++ b\n+key' }]);
  assert.equal((await call('GET', '/v1/sessions/asha/sess-0001/turns/3', asha)).status, 404);
  for (const path of ['turns', 'turns/1']) assert.equal((await call('GET', `/v1/sessions/asha/sess-0001/${path}`, ravi)).status, 404, 'not shared');
  app.sessions.share({ name: 'asha' }, 'sess-0001', ['ravi']);
  assert.equal((await call('GET', '/v1/sessions/asha/sess-0001/turns', ravi)).body.turns.length, 2);
  assert.equal(readTurns(shareFile('sess-0002', ['One', 'Two'])).length, 2, 'records with no payloads still read');
});

test('teammates: only names, only those who can read the repository', async t => {
  const { app, call } = await start(t);
  const asha = { authorization: `Bearer ${app.people.add('asha', { repos: [REPO_A] }).token}` };
  app.people.add('ravi', { repos: [REPO_A] });
  app.people.add('meera', { admin: true, repos: [REPO_B] });
  assert.deepEqual((await call('GET', `/v1/teammates?repo=${REPO_A}`, asha)).body, { teammates: ['ravi'] });
  assert.deepEqual((await call('GET', '/v1/teammates', asha)).body, { teammates: ['meera', 'ravi'] });
  assert.equal((await call('GET', '/v1/teammates')).status, 401);
});
