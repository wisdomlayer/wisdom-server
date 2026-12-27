// wisdom server handoff …: handing work to a new owner. The server decides who may do what.
import type { Handoff, HandoffItem, HandoffSummary, OfferedHandoff, Peek, SortedSessions } from '../server/src/api.d.ts';
import type { Call } from './command.ts';
import { project } from './commits.ts';
import { ownIds, pick } from './session-id.ts';

export const HANDOFF_HELP = `  Handoffs: give someone your work, every turn of it; only the two of you see a handoff
  handoff [--json]                        Yours: given and received
  handoff offer <session>... --to <name> [--name <text>] [--note <text>]
  handoff offer --all [--repo <owner>/<name>] [--private] --to <name>
                                          Offers sessions (--all: a whole project, every one of
                                          yours from that repository or the one here; those
                                          nobody else has seen only with --private)
  handoff show <id> [--pulls | --time] [--json]
                                          The work in it: by your sections, or while there are
                                          none by pull request, active ones first (--pulls);
                                          --time: oldest first
  handoff accept <id> [--yes]             They become yours
  handoff decline <id>, handoff withdraw <id>
  handoff sort <id> <session>... (--into <section> | --none)
                                          Puts work in a section of yours, made if it is new
  handoff rename-section <id> <section> --to <new name>
  handoff delete-section <id> <section>   Its work goes back to unsorted`;

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
const line = (s: HandoffItem) => s.name === null ? `  ${s.owner}/${s.id}  no longer shared with you` : `  ${s.owner}/${s.id}  ${s.name}  ${plural(s.turns, 'turn')}  ${(s.startedAt ?? s.pushedAt ?? '').slice(0, 10)}${s.recordedBy !== s.owner ? `  recorded by ${s.recordedBy}` : ''}${s.canRead ? '' : '  (opens once accepted)'}`;
const GROUPS = { open: 'Active pull requests', merged: 'Merged', closed: 'Closed without merging', commits: 'In commits, no pull request', none: 'In no commit yet' };
/** One no longer shared with you says no time: it sorts as "undefined", after every date. */
type Dated = Pick<Peek, 'startedAt' | 'pushedAt'>;
const oldest = (a: HandoffItem, b: HandoffItem) => String((a as Dated).startedAt ?? (a as Dated).pushedAt).localeCompare(String((b as Dated).startedAt ?? (b as Dated).pushedAt));

