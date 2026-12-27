// wisdom server glance / open: a session on the server, in the words `wisdom glance` and `wisdom open` use
// for one here; and a commit, as `wisdom glance --commit` does. The server reads it with Wisdom's own reader and sends the text; nothing is
// brought here.
import type { Commit, FoundSession, ReadCommit, ReadSession } from '../server/src/api.d.ts';
import { ServerError, type Server } from './client.ts';
import type { Call, Values } from './command.ts';
import { printFiles, project } from './commits.ts';

export const READ_HELP = `  Reading: what wisdom glance and wisdom open print, of a session on the server, without bringing it
  here. A <session> is its id or how that begins, or <owner>/<id>; of several copies of one, the one
  with the most turns is read. In a repository with this server as its store, plain wisdom glance
  <session> and wisdom open ask it too, when the session is not on this laptop
  glance <session> [--version <n>]        What it is, its intent, its commits, and every turn, short
  glance --commit <sha> [--repo <owner>/<name>] [--json]
                                          A commit: which turns made each change, its sessions, its
                                          guide, its pull request; of a squash, the commits it came from
  open <position> --capture <session> [--filter <name>] [--raw] [--version <n>]
                                          One turn whole (t5), a call in it (t5/c2), a subagent (a1)
                                          A long reply ends with where it goes on: --from and --at`;

const HOW: Record<FoundSession['how'], (s: { owner: string; by?: string }) => string> = {
  own: () => 'yours', shared: s => `${s.owner}'s, shared with you`, commits: s => `sent with commits${s.by ? ` by ${s.by}` : ''}`, opened: s => `${s.owner}'s, open up to its last turn here, for a decision`,
};

/** The reply, under a line saying which copy it is; a glance's first page also says what the server keeps beside the session. */
export function shown({ text, session, others, intent, commits }: ReadSession, { first, glance }: { first: boolean; glance: boolean }): string {
  return [
    `from the Wisdom server: ${session.owner}/${session.id} (${HOW[session.how](session)}${session.version ? `, version ${session.version}` : ''})`,
    ...(first ? others.map(o => `also there: ${o.owner}/${o.id} (${HOW[o.how](o)}, ${o.turns} turn${o.turns === 1 ? '' : 's'})`) : []),
    ...(first && glance && commits.length ? [`commits, each after its last turn: ${commits.map(c => `t${c.turn} ${c.sha.slice(0, 7)}`).join(' · ')}`] : []),
    ...(first && glance && intent ? [`\n${intent}\n`] : []),
    text,
  ].join('\n');
}

const short = (sha: string) => sha.slice(0, 12);

/** What goes above the reply for a commit: what only the server or the code host knows. */
function aboveCommit(c: ReadCommit): string[] {
  const [subject, ...rest] = c.message?.split('\n') ?? [], body = rest.join('\n').trim();
  return [
    ...(c.author ? [`${c.author}, ${c.at ?? ''}: ${subject}`] : []),
    ...(body ? [`\n${body}\n`] : []),
    ...(c.pull ? [`Pull request #${c.pull.number} (${c.pull.state}): ${c.pull.title}`] : []),
    ...(c.merged ? [`A merge of ${c.merged.map(short).join(', ')}: glance at those${c.pull ? `, or at all of it: wisdom server pull ${c.pull.number}` : ''}`] : []),
    ...(c.became ? [`Later became ${c.became.map(short).join(', ')}`] : []),
    ...(c.newer ? ['Part of what is recorded was written by a newer Wisdom than this server can read, and is left out.'] : []),
    ...(c.unread.length ? [`Not opened to check the steps below, being damaged or too large together: ${c.unread.join(', ')}`] : []),
    ...(c.silent ? [`Without its pull request and author: ${c.silent}`] : []),
  ];
}

/** The numbers typed, checked. */
function numbers(values: Values, names: readonly ('from' | 'at' | 'version')[]): Record<string, string> {
  return Object.fromEntries(names.flatMap(name => {
    const n = values[name];
    if (n !== undefined && !/^[1-9]\d*$/.test(n)) throw new Error(`--${name} needs a whole number.`);
    return n === undefined ? [] : [[name, n]];
  }));
}

async function get<T>(server: Server, url: string, otherwise: string): Promise<T> {
  try { return await server.get<T>(url); }
  catch (error) {
    // What a server says that has no such call at all.
    if (error instanceof ServerError && error.status === 404 && error.message === 'not found') throw new Error(`The Wisdom server at ${server.url} is older than this command: an Admin has to update it. Until then: ${otherwise}`);
    throw error;
  }
}
function ask(server: Server, session: string, what: Record<string, string>, values: Values): Promise<ReadSession> {
  const query = new URLSearchParams({ session, ...what, ...numbers(values, ['from', 'at', 'version']) });
  for (const name of values.filter ?? []) query.append('filter', name);
  return get(server, `/v1/read?${query}`, 'wisdom server get <owner>/<session>, then wisdom glance');
}

type ReadCall = Pick<Call, 'args' | 'values' | 'server'>;

async function glanceCommit({ args, values, server, here }: ReadCall & Pick<Call, 'here'>): Promise<void> {
  const sha = values.commit!.toLowerCase();
  if (args.length || !/^[0-9a-f]{7,64}$/.test(sha)) throw new Error('Use: wisdom server glance --commit <sha> [--repo <owner>/<name>], with at least 7 characters of its hash');
  if (values.version || values.at) throw new Error('--version and --at go with a session, not with --commit.');
  const from = numbers(values, ['from']), at = `/v1/repos/${encodeURIComponent(await project(server, values.repo, here))}/commits/${sha}`;
  if (values.json) { console.log(JSON.stringify(await server.get<Commit>(at), null, 2)); return; }
  const c = await get<ReadCommit>(server, `${at}/glance?${new URLSearchParams(from)}`, `in a clone, wisdom glance --commit ${sha}`);
  console.log([`from the Wisdom server: commit ${short(c.sha)}`, ...(values.from ? [] : aboveCommit(c)), '', c.text].join('\n'));
  if (c.files && !values.from) { console.log(); printFiles({ files: c.files, recorded: c.files.some(f => f.turns.length), moreFiles: !!c.moreFiles }); }
}

export async function glance({ args, values, server, here }: ReadCall & Pick<Call, 'here'>): Promise<void> {
  const [session, more] = args;
  if (values.search) throw new Error('To search: wisdom server search <words>');
  if (values.capture || values.filter || values.raw) throw new Error('--capture, --filter and --raw go with open: wisdom server open t5 --capture <session>');
  if (values.commit !== undefined) return glanceCommit({ args, values, server, here });
  if (!session || more || session === 'latest') throw new Error('Use: wisdom server glance <session>. To list yours: wisdom server sessions');
  console.log(shown(await ask(server, session, { glance: '1' }, values), { first: !values.from, glance: true }));
}

export async function open({ args: [position, more], values, server }: ReadCall): Promise<void> {
  if (!position || more || !values.capture || values.capture === 'latest') throw new Error('Use: wisdom server open <position> --capture <session>, such as: wisdom server open t5 --capture 74387cab');
  console.log(shown(await ask(server, values.capture, { open: position, ...(values.raw ? { raw: '1' } : {}) }, values), { first: !values.from, glance: false }));
}
