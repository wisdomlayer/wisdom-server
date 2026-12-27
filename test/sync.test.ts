// The pull hook with real git: it acts when a fetch moves remote-tracking refs (a plain
// fetch, a merge pull, a rebase pull), and stays quiet for local work. `wisdom` is a
// stand-in on PATH that leaves a mark, so no Wisdom runs here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { refreshHook, setSync, syncState, HOOK, hooksDir } from '../src/sync.ts';
import { newRepo, tempDir } from './helpers/git.ts';

function world(t) {
  const origin = tempDir('we-origin-');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const writer = newRepo('we-writer-');
  const reader = newRepo('we-reader-');
  for (const dir of [writer, reader]) execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: dir });

  const bin = tempDir('we-bin-');
  const marks = path.join(bin, 'marks');
  fs.writeFileSync(path.join(bin, 'wisdom'), `#!/bin/sh\necho "$1 $2" >> "${marks.replace(/\\/g, '/')}"\n`, { mode: 0o755 });
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  delete env.WISDOM_ENTERPRISE_SYNCING;
  const run = (dir, ...args) => execFileSync('git', args, { cwd: dir, env, windowsHide: true, stdio: 'pipe' });
  const commit = (dir, file) => { fs.writeFileSync(path.join(dir, file), file); run(dir, 'add', file); run(dir, 'commit', '-q', '-m', file); };
  const count = () => { try { return fs.readFileSync(marks, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
  // The hook starts the command in the background: wait for its mark.
  const settle = async (want) => { for (let i = 0; i < 50 && count() < want; i++) await new Promise(r => setTimeout(r, 100)); return count(); };
  return { writer, reader, run, commit, count, settle, marks };
}

test('install, report and remove only our own hook', () => {
  const repo = newRepo();
  assert.equal(syncState(repo), 'off');
  assert.equal(setSync(repo, true), true);
  assert.equal(syncState(repo), 'on');
  assert.equal(setSync(repo, true), false, 'already on');
  assert.equal(setSync(repo, false), true);
  assert.equal(syncState(repo), 'off');

  fs.writeFileSync(path.join(hooksDir(repo), HOOK), '#!/bin/sh\n# another tool\n');
  assert.equal(syncState(repo), 'other');
  assert.throws(() => setSync(repo, true), /another tool's hook/);
  assert.throws(() => setSync(repo, false), /another tool's hook/);
  assert.match(fs.readFileSync(path.join(hooksDir(repo), HOOK), 'utf8'), /another tool/, 'left as it was');
});

test('the hook of an earlier version is brought up to date, and no other is touched', () => {
  const repo = newRepo(), inner = path.join(repo, 'src'), file = path.join(hooksDir(repo), HOOK);
  fs.mkdirSync(inner);
  refreshHook(inner);
  assert.equal(syncState(repo), 'off', 'none is added');
  setSync(repo, true);
  const now = fs.readFileSync(file, 'utf8'), before = now.replace('wisdom server pulled', 'wisdom-enterprise pulled');
  assert.notEqual(before, now);
  fs.writeFileSync(file, before);
  assert.equal(syncState(repo), 'on', 'still known as ours');
  refreshHook(inner);
  assert.equal(fs.readFileSync(file, 'utf8'), now);
  fs.writeFileSync(file, before);
  assert.equal(setSync(repo, true), false, 'it was on already');
  assert.equal(fs.readFileSync(file, 'utf8'), now);
  fs.writeFileSync(file, '#!/bin/sh\nwisdom-enterprise pulled\n');
  refreshHook(inner);
  assert.equal(fs.readFileSync(file, 'utf8'), '#!/bin/sh\nwisdom-enterprise pulled\n', 'another tool\'s');
});

test('fires after a fetch, a merge pull and a rebase pull; not after local commits', async t => {
  const { writer, reader, run, commit, count, settle, marks } = world(t);
  commit(writer, 'one.txt');
  run(writer, 'push', '-q', 'origin', 'main');
  setSync(reader, true);

  run(reader, 'fetch', '-q', 'origin');
  assert.equal(await settle(1), 1, 'a plain fetch');
  assert.equal(fs.readFileSync(marks, 'utf8'), 'server pulled\n');

  // What newer versions of git do in a first fetch, so that every version is tried.
  run(reader, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  run(reader, 'update-ref', '--no-deref', 'refs/remotes/origin/HEAD', 'origin/main');
  await new Promise(r => setTimeout(r, 500));
  assert.equal(count(), 1, 'the remote\'s HEAD alone brings nothing');

  run(reader, 'checkout', '-q', '-b', 'main', 'origin/main');
  commit(reader, 'local.txt');
  await new Promise(r => setTimeout(r, 500));
  assert.equal(count(), 1, 'a local commit and a checkout bring nothing');

  commit(writer, 'two.txt');
  run(writer, 'push', '-q', 'origin', 'main');
  run(reader, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main');
  assert.equal(await settle(2), 2, 'a merge pull');

  commit(writer, 'three.txt');
  run(writer, 'push', '-q', 'origin', 'main');
  run(reader, 'pull', '-q', '--rebase', 'origin', 'main');
  assert.equal(await settle(3), 3, 'a rebase pull');

  run(reader, 'fetch', '-q', 'origin');
  await new Promise(r => setTimeout(r, 500));
  assert.equal(count(), 3, 'a fetch that brings nothing new moves no ref');
});