export async function handoff({ args: [action, id, ...rest], values, server, sure, here }: Omit<Call, 'read'>): Promise<void> {
  const at = `/v1/handoffs/${encodeURIComponent(id ?? '')}`;
  if (!action) {
    const { handoffs } = await server.get<{ handoffs: HandoffSummary[] }>('/v1/handoffs');
    if (values.json) { console.log(JSON.stringify(handoffs, null, 2)); return; }
    if (!handoffs.length) console.log('You have no handoffs.');
    for (const h of handoffs) console.log(`${h.id}  ${h.from} to ${h.to}  ${h.state}  ${plural(h.sessions, 'session')}  ${h.name}`);
    return;
  }
  if (action === 'offer') {
    if (!values.to) throw new Error('Use: wisdom server handoff offer <session>... --to <name>, or --all --to <name>');
    const sessions = [id, ...rest].filter(Boolean);
    let what: { sessions: string[] } | { project: string; unseen: boolean } = { sessions: values.all ? [] : await ownIds(server, sessions) };
    if (values.all) {
      if (sessions.length) throw new Error('--all, or the sessions by name; not both.');
      what = { project: await project(server, values.repo, here), unseen: !!values.private };
    }
    const h = await server.post<OfferedHandoff>('/v1/handoffs', { to: values.to, name: values.name, note: values.note, ...what });
    console.log(`Offered ${plural(h.sessions, 'session')} to ${h.to} as ${h.id}: ${h.name}. They stay yours until ${h.to} accepts.`);
    if (h.leftOut?.length) console.log(`Left out, nobody else has seen them: ${h.leftOut.map(s => `${s.id} (${s.name})`).join(', ')}. To include them, withdraw this and offer again with --private.`);
    return;
  }
  if (!id) throw new Error(`Use: wisdom server handoff ${action} <id> (see wisdom server --help)`);

  if (action === 'show') {
    const [h, sorted] = await Promise.all([server.get<Handoff>(at), server.get<SortedSessions>(`${at}/pulls`)]);
    if (values.json) { console.log(JSON.stringify({ ...h, byPull: sorted }, null, 2)); return; }
    const pulls = (s: HandoffItem) => (sorted.pulls[s.id] ?? []).map(p => `  #${p.number} ${p.state}`).join('');
    const byPull = !values.time && (values.pulls || (!h.sections.length && sorted.groups.some(g => !['commits', 'none'].includes(g.state))));
    console.log(`${h.name}  ${h.from} to ${h.to}, ${h.state}${h.project ? `, the whole of ${h.project.name}` : ''}${h.note ? `\n${h.note}` : ''}`);
    if (values.time) for (const s of [...h.items].sort(oldest)) console.log(`${line(s)}${pulls(s)}`);
    else if (byPull) {
      for (const g of sorted.groups) console.log(`\n${GROUPS[g.state]}\n${g.sessions.map(x => h.items.find(s => s.id === x)!).filter(Boolean).map(s => `${line(s)}${pulls(s)}`).join('\n')}`);
      const gone = h.items.filter(s => !sorted.groups.some(g => g.sessions.includes(s.id)));
      if (gone.length) console.log(`\nNot shown by pull request\n${gone.map(line).join('\n')}`);
    } else for (const section of [...h.sections, { id: null, name: h.sections.length ? 'Not sorted' : 'Work' }]) {
      const own = h.items.filter(s => s.section === section.id);
      if (own.length || section.id) console.log(`\n${section.name}\n${own.map(line).join('\n') || '  empty'}`);
    }
    if (sorted.silent && !values.time) console.log(`\nWithout pull requests: ${sorted.silent}.`);
    if (h.missing) console.log(`\n${plural(h.missing, 'session')} no longer there.`);
    return;
  }
  if (action === 'accept') {
    const h = await server.get<Handoff>(at);
    if (!await sure(`This makes you the owner of ${plural(h.items.length, 'session')} from ${h.from} ("${h.name}"). ${h.from} can still read them until you stop sharing.`, values.yes)) return;
    const done = await server.post<Handoff>(`${at}/accept`);
    console.log(`Yours now: ${plural(done.items.length, 'session')}. See them with: wisdom server handoff show ${id}`);
    return;
  }
  if (action === 'decline' || action === 'withdraw') {
    const h = await server.post<Handoff>(`${at}/${action}`);
    console.log(`${h.state === 'declined' ? 'Declined' : 'Withdrawn'}: ${h.name}. Nothing moved.`);
    return;
  }
  const h = await server.get<Handoff>(at);
  const section = (name: string | undefined) => h.sections.find(s => s.name.toLowerCase() === String(name).trim().toLowerCase());
  const known = (name: string) => section(name) ?? (() => { throw new Error(`No section called ${name}.${h.sections.length ? ` There are: ${h.sections.map(s => s.name).join(', ')}.` : ''}`); })();
  if (action === 'sort') {
    if (!rest.length || (!values.into && !values.none)) throw new Error('Use: wisdom server handoff sort <id> <session>... (--into <section> | --none)');
    const moved = rest.map(s => pick(h.items, s.split('/').at(-1)!, 'in this handoff').id);  // before a section is made for it
    let to = values.none ? null : section(values.into);
    if (to === undefined) to = (await server.patch<Handoff>(at, { addSection: values.into })).sections.at(-1);
    await server.patch(at, { move: { session: moved, section: to?.id ?? null } });
    console.log(`${plural(moved.length, 'session')} ${to ? `in ${to.name}` : 'back to unsorted'}.`);
    return;
  }
  if (action === 'rename-section' && rest[0] && values.to) {
    await server.patch(at, { renameSection: { id: known(rest[0]).id, name: values.to } });
    console.log(`${rest[0]} is now ${values.to}.`);
    return;
  }
  if (action === 'delete-section' && rest[0]) {
    await server.patch(at, { removeSection: known(rest[0]).id });
    console.log(`Section ${rest[0]} deleted. Its work is unsorted again.`);
    return;
  }
  throw new Error(`Unknown: handoff ${action} (see wisdom server --help)`);
}

