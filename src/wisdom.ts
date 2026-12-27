// Runs Wisdom's own command. On Windows npm installs it as a .cmd file, which only a shell runs, and a
// shell reads what it is given: so each argument is quoted, and one that quotes cannot hold is refused.
import { spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from 'node:child_process';

export function forCmd(arg: string): string {
  if (/^[\w.:\\/=-]+$/.test(arg)) return arg;
  if (/["%\r\n]/.test(arg)) throw new Error(`"${arg}" cannot be passed to wisdom: it has a quote, a % or a line break in it`);
  return `"${arg}"`;
}
export const wisdom = (args: string[], options: SpawnSyncOptions = {}): SpawnSyncReturns<string> => {
  const all = { encoding: 'utf8' as const, windowsHide: true, ...options } as SpawnSyncOptions & { encoding: 'utf8' };
  return process.platform === 'win32' ? spawnSync(['wisdom', ...args.map(forCmd)].join(' '), { ...all, shell: true }) : spawnSync('wisdom', args, all);
};
