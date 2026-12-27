// wisdom server …: the commands this package adds to Wisdom, built only on Wisdom's public CLI (`wisdom
// share`, `wisdom import`, `wisdom team fetch`) and the Wisdom server's API. Wisdom hands over
// everything typed after `server`, prints what is thrown, and exits with what `run` returns.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import type { CommitSession, DecisionSession, Group, Me, SentOne, Session, SessionWithHistory, SharedOne, UnsharedOne } from '../server/src/api.d.ts';
import { client, type Server } from './client.ts';
import type { Call } from './command.ts';
import { readTeamFile, serverFor, topLevel } from './config.ts';
import { installSkills, refreshSkills } from './skills.ts';
import { pulled, refreshHook, setSync, syncState } from './sync.ts';
import { handoff, HANDOFF_HELP } from './handoff.ts';
import { login, logout } from './login.ts';
import { branch, branches, commits, COMMITS_HELP, prIntent, pull, pulls } from './commits.ts';
import { repo, REPO_HELP } from './repo.ts';
import { wisdom } from './wisdom.ts';
import { team, TEAM_HELP } from './team.ts';
import { ci, CI_HELP } from './ci.ts';
import { failures, FAILURES_HELP } from './failures.ts';
import { push, PUSH_HELP, status } from './push.ts';
import { glance, open, READ_HELP } from './read.ts';
import { links, search, SEARCH_HELP } from './search.ts';
import { decision, decisions, DECISION_HELP } from './decision.ts';
import { folderIn, syncFolder, type Place } from './decision-folder.ts';
import { ownId, ownIds, readableId } from './session-id.ts';

const HELP = `wisdom server <command>: the team's Wisdom server, from this laptop

  Any of them takes --cwd <folder>: run it as if started there (files you name are found there too)

  login <server-url> [--with-token]       Sign in to the company's Wisdom server, in the browser
                                          (--with-token: paste one, or pipe it in)
  logout [<server-url>]                   Sign this laptop out
  whoami                                  Who you are signed in as, and where
  setup [--yes | --no]                    In a repository: check the team file, choose whether the
                                          team's data comes after each pull, and give its coding
                                          agents this package's skills, which every
                                          command keeps up to date from then on
  sync [on | off]                         That choice, later (no argument: say which)

${READ_HELP}

${PUSH_HELP}
  share <session>... --with <name>[,<name>]
                                          Let these people read them
  unshare <session>... --with <name>[,<name>]
                                          Several at once: name them, or take all of a group or a
                                          tag with --group <g> | --ungrouped | --tag <t>
  copy <session>... --to <name>[,<name>] [--turn <n>] [--yes]
                                          Give them a copy of their own, up to a turn (the last one
                                          unless you say; what came after is not in it). For good:
                                          nobody can take it back. Also --group, --ungrouped, --tag
  clone <session> | <owner>/<session>     Carry on here, as a new session, one that was copied to
                                          you or shared with you: wisdom import, then wisdom clone
  name <session> [<text> | --reset]       Its name (--reset: the first request again); no text: print it
  tag <session> [--add a,b] [--remove a,b] [--set a,b]
                                          Its tags; no option: print them
  intent <session> [--file <path|-> | --clear]
                                          The session's intent (the session-intent skill drafts
                                          one); no option: print it
  delete <session> [--yes]                Take it off the server
  teammates [--all] [--json]              Who can read this repository, so you can share with them
  sessions [--group <g> | --ungrouped] [--tag <t>] [--shared] [--json]
                                          Yours on the server (or those shared with you)
  sessions --in-commits [--search <text>] [--json]
                                          Yours that went with commits, read-only; the search looks
                                          in names, first requests, commits and projects
  sessions --in-decisions [--search <text>] [--json]
                                          Yours that decisions and open proposals cite
  get <owner>/<session> [--version <n>]   Bring one here, to read with plain wisdom: faster, and offline

  Groups: yours alone, to organize your own sessions; nobody else sees them
  groups [--json]                         Your groups, with how many sessions each holds
  group create <name> [--about <text>]
  group edit <name> [--to <new name>] [--about <text>]
  group delete <name> [--yes]             The group goes; its sessions stay, ungrouped
  file <session> (--group <g> | --none)   Put a session under a group (one at most), or under none

${HANDOFF_HELP}

${COMMITS_HELP}

${SEARCH_HELP}

${DECISION_HELP}

${REPO_HELP}

${TEAM_HELP}

${CI_HELP}

${FAILURES_HELP}

Deleting, removing or accepting asks first. Where nobody can answer (a coding agent, a script) it needs --yes.`;

