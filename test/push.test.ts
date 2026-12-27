// push, push --changed and status, as an agent runs them, against a real server. `wisdom` is a
// stand-in on PATH that lists and shares the sessions in a file, printing as Wisdom's own does.
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createApp } from '../server/src/app.ts';
import { CLI } from './helpers/cli.ts';
import { newRepo, tempDir } from './helpers/git.ts';
import { localSessions } from '../src/push.ts';
import { forCmd } from '../src/wisdom.ts';

const REPO = 'repo-aaaa-1111';
const STAND_IN = `
import fs from 'node:fs'; import zlib from 'node:zlib';
const [command, id, ...rest] = process.argv.slice(2), all = JSON.parse(fs.readFileSync(process.env.SESSIONS, 'utf8'));
if (command === 'glance') { console.log('sessions · 1, newest first · version 9\\n'); for (const [name, s] of Object.entries(all)) console.log(name + '  codex  closed  2026-12-22 10:00Z  ' + s.records.length + ' turns  C:/work'); console.log('\\ncomplete · 3 lines'); process.exit(0); }
if (command === 'import') { const [head, ...lines] = zlib.gunzipSync(fs.readFileSync(id)).toString('utf8').trim().split('\\n').map(l => JSON.parse(l)); fs.writeFileSync(process.env.SESSIONS + '.in', JSON.stringify(lines.filter(l => l.kind === 'record').map(l => l.record.id))); console.log('Imported 1 session, read-only:\\n  ab12cd34  codex  ' + head.sessions[0].captureId); process.exit(0); }
if (command === 'clone') { console.log('cloned ' + id); process.exit(0); }
const s = all[id]; if (!s) { console.error('No session matches ' + id); process.exit(1); }
if (s.secret && !rest.includes('--redact') && !rest.includes('--keep-secrets')) { console.error('Possible secrets were found, so nothing was written.'); process.exit(1); }
if (s.secret && rest.includes('--redact')) console.log('Redacted 1 value in this file. Your recording is unchanged.');
const lines = [{ kind: 'wisdom-share', format: 1, createdAt: String(Math.random()), sessions: [{ captureId: id, harness: 'codex' }], ...(s.secret && !rest.includes('--redact') ? { keptFindings: 1 } : {}) }, ...s.records.map((r, i) => ({ kind: 'record', captureId: id, record: { type: 'input', id: r, seq: i + 1, summary: 'Work on ' + id + (s.secret && rest.includes('--keep-secrets') ? ' SECRET' : '') } })), { kind: 'end' }];
fs.writeFileSync(rest[rest.indexOf('--out') + 1], zlib.gzipSync(lines.map(l => JSON.stringify(l)).join('\\n') + '\\n'));
`;

async function start(t) {
  const app = createApp(tempDir('we-push-'));
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const bin = tempDir('we-bin-'), cwd = newRepo(), sessions = path.join(bin, 'sessions.json');
  fs.writeFileSync(path.join(bin, 'wisdom.mjs'), STAND_IN);
  fs.writeFileSync(path.join(bin, 'wisdom.cmd'), `@"${process.execPath}" "%~dp0wisdom.mjs" %*\r\n`);
  fs.writeFileSync(path.join(bin, 'wisdom'), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/wisdom.mjs" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(cwd, 'wisdom-team.yaml'), `version: 1\nrepoId: ${REPO}\n`);
  const { token } = app.people.add('asha', { repos: [REPO] });
  const PATH = `${bin}${path.delimiter}${process.env.PATH}`, inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  const run = (...args: string[]) => new Promise<{ code: number | null; out: string }>(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, windowsHide: true, env: { ...inherited, PATH, SESSIONS: sessions, WISDOM_ENTERPRISE_HOME: tempDir('we-home-'), WISDOM_SERVER_TOKEN: token, WISDOM_SERVER_URL: `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}` } });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', d => { out += d; });
    child.on('close', code => resolve({ code, out: out.trim() }));
    child.stdin.end();
  });
  const here = (all: Record<string, { records: string[]; secret?: boolean }>) => fs.writeFileSync(sessions, JSON.stringify(all));
  const versions = (id: string) => app.sessions.list({ name: 'asha' }).find(s => s.id === id)?.versions;
  const brought = (): string[] => JSON.parse(fs.readFileSync(sessions + '.in', 'utf8'));
  return { app, run, here, versions, cwd, brought };
}

