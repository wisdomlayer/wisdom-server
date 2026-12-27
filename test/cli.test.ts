import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { createApp } from '../server/src/app.ts';
import { fakeGitHub } from './helpers/fake-github.ts';
import { gitText, newRepo, objectsOf, shareFile, tempDir } from './helpers/git.ts';
import { runner } from './helpers/cli.ts';
import { repositoryIn } from '../src/repo.ts';
import { installSkills } from '../src/skills.ts';

const REPO = 'repo-aaaa-1111';

async function start(t) {
  const app = createApp(tempDir('we-cli-'));
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const url = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`;
  return { app, url, run: runner(url) };
}

test('login reads the token from standard input; whoami; logout forgets it', async t => {
  const { app, url, run } = await start(t);
  const { token } = app.people.add('asha', { repos: [REPO] });
  assert.match((await run(['whoami'])).out, /Not signed in/);
  const bad = await run(['login', url, '--with-token'], 'wse_wrong\n');
  assert.equal(bad.code, 1);
  const login = await run(['login', url, '--with-token'], `${token}\n`);
  assert.equal(login.out, `Signed in to ${url} as asha.`);
  const late = await run(['login', url, '--with-token'], new Promise(resolve => setTimeout(resolve, 1500, token)));
  assert.equal(late.out, `Signed in to ${url} as asha.`, 'waited for, as from a slow password manager');
  assert.equal((await run(['whoami'])).out, `asha on ${url}`);
  assert.equal(JSON.parse((await run(['whoami', '--json'])).out).name, 'asha');
  assert.match((await run(['logout'])).out, /^Signed out/);
  assert.equal((await run(['whoami'])).code, 1);
});

test('the group: an unknown option or command, and --cwd', async t => {
  const { app, url, run } = await start(t), repo = newRepo();
  assert.deepEqual(await run(['sessions', '--nope']), { code: 1, out: 'Unknown option --nope. Run: wisdom server --help' });
  assert.match((await run(['nope'])).out, /^Unknown command: nope/);
  assert.deepEqual(await run(['whoami', '--cwd', `${repo}/none`]), { code: 1, out: `No such folder: ${repo}/none` });
  await run(['login', url, '--with-token'], `${app.people.add('asha', { repos: [REPO] }).token}\n`);
  assert.match((await run(['sync'])).out, /git|repository/i, 'not in a repository');
  fs.writeFileSync(`${repo}/wisdom-team.yaml`, `version: 1\nrepoId: ${REPO}\n`);
  assert.equal((await run(['sync', '--cwd', repo])).out, 'Sync after pull is off.');
});

test('glance and open: what they take, and a server from before them', async t => {
  const old = http.createServer((req, res) => { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not found"}'); });
  await new Promise<void>(resolve => old.listen(0, '127.0.0.1', resolve));
  t.after(() => { old.closeAllConnections(); old.close(); });
  const url = `http://127.0.0.1:${(old.address() as AddressInfo).port}`, run = runner(url);
  fs.mkdirSync(run.home, { recursive: true });
  fs.writeFileSync(`${run.home}/credentials.json`, JSON.stringify({ servers: { [url]: 'wse_x' } }));
  for (const args of [['glance', '74387cab'], ['open', 't5', '--capture', '74387cab']]) assert.match((await run(args)).out, /is older than this command: an Admin has to update it\. Until then: wisdom server get/);
  for (const [args, says] of [[['glance'], /^Use: wisdom server glance <session>/], [['glance', 'latest'], /To list yours: wisdom server sessions/], [['glance', '--commit', 'HEAD'], /^Use: wisdom server glance --commit <sha>/], [['glance', 'x', '--commit', 'abc1234'], /^Use/], [['glance', '--commit', 'abc1234', '--at', '3'], /go with a session/], [['glance', '--search', 'x'], /wisdom server search/], [['open', 't5'], /^Use: wisdom server open <position> --capture/], [['open', 't5', '--capture', 'latest'], /^Use/], [['open', 't5', '--capture', 'x', '--from', 'y'], /--from needs a whole number/]] as [string[], RegExp][]) {
    const said = await run(args);
    assert.equal(said.code, 1); assert.match(said.out, says);
  }
});

