// wisdom server repo …: which of the company's repositories this server serves. Once one is
// connected, the code host (GitHub) says who can read it. Only an Admin connects one.
import { execFileSync } from 'node:child_process';
import type { ConnectedRepository, Connections } from '../server/src/api.d.ts';
import type { Call } from './command.ts';

export const REPO_HELP = `  Repositories: GitHub says who can read each; an Admin connects them
  repo [--all] [--json]                   The connected ones you can read (--all, for an Admin: also
                                          those that could be connected)
  repo connect [<owner>/<name>]           Default: the repository you are in, by its origin
  repo disconnect <owner>/<name> [--yes]  Nobody reads its sessions until it is connected again`;

/** owner/name from a remote's address, over https or ssh. */
export const repositoryIn = (address: string): string | undefined => /[/:]([^/:\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(String(address).trim())?.[1];

function originHere(): string {
  let address = '';
  try { address = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
  const name = repositoryIn(address);
  if (!name) throw new Error('Say which: wisdom server repo connect <owner>/<name> (there is no origin here to take it from).');
  return name;
}

export async function repo({ args: [action, name], values, server, sure }: Pick<Call, 'args' | 'values' | 'server' | 'sure'>): Promise<void> {
  if (!action) {
    const { host, connected } = await server.get<Connections>('/v1/connections');
    const available = values.all ? (await server.get<{ available: string[] }>('/v1/connections/available')).available : undefined;
    if (values.json) { console.log(JSON.stringify({ host, connected, ...(available ? { available } : {}) }, null, 2)); return; }
    if (!host) { console.log('This server has no code host set up: an Admin lists what each person reads (wisdom server team).'); return; }
    console.log(connected.map(r => `${r.name}  ${r.repo}${r.reads ? '' : '  (you cannot read it)'}`).join('\n') || 'No repository you can read is connected.');
    if (available) console.log(`\nCan be connected:\n${available.map(n => `  ${n}`).join('\n') || `  none: install the ${host} App on more repositories`}`);
    return;
  }
  if (action === 'connect') {
    const r = await server.post<ConnectedRepository>('/v1/connections', { name: name ?? originHere() });
    console.log(`Connected ${r.name} (${r.repo}). Whoever can read it there can read its sessions here.`);
    return;
  }
  if (action === 'disconnect' && name) {
    const { connected } = await server.get<Connections>('/v1/connections');
    const r = connected.find(x => x.name.toLowerCase() === name.toLowerCase() || x.repo === name);
    if (!r) throw new Error(`${name} is not connected.`);
    if (!await sure(`This disconnects ${r.name}: nobody reads its sessions, except their owners, until it is connected again. Nothing is deleted.`, values.yes)) return;
    await server.delete(`/v1/connections/${encodeURIComponent(r.repo)}`);
    console.log(`Disconnected ${r.name}.`);
    return;
  }
  throw new Error('Use: wisdom server repo [connect [<owner>/<name>] | disconnect <owner>/<name>]');
}