function repository() {
  const project = topLevel();
  const team = readTeamFile(project);
  if (!team?.repoId) throw new Error('This repository is not in Wisdom team mode (no wisdom-team.yaml with a repoId). Run wisdom connect first.');
  return { project, team };
}

/** The server for the repository here, or, outside one, the only server this laptop signed in to. */
function api(): Server {
  let team: { server?: string } = {};
  try { team = readTeamFile(topLevel()) ?? {}; } catch {}
  return client(serverFor(team));
}

/** The decisions folder of the repository here; undefined where the team file names none. */
function decisionsFolder(): Place | undefined {
  let here: ReturnType<typeof repository>;
  try { here = repository(); } catch { return undefined; }
  const dir = folderIn(here.project, here.team);
  return dir ? { server: api(), project: here.project, repo: here.team.repoId!, dir } : undefined;
}

const list = (value: string | undefined) => String(value ?? '').split(',').map(s => s.trim()).filter(Boolean);

/** The signed-in person's groups. */
async function myGroups(server: Server) { return (await server.get<{ groups: Group[] }>('/v1/groups')).groups; }

/** A group named by the person (case aside), or by its id. */
function groupId(mine: Group[], name: string | undefined): string {
  const g = mine.find(x => x.id === name) ?? mine.find(x => x.name.toLowerCase() === String(name).trim().toLowerCase());
  if (!g) throw new Error(`You have no group called ${name}.${mine.length ? ` Your groups: ${mine.map(x => x.name).join(', ')}.` : ' Make one with: wisdom server group create <name>'}`);
  return g.id;
}

/** The whole ids of the sessions named, or of all in a group or with a tag. */
async function chosenIds(server: Server, typed: string[], { group, ungrouped, tag }: { group?: string; ungrouped?: boolean; tag?: string }): Promise<string[]> {
  if (group && ungrouped) throw new Error('--group and --ungrouped exclude each other.');
  if (typed.length) return ownIds(server, typed);
  const query = new URLSearchParams({ ...(tag ? { tag } : {}), ...(group ? { group: groupId(await myGroups(server), group) } : ungrouped ? { group: 'none' } : {}) });
  const ids = (await server.get<{ sessions: Session[] }>(`/v1/sessions?${query}`)).sessions.map(s => s.id);
  if (!ids.length) throw new Error('None of your sessions match. Nothing was done.');
  return ids;
}

/** One of the person's own sessions, as the server has it. */
async function own(server: Server, id: string): Promise<SessionWithHistory> {
  const me = await server.get<Me>('/v1/me');
  return server.get(`/v1/sessions/${encodeURIComponent(me.name)}/${encodeURIComponent(await ownId(server, id))}`);
}

async function ask(question: string): Promise<string | undefined> {
  if (!process.stdin.isTTY) return undefined;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim().toLowerCase(); } finally { rl.close(); }
}

/** The token, typed or pasted without showing it, or piped in. Never needed on the command line. */
async function askToken(url: string): Promise<string> {
  if (!process.stdin.isTTY) {
    // Waited for: on Linux, reading a pipe at once fails when the token is not in it yet.
    let given = '';
    for await (const part of process.stdin.setEncoding('utf8')) given += part;
    return given.trim();
  }
  process.stdout.write(`Token for ${url} (an Admin gives you one): `);
  const rl = readline.createInterface({ input: process.stdin, output: new Writable({ write: (chunk, encoding, done) => done() }), terminal: true });
  try { return (await rl.question('')).trim(); } finally { rl.close(); console.log(); }
}

/** Before something that cannot be undone: a person answers, or whoever runs this says --yes. */
async function sure(what: string, yes: boolean | undefined, flag = '--yes'): Promise<boolean> {
  if (yes) return true;
  const answer = await ask(`${what} Go on? [y/N] `);
  if (answer === undefined) throw new Error(`${what} Nothing was done. Ask the person first; once they agree, run it again with ${flag}.`);
  if (/^y(es)?$/.test(answer)) return true;
  console.log('Nothing was done.');
  return false;
}

