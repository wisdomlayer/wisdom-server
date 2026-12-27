// wisdom server search / links: find recorded work by filters, and go on from any result to what
// it belongs to, what it holds, and what came before and after; or by words, over all levels at once.
import type { Found, FoundList, Links, SearchPage } from '../server/src/api.d.ts';
import type { Call } from './command.ts';
import { project } from './commits.ts';

export const SEARCH_HELP = `  Search: pull request > commit > session > turn > code change, in what you can read; the project
  you are in, --repo <owner>/<name>, or --all; add --json to either
  search <words> [any of the filters below]
                                          Best first, each with the best matches it holds. All kinds of
                                          words count: names in code (tokenExpiry), '"exact words"', #8, a
                                          commit, a session or a decision, D-3; --level: only results of
                                          that level. A decision comes with its state
  search [--file <path>] [--failed | --unexplained] [--in <ref>] [--since <date>] [--until <date>]
         [--by <name>] [--level pull|commit|session|turn|change|decision] [--page <n>] [--per 10|25|50|100]
                                          What all of these leave, newest first. --file: changes of a
                                          file or folder; --failed: turns with a call that failed;
                                          --unexplained: commits with changes no recorded step made;
                                          --in: only within one result; --level: what they belong to
  links <ref>                             What a result leads to: up, down, earlier, later. A ref is
                                          #8, a commit, a session, <session>/t5 (a turn),
                                          <session>/t5/c2 (a call), <session>/t5/c2:<path>
                                          or a decision, D-3`;

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** A date as typed is a day here, not in UTC: from its first moment, or to its last. */
export function moment(typed: string | undefined, end = false): string | undefined {
  if (!typed) return undefined;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typed);
  const at = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]) + (end ? 1 : 0), 0, 0, 0, end ? -1 : 0) : new Date(typed);
  if (Number.isNaN(at.getTime()) || (day && !end && at.getDate() !== Number(day[3]))) throw new Error(`Not a date: ${typed}. Write it as 2026-12-23.`);
  return at.toISOString();
}

function line(f: Found, many: boolean): string {
  const facts = [
    f.at?.slice(0, 10), many ? f.repoName : undefined, f.by, f.proposal ? `only proposed, in P-${f.proposal}` : f.state,
    f.upTo ? `up to t${f.upTo}` : f.turns ? plural(f.turns, 'turn') : undefined,
    f.turn ? `at t${f.turn}` : undefined,
    f.level === 'change' ? `${f.operation}${f.added === undefined ? '' : ` +${f.added} -${f.removed}`}` : undefined,
    f.git ? `brought in by git ${f.git}` : undefined,
    f.became ? `became ${f.became.map(s => s.slice(0, 10)).join(', ')}` : undefined,
    f.recorded === false ? 'no record of how it was made' : undefined,
    f.here === false ? 'session not on the server' : undefined,
    f.matches ? plural(f.matches, 'match').replace('matchs', 'matches') : undefined,
  ].filter(Boolean).join(' · ');
  const more = [...(f.failed ?? []).map(c => `failed ${c.position}  ${c.name}${c.command ? `  ${c.command}` : ''}`), ...(f.unrecorded ?? []).map(u => `not recorded: ${u.path} (${plural(u.pieces, 'change')})`)];
  if (f.snippet) more.push(`${f.snippet.where}: ${f.snippet.text}`);
  if (f.without) more.push(`without: ${f.without.join(', ')}`);
  // A change's ref ends in its path, which is also its title.
  return `${f.level.padEnd(7)}  ${f.level === 'commit' ? f.ref.slice(0, 12) : f.ref}${f.level === 'change' ? '' : `  ${f.title}`}${facts ? `\n           ${facts}` : ''}${more.map(m => `\n           ${m}`).join('')}`;
}

/** The command that opens the turn this is, or was made in, whole; undefined where there is none. */
function opens({ item, up }: Links): string | undefined {
  const turn = item.level === 'turn' ? item : up.items.find(f => f.level === 'turn'), n = /\/t(\d+)$/.exec(turn?.ref ?? '')?.[1], from = item.open;
  if (!n || !from) return undefined;
  return `wisdom server open t${n} --capture ${'owner' in from ? from.owner : from.recorder}/${from.id}`;
}

/** Which project to look in: the one named, all of them, or the one here; outside any, all. */
async function where({ values, server, here }: Pick<Call, 'values' | 'server' | 'here'>): Promise<string | undefined> {
  if (values.repo) return project(server, values.repo, here);
  if (values.all) return undefined;
  try { return here(); } catch { return undefined; }
}

export async function search({ args, values, server, here }: Omit<Call, 'sure'>): Promise<void> {
  if (values.search) throw new Error('Write the words after search: wisdom server search <words>');
  if (values.level === 'decision' && values.by && !args.length) throw new Error(`Decisions are found by words. What ${values.by} proposed: wisdom server decisions --by ${values.by}`);
  const repo = await where({ values, server, here });
  const asked = { q: args.join(' '), repo, in: values.in, file: values.file, since: moment(values.since), until: moment(values.until, true), by: values.by, failed: values.failed ? '1' : undefined, unexplained: values.unexplained ? '1' : undefined, level: values.level, page: values.page, per: values.per };
  const found = await server.get<SearchPage>(`/v1/search?${new URLSearchParams(Object.entries(asked).filter((e): e is [string, string] => !!e[1]))}`);
  if (values.json) { console.log(JSON.stringify(found, null, 2)); return; }
  for (const f of found.items) {
    console.log(line(f, !repo));
    for (const i of f.inside ?? []) console.log(line(i, false).replace(/^/gm, '           '));
  }
  if (found.nowhere) console.log(`In nothing you can read: ${found.nowhere.join(', ')}`);
  if (found.silent) console.log(`Some pull requests may be missing: ${found.silent}`);
  console.log(found.total ? `${found.total} found, page ${found.page} of ${found.pages}. To go on from one: wisdom server links <ref>` : `Nothing you can read matches.${values.by && !args.length ? ` This looks through recorded work. For decisions: wisdom server decisions --by ${values.by}` : ''}`);
}

export async function links({ args: [ref], values, server, here }: Omit<Call, 'sure'>): Promise<void> {
  if (!ref) throw new Error('Use: wisdom server links <ref> [--repo <owner>/<name> | --all]. A ref is #8, a commit, a session, <session>/t5, <session>/t5/c2 or a decision, D-3.');
  const repo = await where({ values, server, here });
  const found = await server.get<Links>(`/v1/links?${new URLSearchParams({ of: ref, ...(repo ? { repo } : {}) })}`);
  if (values.json) { console.log(JSON.stringify(found, null, 2)); return; }
  console.log(line(found.item, !repo));
  const part = (name: string, l: FoundList) => {
    if (!l.total) return;
    console.log(`\n${name}${l.total > l.items.length ? ` (${l.items.length} of ${l.total})` : ''}`);
    for (const f of l.items) console.log(line(f, !repo));
  };
  const open = opens(found);
  if (open) console.log(`           open it whole: ${open}`);
  const decision = found.item.level === 'decision';
  part(decision ? 'Carried out by' : 'Part of', found.up);
  part(decision ? 'Decided in' : 'Holds', found.down);
  part(decision ? 'Replaced' : found.item.level === 'commit' ? 'Made from' : 'Earlier', found.earlier);
  part(decision ? 'Replaced by' : found.item.level === 'commit' ? 'Became' : 'Later', found.later);
  if (found.silent) console.log(`\nIts pull request is not known now: ${found.silent}`);
}
