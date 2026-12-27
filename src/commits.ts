// wisdom server commits / pulls / pull / branches / branch: a project's work, and the recorded work behind them, for a
// repository you may not have here. One commit is read by `wisdom server glance --commit` (read.ts).
import type { Branch, BranchPage, CommitInList, CommitPage, Connections, ExplainedFile, PullIntent, PullPage, PullWithIntent, SessionBehindBy } from '../server/src/api.d.ts';
import type { Server } from './client.ts';
import type { Call, Values } from './command.ts';

export const COMMITS_HELP = `  Projects: any connected repository you can read (wisdom server repo), --repo <owner>/<name>
  or the one you are in; add --json to any of these
  commits [--branch <b>] [--page <n>] [--per 10|25|50|100]
                                          Its commits, and how many sessions are behind each
                                          One of them: glance --commit <sha>
  pulls [--state open|merged|closed] [--page <n>] [--per 10|25|50|100]
                                          Its pull requests, and how many sessions are behind each
  pull <number>
                                          One pull request: its commits, files, turns and sessions
  pr-intent <number> [--file <path|-> | --clear]
                                          Its intent, citing its sessions (the pr-intent skill drafts
                                          one; its author or a reviewer sends it); no option: print it
  branches [--search <text>] [--page <n>] [--per 10|25|50|100]
                                          Its branches, last worked on first, compared with the main one
  branch <name>
                                          What a branch has that the main one does not yet`;

type ProjectCall = Omit<Call, 'sure'>;

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** The project's id: from --repo (its name or id), else the repository here. */
export async function project(server: Server, wanted: string | undefined, here: () => string): Promise<string> {
  if (!wanted) return here();
  const { connected } = await server.get<Connections>('/v1/connections');
  const found = connected.find(r => r.reads && (r.repo === wanted || r.name.toLowerCase() === wanted.toLowerCase()));
  if (!found) throw new Error(`No connected repository you can read is called ${wanted}. See: wisdom server repo`);
  return found.repo;
}

/** A session is read by its own name, whatever it is behind. */
function notSession(values: Values): void {
  if (values.session || values.turn) throw new Error(`Read a session with: wisdom server ${values.turn ? `open t${values.turn.replace(/^t/, '')} --capture` : 'glance'} ${values.session ?? '<session>'}`);
}
const behind = (x: { sessions: number; newer?: boolean }) => x.sessions ? `  [${plural(x.sessions, 'session')}]` : x.newer ? '  [recorded by a newer Wisdom]' : '';
const commitLine = (c: CommitInList) => `${c.sha.slice(0, 10)}  ${c.at?.slice(0, 10) ?? ''}  ${c.author}  ${c.subject}${behind(c)}`;
export function printFiles(x: { files: ExplainedFile[]; recorded: boolean; moreFiles: boolean }): void {
  for (const f of x.files) {
    const by = f.turns.map(t => `t${t.turn} ${t.session.slice(0, 8)}`).join(', ');
    console.log(`${f.status}  ${f.path}  +${f.added} -${f.removed}${by ? `  by ${by}` : ''}${x.recorded && f.unexplained ? `  (${f.unexplained} of ${f.pieces} changes not recorded)` : ''}`);
  }
  if (x.moreFiles) console.log('There are more files than are listed here: see the rest on the code host.');
}
function printSessions(x: { sessions: SessionBehindBy[] }): void {
  for (const s of x.sessions) console.log(`\nSession ${s.id}  ${s.harness ?? ''}${s.by ? `  ${s.by}` : ''}  ${s.lastPoint ? `last point t${s.lastPoint}` : 'no turn'}${s.here ? '' : '  (not on the server: not pushed, or deleted)'}`);
  if (x.sessions.some(s => s.here)) console.log('Read one: wisdom server glance <session>');
}

export async function commits({ values, server, here }: ProjectCall): Promise<void> {
  const at = `/v1/repos/${encodeURIComponent(await project(server, values.repo, here))}`;
  const query = new URLSearchParams({ page: values.page ?? 1 as unknown as string, per: values.per ?? 25 as unknown as string, ...(values.branch ? { branch: values.branch } : {}) });
  const found = await server.get<CommitPage>(`${at}/commits?${query}`);
  if (values.json) { console.log(JSON.stringify(found, null, 2)); return; }
  for (const c of found.commits) console.log(commitLine(c));
  console.log(`Page ${found.page} of ${found.pages}.`);
}

export async function pulls({ values, server, here }: ProjectCall): Promise<void> {
  const at = `/v1/repos/${encodeURIComponent(await project(server, values.repo, here))}`;
  const found = await server.get<PullPage>(`${at}/pulls?${new URLSearchParams({ state: values.state ?? 'open', page: values.page ?? 1 as unknown as string, per: values.per ?? 25 as unknown as string })}`);
  if (values.json) { console.log(JSON.stringify(found, null, 2)); return; }
  for (const p of found.pulls) console.log(`#${p.number}  ${p.at.slice(0, 10)}  ${p.author}  ${p.title}${p.draft ? '  (draft)' : ''}  ${plural(p.count, 'commit')}${p.checks ? `  checks ${p.checks}` : ''}${behind(p)}`);
  console.log(`Page ${found.page} of ${found.pages}. Open ${found.counts.open}, merged ${found.counts.merged}, closed ${found.counts.closed}.`);
}

