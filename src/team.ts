// wisdom server team …: the Team page's work from the command line. What a command may
// do is decided by the server, from who is signed in: only an Admin changes the team.
import fs from 'node:fs';
import path from 'node:path';
import type { AddedPerson, Departure, Me, NewToken, Person, Removal, Removed, TeamMember } from '../server/src/api.d.ts';
import type { Server } from './client.ts';
import type { Call } from './command.ts';
import { home } from './config.ts';

export const TEAM_HELP = `  Team: everyone sees who is on it; only Admins change it
  team [--json]                           Who is on the team
  team add <name> --github <username> [--admin] [--repos <id>[,<id>]]
                                          Adds a person, who then signs in with GitHub. They read
                                          what GitHub lets them read; --repos narrows that
                                          (a server without GitHub: no --github; --repos says what
                                          they read, default this repository; makes their token)
  team change <name> [--admin | --member] [--repos <id>[,<id>] | --repos all]
  team sign-out <name> [--yes]            Signs them out everywhere (a lost laptop)
  team token <name> [--yes]               A new token, for someone without a GitHub account here
  team leaving <name> [--no]              Marks them as leaving, so they can tidy up first
  team remove <name> --to <name>[,<repo id>:<name>] [--yes]
                                          Removes them; --to owns their sessions from then on
  team removed [--json]                   Who was removed, by whom, and who owns the work now`;

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/**
 * A token is shown only to a person at a terminal. Anywhere else (a coding agent, whose session is
 * recorded) it goes to a private file, and only the file is named.
 */
export function handOver({ what, file: name, token, next }: { what: string; file: string; token: string; next: (file?: string) => string }): void {
  if (process.stdout.isTTY) { console.log(`${what}, shown once: ${token}\n${next()}`); return; }
  const file = path.join(home(), 'tokens', `${name}.txt`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
  console.log(`${what} is in ${file}.\n${next(file)}`);
}
const toPerson = ({ name, token }: NewToken, server: Server) => handOver({ what: `The token for ${name}`, file: name, token,
  next: file => `${file ? `Give it to ${name} privately, then delete the file.\n` : ''}They sign in with: wisdom server login ${server.url} --with-token` });

export async function team({ args: [action, name], values, server, sure, here }: Omit<Call, 'read'>): Promise<void> {
  const at = `/v1/people/${encodeURIComponent(name ?? '')}`;
  const repos = () => values.repos === 'all' ? ['*'] : values.repos!.split(',').map(s => s.trim()).filter(Boolean);
  if (action && action !== 'removed' && !name) throw new Error(`Use: wisdom server team ${action} <name> (see wisdom server --help)`);

  if (!action) {
    const { team: people } = await server.get<{ team: TeamMember[] }>('/v1/team');
    if (values.json) { console.log(JSON.stringify(people, null, 2)); return; }
    for (const p of people) console.log([p.name, p.admin ? 'Admin' : 'Member', plural(p.sessions, 'session'), p.sharedWithYou && `${p.sharedWithYou} shared with you`, p.leaving && 'leaving', p.canRead ? `reads ${p.canRead.join(', ') || 'no connected repository'}` : p.repos && `reads ${p.repos.includes('*') ? 'every repository' : p.repos.join(', ') || 'no repository'}`].filter(Boolean).join('  '));
    return;
  }
  if (action === 'removed') {
    const { removed } = await server.get<{ removed: Removal[] }>('/v1/people/removed');
    if (values.json) { console.log(JSON.stringify(removed, null, 2)); return; }
    if (!removed.length) console.log('Nobody was removed.');
    for (const r of removed) console.log(`${r.at.slice(0, 10)}  ${r.name}, removed by ${r.by}  ${Object.entries(r.owners).map(([who, n]) => `${who} owns ${plural(n.sessions, 'session')} now (${n.unshared} not shared before)`).join(', ') || 'owned no sessions'}`);
    return;
  }
  if (action === 'add') {
    if (values.github) {
      const p = await server.post<AddedPerson>('/v1/people', { name, admin: !!values.admin, github: values.github, ...(values.repos ? { repos: repos() } : {}) });
      console.log(`Added ${p.name}, who signs in at ${server.url} as ${p.github!.login} on GitHub. They can read ${p.canRead.join(', ') || 'none of the connected repositories: check that this is the right account'}.`);
      return;
    }
    if ((await server.get<Me>('/v1/me')).host) throw new Error(`Say their GitHub username: wisdom server team add ${name} --github <username>`);
    const reads = values.repos ? repos() : [here()];
    toPerson(await server.post<NewToken>('/v1/people', { name, admin: !!values.admin, repos: reads }), server);
    return;
  }
  if (action === 'change') {
    if (values.admin && values.member) throw new Error('--admin or --member, not both.');
    if (!values.admin && !values.member && !values.repos) throw new Error('Use: wisdom server team change <name> [--admin | --member] [--repos <id>[,<id>] | --repos all]');
    const p = await server.patch<Person>(at, { ...(values.admin || values.member ? { admin: !!values.admin } : {}), ...(values.repos ? { repos: repos() } : {}) });
    console.log(`${p.name}: ${p.admin ? 'Admin' : 'Member'}, reads ${p.repos.includes('*') ? 'every repository' : p.repos.join(', ') || 'no repository'}.`);
    return;
  }
  if (action === 'sign-out') {
    if (!await sure(`This signs ${name} out everywhere. They can sign in again.`, values.yes)) return;
    await server.post(`${at}/sign-out`);
    console.log(`${name} is signed out everywhere.`);
    return;
  }
  if (action === 'token') {
    if (!await sure(`This signs ${name} out everywhere: their old tokens stop working.`, values.yes)) return;
    toPerson(await server.post<NewToken>(`${at}/token`), server);
    return;
  }
  if (action === 'leaving') {
    await server.patch(at, { leaving: !values.no });
    console.log(values.no ? `${name} is staying.` : `${name} is marked as leaving and keeps access until you remove them.`);
    return;
  }
  if (action === 'remove') {
    const { groups, ciTokens } = await server.get<Departure>(`${at}/departure`);
    const total = groups.reduce((n, g) => n + g.sessions, 0), unshared = groups.reduce((n, g) => n + g.unshared, 0);
    if (total && !values.to) {
      throw new Error([`${name} owns ${plural(total, 'session')} (${unshared} not shared with anyone). Say who owns them now with --to:`,
        ...groups.map(g => `  ${g.repo ?? 'no repository'}: ${plural(g.sessions, 'session')}; can go to ${g.canOwn.join(', ') || 'nobody yet: first let someone read this repository'}`)].join('\n'));
    }
    const to = String(values.to ?? '').split(',').map(s => s.trim()).filter(Boolean);
    if (!await sure(`This removes ${name}: they lose access at once${total ? `, and their ${plural(total, 'session')} (${unshared} not shared with anyone) go to ${to.join(', ')}` : ''}.${ciTokens.length ? ` The CI tokens they made stop working too (${ciTokens.join(', ')}): make new ones first.` : ''} The whole team sees it.`, values.yes)) return;
    const out = await server.delete<Removed>(`${at}?${new URLSearchParams(to.map(t => ['to', t] as [string, string]))}`);
    console.log(`Removed ${name}.${Object.entries(out.owners).map(([who, n]) => ` ${who} now owns ${plural(n.sessions, 'session')}.`).join('')}`);
    return;
  }
  throw new Error(`Unknown: team ${action} (see wisdom server --help)`);
}
