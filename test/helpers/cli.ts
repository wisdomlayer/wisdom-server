import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from './git.ts';

/** `wisdom server`, without Wisdom around it. */
export const CLI = fileURLToPath(new URL('./group.mjs', import.meta.url));

/** Runs a command as an agent does: no terminal, so nobody can answer a question. */
export function runner(url) {
  const { WISDOM_SERVER_TOKEN, ...env } = process.env;
  const home = tempDir('we-home-'), cwd = tempDir('we-cwd-');
  const run = (args: string[], input: string | Promise<string> = '', onOut?: (out: string) => void, inside = cwd) => new Promise<{ code: number | null; out: string }>(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: inside, windowsHide: true, env: { ...env, WISDOM_ENTERPRISE_HOME: home, WISDOM_SERVER_URL: url, WISDOM_LOGIN_POLL_MS: '50' } });
    let out = '';
    child.stdout.on('data', d => { out += d; onOut?.(out); });
    child.stderr.on('data', d => { out += d; });
    child.on('close', code => resolve({ code, out: out.trim() }));
    Promise.resolve(input).then(text => child.stdin.end(text));
  });
  return Object.assign(run, { cwd, home });
}