export async function pull({ args: [which], values, server, here }: ProjectCall): Promise<void> {
  notSession(values);
  const number = /^#?([1-9]\d*)$/.exec(which ?? '')?.[1];
  if (!number) throw new Error('Use: wisdom server pull <number> [--repo <owner>/<name>]');
  const at = `/v1/repos/${encodeURIComponent(await project(server, values.repo, here))}`;
  const p = await server.get<PullWithIntent>(`${at}/pulls/${number}`);
  if (values.json) { console.log(JSON.stringify(p, null, 2)); return; }
  console.log(`#${p.number} ${p.title}\n${p.state}${p.draft ? ' (draft)' : ''}, ${p.author}, ${p.from} into ${p.into}\n${p.url}\n${p.body.trim() ? `\n${p.body.trim()}\n` : ''}`);
  if (p.intent) console.log(`Intent${intentNote(p.intent)}\n\n${p.intent.text}\n`);
  if (p.newer) console.log('Part of its record was written by a newer Wisdom than this server can read.');
  if (p.checks) console.log(`Checks: ${p.checks.map(c => `${c.name} ${c.state}`).join(', ')}`);
  if (!p.recorded) console.log('Wisdom has no record of how this pull request was made.');
  for (const c of p.commits) console.log(commitLine(c));
  console.log();
  printFiles(p);
  printSessions(p);
}

/** Who accepted it, at which commit, and whether the PR moved on since. */
const intentNote = (i: PullIntent) => ` (accepted by ${i.by}${i.head ? ` at ${i.head.slice(0, 7)}` : ''}${i.after ? `; ${plural(i.after, 'commit')} came after` : i.after === null ? '; the pull request no longer has that commit' : ''})`;

/** A pull request's intent: print it, or send one (its author or a reviewer), or remove it. */
export async function prIntent({ args: [which], values, server, here, read }: ProjectCall): Promise<void> {
  const number = /^#?([1-9]\d*)$/.exec(which ?? '')?.[1];
  if (!number) throw new Error('Use: wisdom server pr-intent <number> [--repo <owner>/<name>] [--file <path|-> | --clear]');
  const at = `/v1/repos/${encodeURIComponent(await project(server, values.repo, here))}/pulls/${number}`;
  if (!values.file && !values.clear) {
    const p = await server.get<PullWithIntent>(at);
    if (values.json) { console.log(JSON.stringify(p.intent, null, 2)); return; }
    console.log(p.intent ? `${p.intent.text}\n\n#${number}${intentNote(p.intent)}` : `#${number} has no intent.${p.mayAcceptIntent ? '' : ` Its author (${p.author}) or a reviewer sends one.`}`);
    return;
  }
  const { intent } = await server.putJson<{ intent: PullIntent | null }>(`${at}/intent`, { text: values.clear ? '' : read(values.file!) });
  console.log(intent ? `Intent set for #${number}.` : `#${number} has no intent now.`);
}

const apart = (b: { ahead?: number; behind?: number }) => b.ahead === undefined ? '' : `  ${b.ahead} ahead, ${b.behind} behind`;

export async function branches({ values, server, here }: ProjectCall): Promise<void> {
  const at = `/v1/repos/${encodeURIComponent(await project(server, values.repo, here))}`;
  const found = await server.get<BranchPage>(`${at}/branches?${new URLSearchParams({ search: values.search ?? '', page: values.page ?? 1 as unknown as string, per: values.per ?? 25 as unknown as string })}`);
  if (values.json) { console.log(JSON.stringify(found, null, 2)); return; }
  for (const b of found.branches) console.log(`${b.name}  ${b.at?.slice(0, 10) ?? ''}  ${b.author}${apart(b)}${b.pull ? `  #${b.pull.number} ${b.pull.state}` : ''}${behind(b)}`);
  console.log(`Page ${found.page} of ${found.pages}, ${found.total} besides ${found.main ?? 'the main one'}.`);
}

export async function branch({ args: [name], values, server, here }: ProjectCall): Promise<void> {
  notSession(values);
  if (!name) throw new Error('Use: wisdom server branch <name> [--repo <owner>/<name>]');
  const at = `/v1/repos/${encodeURIComponent(await project(server, values.repo, here))}`;
  const b = await server.get<Branch>(`${at}/branches/${encodeURIComponent(name)}`);
  if (values.json) { console.log(JSON.stringify(b, null, 2)); return; }
  console.log(`${b.name}\n${b.author}, ${b.at ?? ''}${apart(b)}, compared with ${b.main}`);
  if (b.pull) console.log(`Pull request #${b.pull.number} (${b.pull.state}): ${b.pull.title}`);
  if (!b.commits.length) { console.log(`Everything on it is on ${b.main} too.`); return; }
  if (b.newer) console.log('Part of its record was written by a newer Wisdom than this server can read.');
  if (!b.recorded) console.log('Wisdom has no record of how this branch was made.');
  console.log();
  for (const c of b.commits) console.log(commitLine(c));
  console.log();
  printFiles(b);
  printSessions(b);
}