test('push: new, unchanged, more, older; several at once', async t => {
  const { run, here, versions } = await start(t);
  here({ 'sess-0001': { records: ['a', 'b'] }, 'sess-0002': { records: ['m'] } });
  assert.equal((await run('push', 'sess-0001', 'sess-0002')).out, 'Pushed sess-0001 as version 1, private to you.\nPushed sess-0002 as version 1, private to you.');
  assert.equal((await run('push', 'sess-0001')).out, 'sess-0001 is already up to date (version 1).');
  here({ 'sess-0001': { records: ['a'] }, 'sess-0002': { records: ['m', 'n'] } });
  const old = await run('push', 'sess-0001', 'sess-0002');
  assert.equal(old.code, 1);
  assert.match(old.out, /Pushed sess-0002 as version 2[\s\S]*Not pushed:\n {2}sess-0001: the server has more of this session/);
  assert.equal((await run('push', 'sess-0001', '--replace')).out, 'Pushed sess-0001 as version 2, private to you.');
  assert.deepEqual([versions('sess-0001'), versions('sess-0002')], [2, 2]);
  assert.match((await run('push', 'sess-0001', 'sess-0002', '--name', 'x')).out, /--name names one session/);
});

test('status and push --changed: only what was pushed before and has more here; the rest is named', async t => {
  const { app, run, here, versions } = await start(t);
  const all = { same: ['a'], more: ['b'], older: ['c', 'd'], apart: ['e', 'f'], hush: ['g'], gone: ['h'] };
  here(Object.fromEntries(Object.entries(all).map(([k, records]) => [`${k}-0001`, { records }])));
  assert.equal((await run('push', ...Object.keys(all).map(k => `${k}-0001`))).code, 0);
  app.sessions.delete({ name: 'asha' }, 'gone-0001');
  here({ 'same-0001': { records: ['a'] }, 'more-0001': { records: ['b', 'b2'] }, 'older-0001': { records: ['c'] }, 'apart-0001': { records: ['e', 'x'] }, 'hush-0001': { records: ['g', 'g2'], secret: true }, 'gone-0001': { records: ['h', 'h2'] }, 'never-0001': { records: ['z'] } });

  const said = JSON.parse((await run('status', '--json')).out);
  assert.deepEqual(Object.fromEntries(said.map(s => [s.id.slice(0, -5), s.state])), { same: 'same', more: 'ahead', older: 'behind', apart: 'apart', hush: 'ahead', gone: 'local', never: 'local' });
  assert.match((await run('status')).out, /^More here: 2\n[\s\S]*Continued in two places: 1\n[\s\S]*Send what is new: wisdom server push --changed$/);

  const changed = await run('push', '--changed');
  assert.equal(changed.code, 1);
  assert.match(changed.out, /Pushed more-0001 as version 2/);
  assert.match(changed.out, /hush-0001: redacted 1 value in what is sent\.\nPushed hush-0001 as version 2/);
  assert.match(changed.out, /older-0001: more on the server/);
  assert.match(changed.out, /apart-0001: continued in two places/);
  assert.deepEqual(['same', 'more', 'older', 'apart', 'hush', 'gone', 'never'].map(k => versions(`${k}-0001`)), [1, 2, 1, 1, 2, undefined, undefined], 'nothing deleted or never pushed was sent');
  assert.match((await run('push', '--changed', 'more-0001')).out, /takes no session/);
});

test('what may be a secret is replaced in what is sent, unless the person says to keep it', async t => {
  const { app, run, here } = await start(t), sent = () => app.sessions.list({ name: 'asha' })[0].recorded.firstRequest;
  here({ 'hush-0001': { records: ['a'], secret: true } });
  const pushed = await run('push', 'hush-0001');
  assert.equal(pushed.code, 0);
  assert.match(pushed.out, /Redacted 1 value[\s\S]*Pushed hush-0001 as version 1/);
  assert.equal(sent(), 'Work on hush-0001');
  assert.match((await run('push', 'hush-0001', '--keep-secrets')).out, /^Pushed hush-0001 as version 2/);
  assert.equal(sent(), 'Work on hush-0001 SECRET');
  assert.match((await run('push', 'hush-0001')).out, /as version 3/, 'redacted again, though nothing else is new');
  assert.equal(sent(), 'Work on hush-0001');
});

