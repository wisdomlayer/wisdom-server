// After a pull, bring the team's Wisdom data from the server. Git can only fetch from git
// servers, and the team's data is not on the git host, so a hook makes the second trip:
// git's reference-transaction hook, when a fetch has moved refs/remotes/… (every kind of pull,
// and a plain git fetch), starts `wisdom team fetch` in the background. Wisdom's own hooks are
// never touched; only a hook file this package wrote is ever replaced or removed.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

export const HOOK = 'reference-transaction';
const MARK = '# wisdom-enterprise: brings the team\'s Wisdom data from the server after a fetch';  // Hooks put by earlier versions hold this too: only ever shorten it
const LOCK_MS = 2 * 60 * 1000;

const SCRIPT = `#!/bin/sh
${MARK}
# Acts only once a transaction is committed, only when remote-tracking refs moved, and never for
# the fetch it starts itself. Everything else leaves at once. Newer versions of git also write
# refs/remotes/<remote>/HEAD, on its own, in the first fetch: that brings nothing.
[ "$1" = committed ] || { cat >/dev/null; exit 0; }
[ -n "$WISDOM_ENTERPRISE_SYNCING" ] && { cat >/dev/null; exit 0; }
if grep ' refs/remotes/' | grep -qv '/HEAD$' ; then
  ( wisdom server pulled >/dev/null 2>&1 & )
fi
exit 0
`;

export function hooksDir(project: string): string {
  const dir = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: project, encoding: 'utf8', windowsHide: true }).trim();
  return path.resolve(project, dir);
}

const hookFile = (project: string) => path.join(hooksDir(project), HOOK);

/** on: ours is there · off: nothing there · other: someone else's hook has the name. */
export function syncState(project: string): 'on' | 'off' | 'other' {
  const file = hookFile(project);
  if (!fs.existsSync(file)) return 'off';
  return fs.readFileSync(file, 'utf8').includes(MARK) ? 'on' : 'other';
}

export function setSync(project: string, on: boolean): boolean {
  const file = hookFile(project);
  const state = syncState(project);
  if (state === 'other') {
    throw new Error(`${file} is another tool's hook. Add this line to it to bring the team's data after a pull:\n  [ "$1" = committed ] && grep ' refs/remotes/' | grep -qv '/HEAD$' && ( wisdom server pulled >/dev/null 2>&1 & )`);
  }
  if (on) {
    if (state !== 'on' || fs.readFileSync(file, 'utf8') !== SCRIPT) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, SCRIPT, { mode: 0o755 });
    }
    return state !== 'on';
  }
  if (state === 'on') { fs.unlinkSync(file); return true; }
  return false;
}

/**
 * A hook an earlier version put here calls `wisdom-enterprise`: it is brought up to date. Every command
 * looks, so it does so without asking git; a hooks folder set elsewhere waits for `setup` or `sync on`.
 */
export function refreshHook(from: string): void {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) {
      const file = path.join(dir, '.git', 'hooks', HOOK), was = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      if (was.includes(MARK) && was !== SCRIPT) fs.writeFileSync(file, SCRIPT, { mode: 0o755 });
      return;
    }
    if (dir === path.dirname(dir)) return;
  }
}

/**
 * What the hook runs (already in the background): `wisdom team fetch` in this repository, logged
 * to .wisdom/enterprise-sync.log. One at a time: while one runs, another pull leaves it to that
 * one; a lock left by a run that died is ignored after two minutes.
 */
export function pulled(project: string): boolean {
  const dir = path.join(project, '.wisdom');
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, 'enterprise-sync.lock');
  try {
    if (Date.now() - fs.statSync(lock).mtimeMs < LOCK_MS) return false;
  } catch {}
  fs.writeFileSync(lock, String(process.pid));
  const log = fs.openSync(path.join(dir, 'enterprise-sync.log'), 'a');
  try {
    fs.writeSync(log, `\n${new Date().toISOString()} wisdom team fetch\n`);
    const run = spawnSync('wisdom', ['team', 'fetch'], {
      cwd: project, windowsHide: true, shell: process.platform === 'win32',
      stdio: ['ignore', log, log], env: { ...process.env, WISDOM_ENTERPRISE_SYNCING: '1' },
    });
    fs.writeSync(log, `exit ${run.status ?? run.error?.message}\n`);
    return run.status === 0;
  } finally {
    fs.closeSync(log);
    try { fs.unlinkSync(lock); } catch {}
  }
}