/** Runs one command, given what was typed after `wisdom server`; returns the exit code. */
export async function run(args: string[]): Promise<number> {
  let exitCode = 0;
  const { values, positionals } = parsed(() => parseArgs({
    args,
    allowPositionals: true,
    options: {
      token: { type: 'string' }, 'with-token': { type: 'boolean' }, github: { type: 'string' }, repo: { type: 'string' }, branch: { type: 'string' }, state: { type: 'string' }, search: { type: 'string' }, page: { type: 'string' }, per: { type: 'string' }, session: { type: 'string' }, turn: { type: 'string' }, yes: { type: 'boolean' }, no: { type: 'boolean' },
      name: { type: 'string' }, with: { type: 'string' }, shared: { type: 'boolean' }, 'in-commits': { type: 'boolean' }, 'in-decisions': { type: 'boolean' }, all: { type: 'boolean' }, private: { type: 'boolean' }, pulls: { type: 'boolean' }, time: { type: 'boolean' }, note: { type: 'string' }, into: { type: 'string' }, admin: { type: 'boolean' }, member: { type: 'boolean' }, repos: { type: 'string' },
      group: { type: 'string' }, ungrouped: { type: 'boolean' }, none: { type: 'boolean' }, tag: { type: 'string' },
      add: { type: 'string' }, remove: { type: 'string' }, set: { type: 'string' }, reset: { type: 'boolean' },
      to: { type: 'string' }, about: { type: 'string' }, json: { type: 'boolean' },
      version: { type: 'string' }, file: { type: 'string' }, clear: { type: 'boolean' }, redact: { type: 'boolean' }, 'keep-secrets': { type: 'boolean' }, changed: { type: 'boolean' }, replace: { type: 'boolean' },
      in: { type: 'string' }, since: { type: 'string' }, until: { type: 'string' }, by: { type: 'string' }, level: { type: 'string' }, failed: { type: 'boolean' }, unexplained: { type: 'boolean' },
      folder: { type: 'string' }, open: { type: 'string', multiple: true }, waiting: { type: 'boolean' }, check: { type: 'boolean' }, owners: { type: 'string' }, replaces: { type: 'string', multiple: true }, 'relies-on': { type: 'string', multiple: true }, 'conflicts-with': { type: 'string', multiple: true }, unrelated: { type: 'string', multiple: true },
      capture: { type: 'string' }, from: { type: 'string' }, at: { type: 'string' }, filter: { type: 'string', multiple: true }, raw: { type: 'boolean' }, commit: { type: 'string' },
      cwd: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  }));
  const [command, arg, third] = positionals;

  if (!command || values.help) { console.log(command === 'decision' || command === 'decisions' ? DECISION_HELP : HELP); return exitCode; }
  if (values.cwd !== undefined) try { process.chdir(values.cwd); } catch { throw new Error(`No such folder: ${values.cwd}`); }

  // Beside the answer, not in it. Failing at this is not failing at what was asked.
  if (command !== 'setup') try {
    // Not where the hook of an earlier version calls: that does not show that `wisdom server` is there.
    if (command !== 'pulled') refreshHook(process.cwd());
    const updated = refreshSkills(process.cwd());
    if (updated.length) console.error(`This project's skills were from another version of this package and are updated: ${updated.join(', ')}. If you have read one of them, read it again.`);
  } catch {}

  if (command === 'login') {
    await login(arg, values, askToken);
    return exitCode;
  }

  if (command === 'logout') {
    await logout(arg ?? api().url);
    return exitCode;
  }

  if (command === 'whoami') {
    const server = api(), me = await server.get<Me>('/v1/me');
    if (values.json) console.log(JSON.stringify({ server: server.url, ...me }, null, 2));
    else console.log(`${me.name}${me.admin ? ' (Admin)' : ''} on ${server.url}${me.github ? `, ${me.host ?? 'GitHub'} account ${me.github.login}` : me.host ? `\nConnect your ${me.host} account to read the team's repositories: sign in at ${server.url}` : ''}${me.leaving ? '\nYou are leaving: hand off your work, and delete what nobody needs.' : ''}${me.handoffsWaiting ? `\nHandoffs waiting for your answer: ${me.handoffsWaiting}` : ''}${me.decisionsWaiting ? `\nDecisions waiting for you: ${me.decisionsWaiting} (wisdom server decisions --waiting --all)` : ''}`);
    return exitCode;
  }

  const here = (otherwise: string) => () => { try { return repository().team.repoId!; } catch { throw new Error(otherwise); } };
  if (command === 'team') {
    await team({ args: positionals.slice(1), values, server: api(), sure, here: here('Say what they can read: --repos <id>[,<id>] or --repos all (or run this in a repository in Wisdom team mode).') });
    return exitCode;
  }
  const projectWork: Record<string, (call: Omit<Call, 'sure'>) => Promise<void>> = { commits, pulls, pull, 'pr-intent': prIntent, branches, branch, search, links };
  if (Object.hasOwn(projectWork, command)) {
    await projectWork[command]({ args: positionals.slice(1), values, server: api(), read: file => fs.readFileSync(file === '-' ? 0 : file, 'utf8'), here: here('Say which project: --repo <owner>/<name> (or run this in a repository in Wisdom team mode).') });
    return exitCode;
  }
  if (command === 'decision' || command === 'decisions') {
    const call = { args: positionals.slice(1), values, server: api(), sure, read: (file: string) => fs.readFileSync(file === '-' ? 0 : file, 'utf8'), here: here('Say which project: --repo <owner>/<name> (or run this in a repository in Wisdom team mode).') };
    if (command === 'decision') await decision(call); else await decisions(call, decisionsFolder);
    // What was just read or changed is soon in the folder too. The command itself is done, so this says nothing.
    if (!['sync', 'status', 'restore', 'draft'].includes(arg)) try { const place = decisionsFolder(); if (place) await syncFolder(place, { quiet: true }); } catch {}
    return exitCode;
  }
  if (command === 'ci') {
    await ci({ args: positionals.slice(1), values, server: api(), sure, here: here('Say which repository: --repo <owner>/<name> (or run this in a repository in Wisdom team mode).') });
    return exitCode;
  }
  if (command === 'failures') { await failures({ values, server: api() }); return exitCode; }
  if (command === 'repo') { await repo({ args: positionals.slice(1), values, server: api(), sure }); return exitCode; }
  if (command === 'handoff') {
    await handoff({ args: positionals.slice(1), values, server: api(), sure, here: here('--all means one project\'s sessions: say which with --repo <owner>/<name>, run it in a repository in Wisdom team mode, or name the sessions.') });
    return exitCode;
  }
  if (command === 'glance' || command === 'open') {
    await (command === 'glance' ? glance : open)({ args: positionals.slice(1), values, server: api(), here: here('Say which project: --repo <owner>/<name> (or run this in a repository in Wisdom team mode).') });
    return exitCode;
  }

  if (command === 'teammates') {
    const { teammates } = await api().get<{ teammates: string[] }>(`/v1/teammates${values.all ? '' : `?repo=${encodeURIComponent(repository().team.repoId!)}`}`);
    console.log(values.json ? JSON.stringify(teammates, null, 2) : teammates.join('\n') || 'Nobody else.');
    return exitCode;
  }

  if (command === 'setup') {
    const { project, team } = repository();
    if (team.store !== 'wisdom-server') console.log('Note: wisdom-team.yaml does not say store: wisdom-server, so Wisdom still keeps the team\'s data in git. Add that line (and server: <url>) to use the server.');
    let on = values.yes ? true : values.no ? false : undefined;
    if (on === undefined) {
      const answer = await ask('Bring the team\'s Wisdom data from the server automatically after each pull? (recommended) [Y/n] ');
      on = answer === undefined ? true : !answer.startsWith('n');
    }
    setSync(project, on);
    for (const where of installSkills(project)) console.log(`Skill ${where}`);
    const place = decisionsFolder();
    if (place) try { await decisions({ args: ['sync'], values, server: place.server, sure, read: () => '', here: () => place.repo }, () => place); } catch (error) { console.log(`The decisions folder was not updated: ${(error as Error).message}`); }
    console.log(on ? 'After each pull or fetch, the team\'s Wisdom data comes from the server in the background (log: .wisdom/enterprise-sync.log).' : 'Nothing comes after a pull; bring it with: wisdom team fetch. Change this with: wisdom server sync on');
    return exitCode;
  }

  if (command === 'sync') {
    const { project } = repository();
    if (arg === 'on' || arg === 'off') {
      const changed = setSync(project, arg === 'on');
      console.log(`${changed ? 'Now' : 'Already'} ${arg}: ${arg === 'on' ? 'the team\'s Wisdom data comes after each pull.' : 'nothing comes after a pull.'}`);
    } else {
      const state = syncState(project);
      console.log(state === 'other' ? 'Off: another tool has the reference-transaction hook here.' : `Sync after pull is ${state}.`);
    }
    return exitCode;
  }

  if (command === 'pulled') {
    const project = topLevel();
    pulled(project);
    let said: string;
    try {
      const place = decisionsFolder();
      if (!place) return exitCode;
      const s = await syncFolder(place, { quiet: true });
      said = s.skipped === 'tracked' ? 'left alone, since git tracks it: wisdom server decisions sync' : `${s.written.length} written, ${s.removed.length} taken away, ${s.left.length} left as edited`;
    } catch (error) { said = `not updated: ${(error as Error).message}`; }
    fs.appendFileSync(path.join(project, '.wisdom', 'enterprise-sync.log'), `${new Date().toISOString()} decisions folder: ${said}\n`);
    return exitCode;
  }

  if (command === 'push' || command === 'status') {
    const call = { args: positionals.slice(1), values, server: api(), repo: repository().team.repoId! };
    await (command === 'push' ? push(call) : status(call));
    return exitCode;
  }

  if (command === 'copy') {
    const typed = positionals.slice(1), chosen = !!(values.group || values.ungrouped || values.tag);
    if (!values.to || !typed.length === !chosen) throw new Error('Use: wisdom server copy <session>... --to <name>[,<name>] [--turn <n>] (or, in place of sessions, --group <g>, --ungrouped or --tag <t>)');
    const server = api(), ids = await chosenIds(server, typed, values);
    const turn = values.turn === undefined ? undefined : Number(values.turn.replace(/^t/, ''));
    if (turn !== undefined && ids.length > 1) throw new Error('--turn is of one session: send that one by itself.');
    if (!await sure(`This gives ${list(values.to).join(', ')} a copy of ${ids.length === 1 ? ids[0] : `${ids.length} sessions (${ids.join(', ')})`}, up to ${turn ? `t${turn}` : 'the last turn'}, theirs for good: it cannot be taken back.`, values.yes)) return exitCode;
    const { sessions } = await server.post<{ sessions: SentOne[] }>('/v1/sessions/copy', { sessions: ids, to: list(values.to), ...(turn !== undefined ? { turn } : {}) });
    for (const s of sessions) console.log(`${s.id}  ${s.name}: ${[s.to.length ? `sent to ${s.to.join(', ')}, up to t${s.turn}` : 'not sent', s.already.length && `${s.already.join(', ')} already has this copy`, s.cannot.length && `${s.cannot.join(', ')} cannot read its repository`].filter(Boolean).join('; ')}.`);
    return exitCode;
  }

  if (command === 'share' || command === 'unshare') {
    const typed = positionals.slice(1), chosen = !!(values.group || values.ungrouped || values.tag);
    if (!values.with || !typed.length === !chosen) throw new Error(`Use: wisdom server ${command} <session>... --with <name>[,<name>] (or, in place of sessions, --group <g>, --ungrouped or --tag <t>)`);
    const server = api();
    if (chosen || typed.length > 1) {
      const ids = await chosenIds(server, typed, values);
      const { sessions } = await server.post<{ sessions: (SharedOne | UnsharedOne)[] }>(`/v1/sessions/${command}`, { sessions: ids, with: list(values.with) });
      for (const s of sessions) {
        const said = 'with' in s ? `${s.with.length ? `shared with ${s.with.join(', ')}` : s.cannot.length ? 'not shared' : 'they had it already'}${s.cannot.length ? `; ${s.cannot.join(', ')} cannot read its repository` : ''}` : s.without.length ? `${s.without.join(', ')} can no longer read it` : 'they did not have it';
        console.log(`${s.id}  ${s.name}: ${said}.`);
      }
      return exitCode;
    }
    const s = await server.post<Session>(`/v1/sessions/${encodeURIComponent(await ownId(server, arg))}/${command}`, { with: list(values.with) });
    console.log(`${s.id}: shared with ${s.sharedWith.join(', ') || 'nobody'}.`);
    return exitCode;
  }

  if (command === 'intent') {
    if (!arg) throw new Error('Use: wisdom server intent <session> [--file <path|-> | --clear]');
    const server = api();
    if (!values.file && !values.clear) {
      const s = await own(server, arg);
      console.log(s.intent?.text ?? `${s.id} has no intent.`);
      return exitCode;
    }
    const text = values.clear ? '' : fs.readFileSync(values.file === '-' ? 0 : values.file!, 'utf8');
    const s = await server.patch<Session>(`/v1/sessions/${encodeURIComponent(await ownId(server, arg))}`, { intent: text });
    console.log(s.intent ? `Intent set for ${s.id}.` : `${s.id} has no intent now.`);
    return exitCode;
  }

  if (command === 'delete') {
    if (!arg) throw new Error('Use: wisdom server delete <session> [--yes]');
    const server = api(), s = await own(server, arg);
    const cites = (await server.get<{ sessions: DecisionSession[] }>('/v1/sessions?scope=decisions')).sessions.find(x => x.id === s.id), rest = [...new Set(cites?.decisions.map(d => d.proposal ? `P-${d.proposal}` : `D-${d.number}`))];
    if (!await sure(`This deletes "${s.name}" (${s.id}) from the server, all ${s.versions} version${s.versions === 1 ? '' : 's'}${s.sharedWith.length ? `, also for ${s.sharedWith.join(', ')}` : ''}.${rest.length ? ` ${rest.join(', ')} cite${rest.length > 1 ? '' : 's'} it: what is decided stays, and nobody can open the source any more.` : ''}`, values.yes)) return exitCode;
    const { deleted } = await server.delete<{ deleted: string }>(`/v1/sessions/${encodeURIComponent(s.id)}`);
    console.log(`Deleted ${deleted} from the server.`);
    return exitCode;
  }

  if (command === 'sessions' && values['in-commits']) {
    if (values.shared || values.group || values.ungrouped || values.tag) throw new Error('--in-commits lists what went with your commits: it has no groups, tags or shares.');
    const all = (await api().get<{ sessions: CommitSession[] }>('/v1/sessions?scope=commits')).sessions, wanted = values.search?.trim().toLowerCase();
    const found = all.filter(s => !wanted || [s.name, s.recorded.firstRequest, s.id, s.repoName, ...s.commits.flatMap(c => [c.subject, c.sha, ...c.became ?? []])].some(v => v?.toLowerCase().includes(wanted)));
    if (values.json) { console.log(JSON.stringify(found, null, 2)); return exitCode; }
    if (!found.length) { console.log(all.length ? 'None of your sessions in commits match.' : 'None of your sessions went with a commit yet.'); return exitCode; }
    for (const s of found) console.log(`${s.id}  ${s.repoName}  ${s.pushedAt?.slice(0, 16) ?? ''}  ${s.name}${s.commits.length ? `  ${s.commits.map(c => `t${c.turn}:${(c.became?.[0] ?? c.sha).slice(0, 7)}`).join(' ')}` : ''}`);
    console.log('Read one: wisdom server glance <session>');
    return exitCode;
  }

  if (command === 'sessions' && values['in-decisions']) {
    if (values.shared || values.group || values.ungrouped || values.tag) throw new Error('--in-decisions lists what decisions cite: it takes no groups, tags or shares.');
    const all = (await api().get<{ sessions: DecisionSession[] }>('/v1/sessions?scope=decisions')).sessions, wanted = values.search?.trim().toLowerCase();
    const found = all.filter(s => !wanted || [s.name, s.recorded.firstRequest, s.id, s.repoName, ...s.decisions.flatMap(d => [d.title, `D-${d.number}`, d.repoName])].some(v => v?.toLowerCase().includes(wanted)));
    if (values.json) { console.log(JSON.stringify(found, null, 2)); return exitCode; }
    if (!found.length) { console.log(all.length ? 'None of your sessions in decisions match.' : 'No decision cites a session of yours yet.'); return exitCode; }
    for (const s of found) console.log(`${s.id}  ${s.repoName ?? ''}  ${s.at?.slice(0, 16) ?? ''}  ${s.name}${s.opened ? `  open to the project up to t${s.opened.turn}` : ''}\n${s.decisions.map(d => `    ${d.proposal ? `P-${d.proposal} (proposed, D-${d.number})` : `D-${d.number}`}  ${d.title}  ${d.turns.map(t => `t${t}`).join(', ')}`).join('\n')}`);
    return exitCode;
  }

  if (command === 'sessions') {
    if (values.search) throw new Error('--search goes with --in-commits or --in-decisions.');
    const server = api();
    if (values.shared && (values.group || values.ungrouped)) throw new Error('Groups are yours alone: --group and --ungrouped list your own sessions, not shared ones.');
    const mine = values.shared ? [] : await myGroups(server);
    const query = new URLSearchParams({ scope: values.shared ? 'shared' : 'mine' });
    if (values.tag) query.set('tag', values.tag);
    if (values.group) query.set('group', groupId(mine, values.group));
    if (values.ungrouped) query.set('group', 'none');
    const { sessions } = await server.get<{ sessions: Session[] }>(`/v1/sessions?${query}`);
    const groupName = (id: string) => mine.find(g => g.id === id)?.name;
    if (values.json) { console.log(JSON.stringify(sessions.map(s => ({ ...s, ...('group' in s ? { group: s.group && { id: s.group, name: groupName(s.group) } } : {}) })), null, 2)); return exitCode; }
    if (!sessions.length) { console.log(values.shared ? 'Nothing is shared with you that matches.' : values.group || values.ungrouped || values.tag ? 'None of your sessions match.' : 'You have no sessions on the server.'); return exitCode; }
    for (const s of sessions) {
      const extra = [s.recordedBy && s.recordedBy !== s.owner && `recorded by ${s.recordedBy}`, s.group && `[${groupName(s.group)}]`, s.tags.length && s.tags.map(x => `#${x}`).join(' '), s.sharedWith.length && `shared with ${s.sharedWith.join(', ')}`].filter(Boolean).join('  ');
      console.log(`${s.owner}/${s.id}  v${s.versions}  ${s.latest?.at?.slice(0, 16) ?? ''}  ${s.name}${extra ? '  ' + extra : ''}`);
    }
    return exitCode;
  }

  if (command === 'groups') {
    const mine = await myGroups(api());
    if (values.json) { console.log(JSON.stringify(mine, null, 2)); return exitCode; }
    if (!mine.length) { console.log('You have no groups. Make one with: wisdom server group create <name>'); return exitCode; }
    for (const g of mine) console.log(`${g.name}  ${g.sessions} session${g.sessions === 1 ? '' : 's'}${g.about ? `  ${g.about}` : ''}`);
    return exitCode;
  }

  if (command === 'group') {
    const server = api();
    if (arg === 'create' && third) {
      const g = await server.post<Group>('/v1/groups', { name: third, ...(values.about !== undefined ? { about: values.about } : {}) });
      console.log(`Group ${g.name} made. File a session in it with: wisdom server file <session> --group "${g.name}"`);
      return exitCode;
    }
    if (arg === 'edit' && third) {
      if (values.to === undefined && values.about === undefined) throw new Error('Use: wisdom server group edit <name> [--to <new name>] [--about <text>]');
      const g = await server.patch<Group>(`/v1/groups/${groupId(await myGroups(server), third)}`, { ...(values.to !== undefined ? { name: values.to } : {}), ...(values.about !== undefined ? { about: values.about } : {}) });
      console.log(`Group ${g.name}${g.about ? `: ${g.about}` : ''}.`);
      return exitCode;
    }
    if (arg === 'delete' && third) {
      const mine = await myGroups(server), id = groupId(mine, third), g = mine.find(x => x.id === id)!;
      if (!await sure(`This deletes your group ${g.name}; its ${g.sessions} session${g.sessions === 1 ? ' stays' : 's stay'}, ungrouped.`, values.yes)) return exitCode;
      await server.delete(`/v1/groups/${id}`);
      console.log(`Group ${g.name} deleted. Its ${g.sessions} session${g.sessions === 1 ? ' is' : 's are'} still there, ungrouped.`);
      return exitCode;
    }
    throw new Error('Use: wisdom server group create|edit|delete <name> (see wisdom server --help)');
  }

  if (command === 'file') {
    if (!arg || (!values.group && !values.none)) throw new Error('Use: wisdom server file <session> (--group <name> | --none)');
    const server = api();
    const mine = await myGroups(server);
    const s = await server.patch<Session>(`/v1/sessions/${encodeURIComponent(await ownId(server, arg))}`, { group: values.none ? null : groupId(mine, values.group) });
    console.log(s.group ? `${s.id} is in ${mine.find(g => g.id === s.group)!.name}.` : `${s.id} is in no group.`);
    return exitCode;
  }

  if (command === 'name') {
    if (!arg) throw new Error('Use: wisdom server name <session> [<text> | --reset]');
    const server = api();
    if (!third && !values.reset) { console.log((await own(server, arg)).name); return exitCode; }
    const s = await server.patch<Session>(`/v1/sessions/${encodeURIComponent(await ownId(server, arg))}`, { name: values.reset ? '' : third });
    console.log(`${s.id} is named: ${s.name}${s.named ? '' : ' (its first request)'}`);
    return exitCode;
  }

  if (command === 'tag') {
    if (!arg) throw new Error('Use: wisdom server tag <session> [--add a,b] [--remove a,b] [--set a,b]');
    const server = api();
    const s = await own(server, arg);
    if (values.add === undefined && values.remove === undefined && values.set === undefined) { console.log(s.tags.join(', ') || `${s.id} has no tags.`); return exitCode; }
    const drop = new Set(list(values.remove).map(x => x.toLowerCase()));
    const tags = [...(values.set !== undefined ? list(values.set) : s.tags), ...list(values.add)].filter(x => !drop.has(x.toLowerCase()));
    const next = await server.patch<Session>(`/v1/sessions/${encodeURIComponent(s.id)}`, { tags });
    console.log(`${next.id}: ${next.tags.join(', ') || 'no tags'}`);
    return exitCode;
  }

  if (command === 'get' || command === 'clone') {
    if (!arg) throw new Error(`Use: wisdom server ${command} <owner>/<session>${command === 'get' ? ' [--version <n>]' : ', or a session of yours'}`);
    const server = api(), which = await readableId(server, arg) ?? (command === 'clone' ? { owner: (await server.get<Me>('/v1/me')).name, id: await ownId(server, arg) } : undefined);
    if (!which) throw new Error('Use: wisdom server get <owner>/<session> [--version <n>]');
    const bytes = await server.get<Buffer>(`/v1/sessions/${encodeURIComponent(which.owner)}/${encodeURIComponent(which.id)}/file${values.version ? `?version=${Number(values.version)}` : ''}`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wisdom-enterprise-'));
    const file = path.join(dir, `${which.id.slice(0, 8)}.wisdom-share`);
    try {
      fs.writeFileSync(file, bytes);
      const imported = wisdom(['import', file], { stdio: command === 'clone' ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
      exitCode = imported.status ?? 1;
      if (command === 'clone' && !imported.status) {
        // `wisdom import` names what it brought first on its line: a share's id, or one's own session.
        const name = /^ {2}([A-Za-z0-9._-]+) {2}\S+ {2}/m.exec(imported.stdout)?.[1];
        if (!name) throw new Error(`wisdom import did not say what it brought:\n${imported.stdout}`);
        exitCode = wisdom(['clone', name], { stdio: 'inherit' }).status ?? 1;
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return exitCode;
  }

  throw new Error(`Unknown command: ${command}\n\n${HELP}`);
}

/** Node's own words for an unknown option talk of positional arguments. */
function parsed<T>(parse: () => T): T {
  try { return parse(); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_PARSE_ARGS_UNKNOWN_OPTION') throw error;
    throw new Error(`Unknown option ${/'([^']+)'/.exec((error as Error).message)?.[1] ?? ''}. Run: wisdom server --help`);
  }
}