test('copy: for good, so only with a yes; clone brings one here and carries it on', async t => {
  const { app, run, here, brought } = await start(t), ravi = { name: 'ravi' };
  app.people.add('ravi', { repos: [REPO] }); app.people.add('meera', { repos: [] });
  here({ 'sess-0001': { records: ['a', 'b', 'c'] }, 'sess-0002': { records: ['m'] } });
  await run('push', 'sess-0001', 'sess-0002');
  const asked = await run('copy', 'sess-0001', '--to', 'ravi', '--turn', 't2');
  assert.match(asked.out, /up to t2, theirs for good: it cannot be taken back/);
  assert.deepEqual([asked.code, app.sessions.list(ravi)], [1, []], 'nothing goes without the yes');
  assert.match((await run('copy', 'sess-0001', 'sess-0002', '--to', 'ravi', '--turn', '1', '--yes')).out, /--turn is of one session/);
  assert.match((await run('copy', 'sess-0001', '--to', 'ravi', '--turn', 'two', '--yes')).out, /has 3 turns/);
  assert.match((await run('copy', '--to', 'ravi', '--yes')).out, /Use: wisdom server copy/);
  assert.equal((await run('copy', 'sess-0001', '--to', 'ravi,meera', '--turn', 't2', '--yes')).out, 'sess-0001  Work on sess-0001: sent to ravi, up to t2; meera cannot read its repository.');
  assert.match((await run('copy', 'sess-0001', 'sess-0002', '--to', 'ravi', '--yes')).out, /^sess-0001 .*up to t3\.\nsess-0002 .*up to t1\.$/);
  assert.equal(app.sessions.list(ravi).length, 3);

  app.sessions.copyAll(ravi, [app.sessions.list(ravi).find(s => s.copied!.turn === 2)!.id], ['asha']);
  const mine = app.sessions.list({ name: 'asha' }).find(s => s.copied)!;
  assert.match((await run('clone', mine.id)).out, /cloned ab12cd34$/);
  assert.deepEqual(brought(), ['a', 'b']);
  assert.match((await run('clone', 'asha/sess-0002')).out, /cloned ab12cd34$/);
  assert.deepEqual(brought(), ['m']);
});

test('what is typed reaches wisdom on Windows as one argument, or not at all', () => {
  assert.deepEqual(['sess-0001', 'C:\\My Work\\a.wisdom-share', 'x & del y'].map(forCmd), ['sess-0001', '"C:\\My Work\\a.wisdom-share"', '"x & del y"']);
  for (const bad of ['a" & del y', '%PATH%', 'a\nb']) assert.throws(() => forCmd(bad), /cannot be passed/);
});

test('the list of local sessions is read over all its pages, and stops before the shares', () => {
  const line = (id: string, n: string) => `${id}  claude-code  recording  2026-12-22 16:58Z  ${n}  c:\\my work\\x`;
  const pages: Record<number, string> = {
    1: `sessions · 3, newest first · version 9\n\n${line('91e3f03d-608b', '5 turns')}\n\nlimited · lines 1–3 of 9 · continue: {"glance":true,"at":9,"from":4}`,
    4: `${line('b1d99185-1c39', '1 turn')}\n${line('ec85811b-07ce', '1,204 turns')}\n\nshared with you · 1 share, read-only, each named by its share ID\n\nab023b33  claude-code  2026-12-17 16:34Z  23 turns  session d66ac9d6  from wisdom, shared 2026-12-18 19:12Z\n\ncomplete · lines 4–9 of 9` };
  assert.deepEqual(localSessions((from = 1) => pages[from]), [{ id: '91e3f03d-608b', turns: 5 }, { id: 'b1d99185-1c39', turns: 1 }, { id: 'ec85811b-07ce', turns: 1204 }]);
});

test('a proposal takes the sessions it cites with it: pushed, replaced and opened, after a yes for each', async t => {
  const { app, run, here, versions, cwd } = await start(t), id = 'sess-0001';
  app.decisions.setFolders({ ...app.people.get('asha')!, admin: true }, REPO, { '': ['asha'] });
  here({ [id]: { records: ['a', 'b', 'c'], secret: true } });
  fs.writeFileSync(path.join(cwd, 'who.md'), '# Who may push?\n\n- Its owner.\n  Source: sess-0001 t2\n');
  const asked = await run('decision', 'propose', 'who.md');
  assert.deepEqual([asked.code, versions(id)], [1, undefined]);
  assert.match(asked.out, /sess-0001 up to t2 \(not on the server yet[^]*run it again with --open sess-0001\/t2\./);
  const sent = await run('decision', 'propose', 'who.md', '--open', 'sess-0001/t2');
  assert.equal(sent.code, 0, sent.out);
  assert.match(sent.out, /sess-0001: redacted 1 value in what is sent\.\nPushed sess-0001 as version 1, private to you\.\nP-1, draft 1/);
  assert.deepEqual([app.sessions.get({ name: 'asha' }, 'asha', id).opened?.turn, versions(id)], [2, 1]);

  // Pushed by the person with its secrets kept: replaced before anybody else can read it.
  here({ [id]: { records: ['a', 'b', 'c', 'd'], secret: true } });
  await run('push', id, '--keep-secrets');
  fs.writeFileSync(path.join(cwd, 'when.md'), '# When may they do that?\n\n- On any day.\n  Source: sess-0001 t4\n');
  const json = await run('decision', 'propose', 'when.md', '--open', 'sess-0001/t4', '--json');
  assert.equal(JSON.parse(json.out).proposal, 2, 'and nothing else is printed');
  assert.deepEqual([app.sessions.get({ name: 'asha' }, 'asha', id).opened?.turn, versions(id), app.sessions.keepsSecrets('asha', id)], [4, 3, false]);
});
