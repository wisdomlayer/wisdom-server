// The decisions folder in a real git repository, against a real server.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/src/app.ts';
import { folderIn } from '../src/decision-folder.ts';
import { shareFile, tempDir } from './helpers/git.ts';
import { runner } from './helpers/cli.ts';

const REPO = 'repo-aaaa-1111', SESSION = 'd49ef98a-0000-4000-8000-000000000001', LEAVE = 'decisions/sessions/D-1-how-do-sessions-leave-the-laptop.md';
// `pulled` runs `wisdom team fetch` first: a stand-in, so that no Wisdom runs here.
const bin = tempDir('we-bin-');
fs.writeFileSync(path.join(bin, 'wisdom'), '#!/bin/sh\necho stand-in "$@"\n', { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'wisdom.cmd'), '@echo stand-in %*\r\n');
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
process.env.NODE_NO_WARNINGS = '1';  // on Windows it is started through a shell, which Node warns of

/** Asha owns every folder and works in a repository whose team file names the folder. */
async function start(t, { ignore = true } = {}) {
  const data = tempDir('we-folder-'), app = createApp(data);
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const url = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`, run = runner(url), { token } = app.people.add('asha', { admin: true, repos: [REPO] }), asha = app.people.get('asha')!;
  app.sessions.push('asha', SESSION, shareFile(SESSION), { repo: REPO });
  app.decisions.setFolders(asha, REPO, { '': ['asha'], sessions: [], server: [] });
  const at = (file: string) => path.join(run.cwd, file), git = (...args: string[]) => execFileSync('git', args, { cwd: run.cwd, encoding: 'utf8', stdio: 'pipe' });
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'a'); git('config', 'user.email', 'a@example.com');
  fs.writeFileSync(at('wisdom-team.yaml'), `version: 1\nrepoId: ${REPO}\nserver: ${url}\ndecisions: decisions/\n`);
  fs.writeFileSync(at('.gitignore'), `.wisdom/\n${ignore ? '/decisions/\n' : ''}`);
  await run(['login', url, '--with-token'], token);
  const ok = async (args: string[], says: RegExp | string) => { const r = await run(args); assert.equal(r.code, 0, `${args.join(' ')}: ${r.out}`); if (typeof says === 'string') assert.equal(r.out, says); else assert.match(r.out, says); return r.out; };
  const no = async (args: string[], says: RegExp) => { const r = await run(args); assert.equal(r.code, 1, r.out); assert.match(r.out, says); };
  const source = [{ session: SESSION, turn: 1 }], opens = s => ({ session: SESSION, turn: s.turn });
  /** Decided on the server, by someone else as far as this repository knows. */
  const decide = (title: string, texts: string[], { decision, base = 0, folder = 'sessions', considered = [] }: any = {}) => {
    const p = app.decisions.propose(asha, REPO, { decision, base, ...(decision ? {} : { folder }), text: { title, points: texts.map((text, i) => ({ ...(decision ? { id: i + 1 } : {}), text, sources: source })) }, considered }, opens);
    app.decisions.approve(asha, REPO, p.proposal, 1);
    return p.number;
  };
  const files = () => { const all = (dir: string): string[] => fs.existsSync(at(dir)) ? fs.readdirSync(at(dir), { withFileTypes: true }).flatMap(e => e.isDirectory() ? all(`${dir}/${e.name}`) : [`${dir}/${e.name}`]) : []; return all('decisions').sort(); };
  return { app, asha, data, run, ok, no, git, decide, files, read: (f: string) => fs.readFileSync(at(f), 'utf8'), write: (f: string, text: string) => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), text); } };
}

describe('the decisions folder', { concurrency: 3 }, () => {
test('holds what holds now: a change, a new name, a move, a replacement and a delete all arrive', async t => {
  const { app, asha, ok, decide, files, read } = await start(t);
  decide('How do sessions leave the laptop?', ['Only by a push.']);
  decide('Which cloud?', ['Azure.'], { folder: '' });
  await ok(['decisions', 'sync'], 'decisions/ holds 2 decisions: 2 written.');
  assert.deepEqual(files(), ['decisions/D-2-which-cloud.md', LEAVE]);
  assert.equal(read(LEAVE), '---\ndecision: D-1\nversion: 1\nfolder: sessions\n---\n# How do sessions leave the laptop?\n\n- (1) Only by a push.\n  Source: d49ef98a t1\n');
  await ok(['decisions', 'sync'], 'decisions/ holds 2 decisions, as before.');
  await ok(['decisions', 'status'], /^decisions\/, last synced .* UTC\. 2 decisions hold on the server\.\nEverything here is as on the server\.$/);

  decide('When do sessions leave the laptop?', ['Only by a push, or with a commit.'], { decision: 1, base: 1 });
  app.decisions.move(asha, REPO, 1, 'server');
  await ok(['decisions', 'status'], /1 older copy: wisdom server decisions sync\nNothing was edited here/);
  await ok(['decisions', 'sync'], 'decisions/ holds 2 decisions: 1 written, 1 taken away.');
  assert.deepEqual(files(), ['decisions/D-2-which-cloud.md', 'decisions/server/D-1-when-do-sessions-leave-the-laptop.md']);
  decide('Which host?', ['Our own.'], { folder: '', considered: [{ decision: 2, version: 1, as: 'replaces' }] });
  app.decisions.delete(asha, REPO, 1);
  // Any decision command brings it, without a word of its own.
  assert.doesNotMatch(await ok(['decisions'], /D-3/), /written/);
  assert.deepEqual(files(), ['decisions/D-3-which-host.md']);
});

test('an edit is never written over; it is proposed, and becomes the copy once approved', async t => {
  const { ok, no, decide, files, read, write } = await start(t);
  decide('How do sessions leave the laptop?', ['Only by a push.']);
  await ok(['decisions', 'sync'], /1 written/);
  const edited = read(LEAVE).replace('Only by a push.', 'By a push or a commit.').replaceAll('\n', '\r\n');
  write(LEAVE, edited);
  await ok(['decisions', 'sync'], /holds 1 decision, as before\.\nLeft as it is:\n {2}decisions\/sessions\/D-1-.*: edited here\n/);
  assert.equal(read(LEAVE), edited);
  await ok(['decisions', 'status'], /edited, not proposed: wisdom server decision propose decisions\/sessions/);

  await ok(['decision', 'propose', LEAVE, '--open', `${SESSION}/t1`], /^P-2, draft 1: a change to D-1/);
  await ok(['decisions', 'status'], /P-2, waiting for an owner/);
  write(LEAVE, read(LEAVE).replace('or a commit', 'or a commit of it'));
  await ok(['decisions', 'status'], /P-2, edited since its draft 1/);
  await ok(['decision', 'propose', LEAVE], /^P-2, draft 2/);
  await ok(['decision', 'approve', 'P-2@2'], /version 2/);
  assert.match(read(LEAVE), /^---\ndecision: D-1\nversion: 2\nfolder: sessions\n---\n[^]*By a push or a commit of it\./, 'approving brought it');

  // A new one written here gets its number and its place.
  write('decisions/idea.md', '---\nfolder: server\n---\n# Which mascot?\n\n- A quokka.\n  Source: d49ef98a t1\n');
  write('decisions/broken.md', '# Which?\nnot a point\n');
  write('decisions/README.md', 'About this folder.\n');
  await ok(['decisions', 'status'], /broken\.md\n {4}cannot be read as a decision: line 2: [^]*idea\.md\n {4}a draft, not sent/);
  await ok(['decision', 'propose', 'decisions/idea.md', '--open', `${SESSION}/t1`], /D-2/);
  await ok(['decision', 'approve', 'P-3@1'], /D-2/);
  assert.deepEqual(files(), ['decisions/README.md', 'decisions/broken.md', 'decisions/server/D-2-which-mascot.md', LEAVE]);

  // Edited while someone else's version came: both are said, and going back is asked first.
  write(LEAVE, read(LEAVE).replace('By a push', 'Never'));
  decide('How do sessions leave the laptop?', ['By a push only.'], { decision: 1, base: 2 });
  await ok(['decisions', 'status'], /edited, not proposed; written on version 2, and it is at version 3 now/);
  await no(['decisions', 'restore', 'D-1'], /throws away what was edited in decisions\/sessions.*Nothing was done/);
  assert.match(read(LEAVE), /Never/);
  await ok(['decisions', 'restore', 'D-1', '--yes'], /is D-1 as it holds, version 3\.$/);
  assert.match(read(LEAVE), /By a push only/);
});

test('one turned down stays with its author; an edited one that was deleted or replaced stays too', async t => {
  const { app, asha, ok, decide, read, write, files } = await start(t);
  decide('How do sessions leave the laptop?', ['Only by a push.']);
  decide('Which cloud?', ['Azure.'], { folder: '' });
  await ok(['decisions', 'sync'], /2 written/);
  write(LEAVE, read(LEAVE).replace('Only by', 'Never by'));
  await ok(['decision', 'propose', LEAVE], /P-3/);
  await ok(['decision', 'turn-down', 'P-3', 'No'], /Turned down/);
  assert.match(read(LEAVE), /Never by/);
  await ok(['decisions', 'status'], /P-3 was turned down\. Back to what holds: wisdom server decisions restore D-1/);
  write('decisions/D-2-which-cloud.md', read('decisions/D-2-which-cloud.md').replace('Azure', 'Any'));
  app.decisions.delete(asha, REPO, 2);
  await ok(['decisions', 'sync'], /D-2-which-cloud\.md: D-2 was deleted, and this is not as it was written here/);
  assert.equal(files().length, 2);
});

test('after the server is restored from a backup, newer copies stay', async t => {
  const { data, ok, decide, files, read } = await start(t);
  decide('How do sessions leave the laptop?', ['Only by a push.']);
  const kept = path.join(data, 'decisions', REPO), backup = tempDir('we-backup-');
  fs.cpSync(kept, backup, { recursive: true });
  decide('How do sessions leave the laptop?', ['By a push or a commit.'], { decision: 1, base: 1 });
  decide('Which cloud?', ['Azure.'], { folder: '' });
  await ok(['decisions', 'sync'], /2 written/);
  const before = files().map(read);
  for (const name of fs.readdirSync(kept)) if (fs.existsSync(path.join(backup, name))) fs.copyFileSync(path.join(backup, name), path.join(kept, name)); else fs.unlinkSync(path.join(kept, name));
  await ok(['decisions', 'sync'], /holds 1 decision, as before\.\nLeft as they are:\n.*D-1.*older or another D-1.*\n.*D-2.*does not know D-2 yet/);
  assert.deepEqual(files().map(read), before);
  // The number is given again, to something else: still not written over.
  decide('Which mascot?', ['A quokka.'], { folder: '' });
  await ok(['decisions', 'sync'], /older or another D-2/);
  assert.deepEqual(files().map(read), before);
});

test('files git tracks change only when asked; an older copy from another branch is only a copy', async t => {
  const { ok, git, decide, read, run } = await start(t, { ignore: false });
  decide('How do sessions leave the laptop?', ['Only by a push.']);
  await ok(['decisions', 'sync'], /Git sees these files\. Whether it keeps them is your choice/);
  git('add', '.'); git('commit', '-qm', 'one');
  decide('How do sessions leave the laptop?', ['By a push or a commit.'], { decision: 1, base: 1 });
  await ok(['pulled'], '');
  await ok(['decisions'], /version 2/);
  assert.match(read(LEAVE), /Only by a push/);
  assert.match(read('.wisdom/enterprise-sync.log'), /decisions folder: left alone, since git tracks it/);
  await ok(['decisions', 'sync'], /1 written/);
  git('commit', '-qam', 'two'); git('checkout', '-q', 'HEAD~1');
  assert.match(read(LEAVE), /Only by a push/);
  await ok(['decisions', 'sync'], 'decisions/ holds 1 decision: 1 written.');
  // A clone that never synced knows its copies too.
  fs.rmSync(path.join(run.cwd, '.wisdom'), { recursive: true });
  git('checkout', '-q', '.');
  await ok(['decisions', 'sync'], 'decisions/ holds 1 decision: 1 written.');
});

test('a pull brings them; a server that cannot be reached changes nothing and is said in the log', async t => {
  const { app, ok, no, decide, files, read } = await start(t);
  decide('How do sessions leave the laptop?', ['Only by a push.']);
  await ok(['pulled'], '');
  assert.deepEqual(files(), [LEAVE]);
  assert.match(read('.wisdom/enterprise-sync.log'), /stand-in team fetch\s[^]*decisions folder: 1 written, 0 taken away, 0 left as edited/);
  app.httpServer.closeAllConnections(); app.httpServer.close();
  await ok(['pulled'], '');
  assert.match(read('.wisdom/enterprise-sync.log'), /decisions folder: not updated: .*cannot be reached/);
  await no(['decisions', 'status'], /^decisions\/, last synced .*\. The files may be old\./);
  assert.deepEqual(files(), [LEAVE]);
});
});

test('the folder is one inside the repository', () => {
  const dir = tempDir('we-place-'), out = tempDir('we-out-');
  fs.symlinkSync(out, path.join(dir, 'link'), 'junction');
  assert.equal(folderIn(dir, {}), undefined);
  for (const [typed, is] of [['decisions/', 'decisions'], ['./private/decisions', 'private/decisions'], ['private\\decisions\\', 'private/decisions']]) assert.equal(folderIn(dir, { decisions: typed }), is);
  for (const typed of ['../x', 'a/../../x', '/etc', 'C:/x', '.git/x', '.wisdom', '.', 'link', 'link/x']) assert.throws(() => folderIn(dir, { decisions: typed }), /wisdom-team\.yaml: decisions:/, typed);
});