test('the earlier name does nothing but say the new one, and never repeats a token', () => {
  const old = (...args: string[]) => { const r = spawnSync(process.execPath, [fileURLToPath(new URL('../dist/cli.js', import.meta.url)), ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  const login = old('login', 'https://wisdom.example', '--token', 'wse_secret');
  assert.deepEqual([login.code, login.out], [1, '']);
  assert.match(login.err, /^wisdom-enterprise login is now: wisdom server login, with the same arguments\. Nothing was done\./);
  assert.doesNotMatch(login.err, /wse_secret/);
  assert.match(old('read', 'asha/x').err, /^wisdom-enterprise read is now: wisdom server glance <session>, and for one turn wisdom server open t5 --capture <session>\./);
  assert.match(old('commit', 'abc1234').err, /^wisdom-enterprise commit is now: wisdom server glance --commit <sha>\./);
  assert.match(old().err, /^wisdom-enterprise is now: wisdom server\. Nothing/);
  assert.match(old('wse_secret').err, /^wisdom-enterprise is now: wisdom server\. Nothing/);
});

test('the first command after an upgrade brings the project\'s skills up to date, and says so once', async t => {
  const { run } = await start(t), repo = newRepo(), file = `${repo}/.claude/skills/wisdom-decisions/SKILL.md`;
  installSkills(repo);
  const now = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, 'as it was before');
  assert.match((await run(['--help'], '', undefined, repo)).out, /^wisdom server <command>/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'as it was before', 'help only answers');
  const first = await run(['whoami'], '', undefined, repo);
  assert.match(first.out, /are updated: wisdom-decisions\. If you have read one of them, read it again/);
  assert.equal(fs.readFileSync(file, 'utf8'), now);
  assert.doesNotMatch((await run(['whoami'], '', undefined, repo)).out, /updated/);
});

test('an agent deletes nothing without --yes, and is told what would go', async t => {
  const { app, url, run } = await start(t);
  const { token } = app.people.add('asha', { repos: [REPO] });
  app.people.add('ravi', { repos: [REPO] });
  app.sessions.push('asha', 'sess-0001', shareFile('sess-0001', ['Fix the login']), { repo: REPO });
  app.sessions.share({ name: 'asha' }, 'sess-0001', ['ravi']);
  const group = app.groups.create('asha', { name: 'WIP' });
  app.groups.file('asha', 'sess-0001', group.id);
  await run(['login', url, '--with-token'], token);

  const refused = await run(['delete', 'sess-0001']);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /deletes "Fix the login" \(sess-0001\) from the server, all 1 version, also for ravi\. Nothing was done\..*--yes/);
  assert.equal((await run(['group', 'delete', 'WIP'])).code, 1);
  assert.equal(app.sessions.ownedBy('asha').length, 1);
  assert.equal(app.groups.list('asha').length, 1);

  assert.equal((await run(['group', 'delete', 'WIP', '--yes'])).code, 0);
  assert.equal((await run(['delete', 'sess-0001', '--yes'])).out, 'Deleted asha/sess-0001 from the server.');
  assert.equal(app.sessions.ownedBy('asha').length, 0);
  assert.equal((await run(['delete', 'sess-0001', '--yes'])).code, 1, 'already gone');
  assert.equal((await run(['teammates', '--all'])).out, 'ravi');
});

test('a session is named by the start of its id; one that fits several changes nothing', async t => {
  const { app, url, run: asha } = await start(t);
  const ravi = runner(url);
  await asha(['login', url, '--with-token'], app.people.add('asha', { repos: [REPO] }).token);
  await ravi(['login', url, '--with-token'], app.people.add('ravi', { repos: [REPO] }).token);
  const [one, two] = ['90feca2e-90db-0001', '90feca77-90db-0002'];
  for (const id of [one, two]) app.sessions.push('asha', id, shareFile(id, [`Work ${id.at(-1)}`]), { repo: REPO });
  const ok = async (args: string[], says: RegExp, input?: string) => { const r = await asha(args, input); assert.equal(r.code, 0, `${args.join(' ')}: ${r.out}`); assert.match(r.out, says); };

  await ok(['intent', '90feca2e', '--file', '-'], new RegExp(`^Intent set for ${one}`), '## Goal\nTry it.\n\n## Outcome\nDone.\n');
  await ok(['intent', '90feca2e'], /Try it\./);
  await ok(['name', '90feca2e', 'First'], /is named: First/);
  await ok(['name', '90feca2e'], /^First$/);
  await ok(['tag', '90feca2e', '--add', 'trial'], /: trial$/);
  await ok(['group', 'create', 'WIP'], /made/);
  await ok(['file', '90feca2e', '--group', 'WIP'], /is in WIP/);
  await ok(['share', '90feca2e', '--with', 'ravi'], /shared with ravi/);
  await ok(['glance', '90feca2e'], /^from the Wisdom server: asha\/90feca2e\S* \(yours, version 1\)\n/);
  assert.match((await ravi(['open', 't1', '--capture', 'asha/90feca2e'])).out, /^from the Wisdom server: asha\/90feca2e\S* \(asha's, shared with you, version 1\)\nt1 [^]*Work 1/);
  assert.match((await ravi(['glance', 'asha/90feca77'])).out, /^no such session$/, 'one not shared is not named');
  await ok(['unshare', '90feca2e', '--with', 'ravi'], /shared with nobody/);
  await ok(['share', one, two, '--with', 'ravi'], /^\S+ {2}First: shared with ravi\.\n\S+ {2}Work 2: shared with ravi\.$/);
  await ok(['unshare', '--ungrouped', '--with', 'ravi'], /ravi can no longer read it/);
  assert.match((await asha(['share', one, '--tag', 'x', '--with', 'ravi'])).out, /^Use: /);
  assert.match((await asha(['share', '--tag', 'nothing-has-it', '--with', 'ravi'])).out, /None of your sessions match\. Nothing was done/);

  for (const args of [['delete', '90feca', '--yes'], ['name', '90feca', 'Both'], ['handoff', 'offer', '90feca', '--to', 'ravi']]) {
    const r = await asha(args);
    assert.equal(r.code, 1);
    assert.match(r.out, new RegExp(`More than one session.*${one}.*${two}`, 's'));
  }
  assert.match((await asha(['delete', '90f', '--yes'])).out, /at least 4 characters/);
  assert.equal(app.sessions.ownedBy('asha').length, 2);

  const id = /as (h-[0-9a-f]{8})/.exec((await asha(['handoff', 'offer', '90feca77', '--to', 'ravi'])).out)![1];
  assert.equal((await ravi(['handoff', 'accept', id, '--yes'])).code, 0);
  assert.equal((await ravi(['handoff', 'sort', id, '90feca77', '--into', 'Later'])).out, '1 session in Later.');
  await ok(['delete', '90feca2e', '--yes'], new RegExp(`^Deleted asha/${one}`));
});

test('team: an Admin runs it all from the command line; a token is never printed to an agent', async t => {
  const { app, url, run } = await start(t);
  await run(['login', url, '--with-token'], app.people.add('asha', { admin: true, repos: ['*'] }).token);
  assert.match((await run(['team', 'add', 'ravi'])).out, /--repos/, 'no repository here to assume');
  const added = await run(['team', 'add', 'ravi', '--repos', REPO]);
  assert.equal(added.code, 0);
  assert.doesNotMatch(added.out, /wse_/);
  const file = /The token for ravi is in (.+)\.\nGive/.exec(added.out)![1];
  assert.equal(app.people.who(fs.readFileSync(file, 'utf8').trim())!.name, 'ravi');
  assert.equal((await run(['team', 'add', 'ravi', '--repos', 'all'])).code, 1, 'already there');
  app.people.add('priya', { repos: [REPO] });
  app.sessions.push('ravi', 'sess-0001', shareFile('sess-0001', ['A secret plan']), { repo: REPO });

  assert.equal((await run(['team'])).out, `asha  Admin  0 sessions  reads every repository\npriya  Member  0 sessions  reads ${REPO}\nravi  Member  1 session  reads ${REPO}`);
  assert.equal((await run(['team', 'change', 'priya', '--admin', '--repos', 'all'])).out, 'priya: Admin, reads every repository.');
  await run(['team', 'leaving', 'ravi']);
  assert.match((await run(['team'])).out, /ravi .* leaving/);
  assert.equal((await run(['team', 'token', 'ravi'])).code, 1, 'signs them out, so it needs --yes');
  assert.ok(app.people.who(fs.readFileSync(file, 'utf8').trim()));

  const who = await run(['team', 'remove', 'ravi', '--yes']);
  assert.equal(who.code, 1);
  assert.match(who.out, /ravi owns 1 session \(1 not shared with anyone\).*--to:\n {2}repo-aaaa-1111: 1 session; can go to asha, priya/);
  const unsure = await run(['team', 'remove', 'ravi', '--to', 'priya']);
  assert.match(unsure.out, /removes ravi.*go to priya\. The whole team sees it\. Nothing was done/);
  assert.doesNotMatch(who.out + unsure.out, /secret/);
  assert.ok(app.people.get('ravi'));
  assert.equal((await run(['team', 'remove', 'ravi', '--to', 'priya', '--yes'])).out, 'Removed ravi. priya now owns 1 session.');
  assert.match((await run(['team', 'removed'])).out, /ravi, removed by asha {2}priya owns 1 session now \(1 not shared before\)/);
});

test('handoff: offered, read, accepted with --yes and sorted, all from the command line', async t => {
  const { app, url, run: ravi } = await start(t);
  const priya = runner(url);
  await ravi(['login', url, '--with-token'], app.people.add('ravi', { repos: [REPO] }).token);
  await priya(['login', url, '--with-token'], app.people.add('priya', { repos: [REPO] }).token);
  for (const n of [1, 2]) app.sessions.push('ravi', `sess-000${n}`, shareFile(`sess-000${n}`, [`Work ${n}`, 'Then test it']), { repo: REPO });
  assert.match((await ravi(['handoff', 'offer', '--all', '--to', 'priya'])).out, /run it in a repository/);
  const offered = await ravi(['handoff', 'offer', 'sess-0001', 'sess-0002', '--to', 'priya', '--name', 'Payouts', '--note', 'Start with 1']);
  const id = /as (h-[0-9a-f]{8}): Payouts/.exec(offered.out)![1];
  assert.match((await priya(['whoami'])).out, /Handoffs waiting for your answer: 1/);
  assert.match((await priya(['handoff'])).out, new RegExp(`^${id} {2}ravi to priya {2}offered {2}2 sessions {2}Payouts$`));
  assert.match((await priya(['handoff', 'show', id])).out, /Start with 1\n\nWork\n {2}ravi\/sess-0001 {2}Work 1 .*opens once accepted/);
  const unsure = await priya(['handoff', 'accept', id]);
  assert.equal(unsure.code, 1);
  assert.match(unsure.out, /owner of 2 sessions from ravi/);
  assert.equal(app.sessions.ownedBy('priya').length, 0);
  assert.match((await priya(['handoff', 'accept', id, '--yes'])).out, /^Yours now: 2 sessions/);
  assert.match((await priya(['glance', 'priya/sess-0001'])).out, /^from the Wisdom server: priya\/sess-0001 \(yours, version 1\)\n[^]*\nt1 [^]*Work 1[^]*\nt2 [^]*Then test it/);
  assert.match((await priya(['open', 't2', '--capture', 'priya/sess-0001'])).out, /\nt2 [^]*Then test it/);
  assert.equal((await priya(['open', 't9', '--capture', 'priya/sess-0001'])).code, 1);
  assert.equal((await priya(['handoff', 'sort', id, 'sess-0002', '--into', 'Ask finance'])).out, '1 session in Ask finance.');
  assert.equal((await priya(['handoff', 'sort', id, 'sess-0404', '--into', 'Typo'])).code, 1);
  assert.equal(app.handoffs.get({ name: 'priya' }, id).sections.length, 1, 'no section made for a wrong name');
  assert.match((await priya(['handoff', 'show', id])).out, /Ask finance\n {2}priya\/sess-0002[^\n]*\n\nNot sorted\n {2}priya\/sess-0001/);
  assert.equal((await priya(['handoff', 'rename-section', id, 'ask finance', '--to', 'Finance'])).code, 0);
  assert.equal((await priya(['handoff', 'delete-section', id, 'Finance'])).code, 0);

  // A whole project: what nobody else has seen stays behind, by name, unless --private.
  for (const n of [3, 4]) app.sessions.push('ravi', `sess-000${n}`, shareFile(`sess-000${n}`, [`Work ${n}`]), { repo: REPO });
  app.sessions.share(app.people.get('ravi')!, 'sess-0003', ['priya']);
  const whole = { to: 'priya', project: REPO };
  const part = app.handoffs.offer(app.people.get('ravi')!, whole);
  assert.deepEqual([part.sessions, part.leftOut!.map(s => s.id)], [1, ['sess-0004']]);
  assert.match((await priya(['handoff', 'show', part.id])).out, /offered, the whole of /);
});

test('with GitHub: login waits for the code typed in the browser; an Admin connects and adds from the command line', async t => {
  const gh = await fakeGitHub(t);
  gh.user('Asha-Dev', 101); gh.user('ravi-k', 102);
  gh.repo('acme/payments', 1, { readers: ['Asha-Dev', 'ravi-k'], repoId: REPO });
  const app = createApp(tempDir('we-cli-gh-'), { host: gh.host(), publicUrl: 'http://127.0.0.1' });
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  app.people.addFromHost('asha', { admin: true, github: { id: 101, login: 'Asha-Dev' } }, 'setup');
  const url = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`, run = runner(url);

  // asha's browser, already signed in, types the code as soon as the command shows it.
  const cookie = `wisdom=${app.people.signIn('asha', 60_000)}`;
  const login = await run(['login', url], '', async out => {
    const code = /code: (\S+)/.exec(out)?.[1];
    if (code) await fetch(`${url}/v1/laptops/${code}`, { method: 'POST', headers: { cookie, 'x-wisdom-dashboard': '1' } });
  });
  assert.match(login.out, new RegExp(`Signed in to ${url} as asha \\(Admin\\)\\.$`));
  assert.match((await run(['whoami'])).out, /GitHub account Asha-Dev/);

  assert.match((await run(['repo', '--all'])).out, /Can be connected:\n {2}acme\/payments/);
  assert.match((await run(['repo', 'connect'])).out, /Say which/);
  assert.match((await run(['repo', 'connect', 'acme/payments'])).out, /^Connected acme\/payments/);
  assert.match((await run(['team', 'add', 'ravi'])).out, /--github <username>/);
  assert.match((await run(['team', 'add', 'ravi', '--github', 'ravi-k'])).out, /^Added ravi.*They can read acme\/payments\.$/);
  assert.match((await run(['team', 'token', 'ravi', '--yes'])).out, /nobody makes a token for them/);
  const no = await run(['repo', 'disconnect', 'acme/payments']);
  assert.deepEqual([no.code, /--yes/.test(no.out)], [1, true]);
  assert.equal((await run(['repo', 'disconnect', 'acme/payments', '--yes'])).out, 'Disconnected acme/payments.');

  assert.match((await run(['logout'])).out, /^Signed out of \S+ on this laptop\.$/);
  assert.equal((await run(['whoami'])).code, 1);
});

test('commits and pull requests of a project that is not cloned here: the lists, one of each, a session and a turn', async t => {
  const gh = await fakeGitHub(t), sha = 'c'.repeat(40);
  gh.user('asha', 101);
  gh.repo('acme/payments', 1, { readers: ['asha'], repoId: REPO, branches: { main: [{ sha, message: 'Match payouts', files: [{ filename: 'pay.js', status: 'modified', additions: 3, deletions: 1 }] }, { sha: 'd'.repeat(40), message: 'By hand' }], 'fix/fees': [{ sha: 'e'.repeat(40), message: 'Fees', at: '2026-12-03T10:00:00Z' }, { sha: 'd'.repeat(40), message: 'By hand' }] }, pulls: [{ number: 7, state: 'MERGED', title: 'Payouts', author: 'ravi', asked: ['asha'], commits: [{ sha, message: 'Match payouts' }], files: [{ filename: 'pay.js', status: 'modified', additions: 3, deletions: 1 }] }] });
  const app = createApp(tempDir('we-cli-c-'), { host: gh.host(), publicUrl: 'http://127.0.0.1' });
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  app.people.addFromHost('asha', { admin: true, github: { id: 101, login: 'asha' } }, 'setup');
  await app.access.connect('acme/payments', 'asha');
  const repo = newRepo(), item = async (kind: string, id: string, files: Record<string, string | Uint8Array>) => {
    const tree = gitText(repo, ['mktree'], Object.entries(files).map(([n, b]) => `100644 blob ${gitText(repo, ['hash-object', '-w', '--stdin'], Buffer.from(b))}\t${n}`).join('\n') + '\n');
    const version = gitText(repo, ['commit-tree', tree, '-m', 'v']);
    app.team.receive(REPO, objectsOf(repo, [version]), 'asha');
    await app.team.send(REPO, [{ kind, id, version }], [], 'asha');
  };
  await item('record', sha, { 'record.json': JSON.stringify({ kind: 'wisdom-commit-record', version: 1, commit: { sha, subject: 'Match payouts', committedAt: '2026-12-02T10:00:00.000Z' }, made: 'commit', madeAt: '2026-12-02T10:00:00.000Z', recorder: 'rec-1', steps: [{ session: 'sess-0001', position: 't2/c1', attribution: 'observed-during-tool', before: null, after: 'f'.repeat(64) }], files: [{ path: 'pay.js', operation: 'modify', added: 3, removed: 1, complete: true, chain: [0], pieces: [{ header: '@@ -1 +1,3 @@', steps: [0], unexplained: 0 }] }], sessions: [{ id: 'sess-0001', harness: 'codex', recorder: 'rec-1', positions: ['t2/c1'] }] }) });
  await item('session', 'rec-1/sess-0001', { 'meta.json': '{}', 'session.wisdom-share': shareFile('sess-0001', ['Read the bank file', 'Match payouts to it']) });
  const run = runner(`http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`);
  await run(['login', `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`, '--with-token'], app.people.addLaptop('asha', 'test').token);
  const at = ['--repo', 'Acme/Payments'];
  assert.match((await run(['commits'])).out, /Say which project/);
  assert.match((await run(['commits', ...at])).out, /^cccccccccc .*Match payouts {2}\[1 session\]\ndddddddddd .*By hand\nPage 1 of 1\.$/);
  assert.match((await run(['glance', '--commit', 'ccccccc', ...at])).out, /^from the Wisdom server: commit cccccccccccc\n[^\n]*: Match payouts\n[^]*pay\.js[^]*t2\/c1 [^\n]*in session sess-000/);
  assert.match((await run(['glance', '--commit', 'ddddddd', ...at])).out, /no record of this commit was given/);
  assert.equal(JSON.parse((await run(['glance', '--commit', 'ccccccc', ...at, '--json'])).out).files[0].turns[0].turn, 2);
  assert.match((await run(['glance', '--commit', 'ccccccc'])).out, /Say which project/);
  assert.match((await run(['glance', 'sess-0001'])).out, /^from the Wisdom server: \S+\/sess-0001 \(sent with commits\)\ncommits, each after its last turn: t2 ccccccc\n[^]*\nt1 [^]*Read the bank file[^]*\nt2 [^]*Match payouts to it/);
  assert.deepEqual(await run(['pull', '7', ...at, '--session', 'sess', '--turn', 't2']), { code: 1, out: 'Read a session with: wisdom server open t2 --capture sess' });
  assert.match((await run(['sessions', '--in-commits'])).out, /^sess-0001 {2}acme\/payments .*Read the bank file {2}t2:ccccccc\nRead one: /);
  assert.equal(JSON.parse((await run(['sessions', '--in-commits', '--search', 'CCCCCCC', '--json'])).out)[0].id, 'sess-0001');
  assert.match((await run(['sessions', '--in-commits', '--search', 'nothing like it'])).out, /^None of your sessions in commits match/);
  assert.match((await run(['sessions', '--in-commits', '--shared'])).out, /no groups, tags or shares/);
  assert.match((await run(['pulls', ...at])).out, /^Page 1 of 1\. Open 0, merged 1, closed 0\.$/);
  assert.match((await run(['pulls', ...at, '--state', 'merged'])).out, /^#7 {2}2026-12-02 {2}ravi {2}Payouts {2}1 commit {2}\[1 session\]/);
  assert.match((await run(['pull', '7', ...at])).out, /^#7 Payouts\nmerged, ravi, work into main[\s\S]*cccccccccc .*\[1 session\]\n\nmodified {2}pay\.js {2}\+3 -1 {2}by t2 sess-000/);
  assert.match((await run(['pull', '7', ...at, '--session', 'sess'])).out, /^Read a session with: wisdom server glance sess$/);
  assert.match((await run(['pull', '8', ...at])).out, /no such pull request/);

  // Its intent: asha was asked to review, so she may send it.
  const intent = '## Goal\nMatch payouts.\n\n## What happened\n1. Read the bank file, then matched payouts to it [t1–t2 sess-0001].\n\n## Outcome\nMerged.';
  assert.match((await run(['pr-intent', '7', ...at])).out, /^#7 has no intent\.$/);
  assert.match((await run(['pr-intent', '7', ...at, '--file', '-'], intent.replace('[t1–t2 sess-0001]', '(t2)'))).out, /cites no session range/);
  assert.match((await run(['pr-intent', '7', ...at, '--file', '-'], intent)).out, /^Intent set for #7\.$/);
  assert.equal((await run(['pr-intent', '7', ...at])).out, `${intent}\n\n#7 (accepted by asha at ccccccc)`);
  assert.match((await run(['pull', '7', ...at])).out, /\nIntent \(accepted by asha at ccccccc\)\n\n## Goal\nMatch payouts\./);
  assert.match((await run(['pr-intent', '7', ...at, '--clear'])).out, /^#7 has no intent now\.$/);
  assert.match((await run(['glance', '--commit', 'ccccccc', ...at])).out, /Pull request #7 \(merged\): Payouts/);
  assert.equal((await run(['branches', ...at])).out, 'fix/fees  2026-12-03  Ravi K  1 ahead, 1 behind\nPage 1 of 1, 1 besides main.');
  assert.match((await run(['branch', 'fix/fees', ...at])).out, /1 ahead, 1 behind, compared with main\nWisdom has no record[\s\S]*eeeeeeeeee .*Fees/);
  assert.match((await run(['branch', 'nope', ...at])).out, /no branch called nope/);
  app.sessions.push('asha', 'sess-0001', shareFile('sess-0001', ['Read the bank file']), { repo: REPO });
  app.sessions.push('asha', 'sess-0002', shareFile('sess-0002', ['Just a thought']), { repo: REPO });
  gh.user('priya', 103); gh.repos[0].readers.push('priya');
  app.people.addFromHost('priya', { github: { id: 103, login: 'priya' } }, 'setup');
  await app.access.connect('acme/payments', 'asha');
  const offered = (await run(['handoff', 'offer', '--all', ...at, '--to', 'priya'])).out;
  assert.match(offered, /^Offered 1 session to priya as h-\w+: acme\/payments[\s\S]*Left out, nobody else has seen them: sess-0002 \(Just a thought\)/);
  assert.match((await run(['handoff', 'show', /h-\w{8}/.exec(offered)![0]])).out, /the whole of acme\/payments\n\nMerged\n {2}asha\/sess-0001 .* {2}#7 merged$/);
  assert.match((await run(['commits', '--repo', 'acme/other'])).out, /No connected repository you can read/);
});

test('a repository is read from its origin, over https or ssh', () => {
  for (const address of ['https://github.com/acme/pay.ments.git', 'git@github.com:acme/pay.ments.git', 'ssh://git@github.com/acme/pay.ments', 'https://user@github.com/acme/pay.ments/']) assert.equal(repositoryIn(address), 'acme/pay.ments');
  assert.equal(repositoryIn(''), undefined);
});

test('a CI token: an agent gets it in a file, sees which there are, and ends one only with --yes', async t => {
  const { app, url, run } = await start(t);
  await run(['login', url, '--with-token'], `${app.people.add('asha', { admin: true, repos: [REPO] }).token}\n`);
  assert.match((await run(['ci'])).out, /^No CI tokens/);
  assert.match((await run(['ci', 'token'])).out, /Say which repository/);
  fs.writeFileSync(`${run.cwd}/wisdom-team.yaml`, `version: 1\nrepoId: ${REPO}\n`);
  gitText(run.cwd, ['init', '-q']);
  const made = await run(['ci', 'token', '--name', 'Actions']);
  assert.equal(made.code, 0, made.out);
  assert.ok(!/wsc_/.test(made.out));
  const token = fs.readFileSync(/^The CI token for .+ is in (.+)\.$/m.exec(made.out)![1], 'utf8').trim();
  assert.match(made.out, /gh secret set WISDOM_SERVER_TOKEN < "/);
  assert.equal(app.ci.who(token)!.name, 'ci:Actions');
  const [id] = (await run(['ci'])).out.split(' ');
  assert.equal((await run(['ci', 'end', id])).code, 1);
  assert.ok(app.ci.who(token));
  assert.match((await run(['ci', 'end', id, '--yes'])).out, /no longer works/);
  assert.equal(app.ci.who(token), undefined);
});

test('search by words and by filters, and links from one result to the next', async t => {
  const { app, url, run } = await start(t);
  const { token } = app.people.add('asha', { repos: [REPO] });
  const lines = [{ kind: 'wisdom-share', format: 1, sessions: [{ captureId: 'sess-0001', harness: 'codex' }] }, { kind: 'session', manifest: { captureId: 'sess-0001' } },
    ...[{ type: 'input', id: 'r1', summary: 'Fix the login' }, { type: 'tool_started', id: 'r2', requestId: 'r1', toolCallId: 'c1', toolName: 'Bash', dataRef: 'p1' }, { type: 'file_change', id: 'r3', requestId: 'r1', toolCallId: 'c1', path: 'src/login.ts', operation: 'modify' },
      { type: 'tool_finished', id: 'r4', requestId: 'r1', toolCallId: 'c1', toolName: 'Bash', isError: true }].map(r => ({ kind: 'record', record: { observedAt: '2026-12-03T12:00:00.000Z', ...r } })),
    { kind: 'file', path: 'payloads/p1', encoding: 'utf8', content: JSON.stringify({ input: { command: 'npm run fix' } }) }];
  app.sessions.push('asha', 'sess-0001', zlib.gzipSync(lines.map(l => JSON.stringify(l)).join('\n')), { repo: REPO });
  await run(['login', url, '--with-token'], token);
  const file = await run(['search', '--file', 'src']);
  assert.match(file.out, /^change {3}sess-0001\/t1\/c1:src\/login\.ts\n +2026-12-03 .*asha .*modify \+0 -0\n1 found, page 1 of 1\. To go on from one: wisdom server links <ref>$/);
  assert.match((await run(['search', '--failed', '--since', '2026-12-01', '--until', '2026-12-04'])).out, /^turn {5}sess-0001\/t1 {2}Fix the login\n.*\n +failed t1\/c1 {2}Bash {2}npm run fix\n1 found/);
  assert.equal((await run(['search', '--failed', '--since', '2026-12-05'])).out, 'Nothing you can read matches.');
  assert.equal(JSON.parse((await run(['search', '--file', 'src', '--level', 'session', '--json'])).out).items[0].matches, 1);
  const words = await run(['search', 'who', 'broke', 'the', 'login?']);
  assert.match(words.out, /^session {2}sess-0001 {2}Fix the login\n.*2 matches\n +without: broke\n +turn {5}sess-0001\/t1 {2}Fix the login\n[^]*request: Fix the login\n[^]*In nothing you can read: broke\n1 found/, words.out);
  assert.equal((await run(['search', 'kubernetes'])).out, 'In nothing you can read: kubernetes\nNothing you can read matches.');
  assert.match((await run(['links', 'sess-0001/t1/c1'])).out, /^change .*\n.*\n +open it whole: wisdom server open t1 --capture asha\/sess-0001\n\nPart of\nturn {5}sess-0001\/t1 {2}Fix the login/);
  for (const [args, says] of [[['search', '--search', 'login'], /words after search/], [['search'], /say what to look for/], [['search', '--since', '2026-02-31'], /Not a date/], [['links'], /Use: wisdom server links/], [['links', 'sess-9999'], /nothing you can read here/]] as const) {
    const bad = await run([...args]);
    assert.deepEqual([bad.code, says.test(bad.out)], [1, true], bad.out);
  }
});

test('failures: what was refused, for Admins', async t => {
  const { app, url, run } = await start(t);
  const ravi = app.people.add('ravi', { repos: [REPO] }).token;
  await run(['login', url, '--with-token'], app.people.add('asha', { admin: true, repos: ['*'] }).token);
  assert.match((await run(['failures'])).out, /^Nothing was refused or failed since \d{4}-/);
  assert.equal((await fetch(`${url}/v1/people`, { headers: { authorization: `Bearer ${ravi}` } })).status, 403);
  assert.match((await run(['failures', '--by', 'ravi'])).out, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC  ravi  not allowed \(403\)  GET \/v1\/people$/);
  assert.match((await run(['failures', '--by', 'asha'])).out, /^Nothing by asha/);
  assert.equal(JSON.parse((await run(['failures', '--json'])).out).total, 1);
  await run(['login', url, '--with-token'], ravi);
  assert.equal((await run(['failures'])).code, 1);
});
