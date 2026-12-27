// Finds the session a person means, among all they may read, by its id or how that begins: their own and
// those shared with them, those that went with commits of a repository they read, and those opened to it
// for a decision. The same recording can be here more than once, pushed by its owner and sent with
// commits: the copy with the most turns is read, unless one is named by whose it is. What they may
// not read is not found, exactly as what is not there.
import type { End, FoundSession, Person, Recorded, Session } from './api.d.ts';
import type { People } from './people.ts';
import type { SessionCommits } from './session-commits.ts';
import { NotFound, type Sessions } from './sessions.ts';
import { readShareFile } from './share-file.ts';
import { BadRequest, Refused, type TeamData } from './team-data.ts';
import type { SessionMeta } from './wisdom-formats.d.ts';

const LEAST = 4, MOST_NAMED = 10;

/** One copy of a session. `file`: what it is by its content, and its bytes. */
interface Copy {
  about: FoundSession;
  recordedAs: string;
  repo?: string;
  intent?: string;
  file: (version?: number) => { file: string; bytes: () => Uint8Array; version?: number };
}
export interface Found { copy: Copy; others: FoundSession[]; ends: { turn: number; end: End }[] }

export function sessionFinder({ sessions, team, people, behind }: { sessions: Sessions; team: TeamData; people: People; behind: SessionCommits }) {
  const facts = new Map<string, Recorded>();  // of a file sent with commits, by its content: it never changes

  const kept = (person: Person, s: Session, how: FoundSession['how']): Copy => ({
    about: { owner: s.owner, id: s.id, how, name: s.name, turns: how === 'opened' ? s.opened!.turn : s.recorded.turns ?? 0, ...(s.recordedBy !== s.owner ? { by: s.recordedBy } : {}) },
    recordedAs: s.recordedAs, repo: s.repo, intent: s.intent?.text,
    file: n => sessions.fileOf(person, s.owner, s.id, n),
  });
  const committed = (repo: string, key: string): Copy | undefined => {
    const here = team.view(repo), [recorder, id] = [key.slice(0, key.indexOf('/')), key.slice(key.indexOf('/') + 1)];
    const file = here.fileName('session', key, 'session.wisdom-share'), bytes = () => here.file('session', key, 'session.wisdom-share')!;
    if (!file) return undefined;
    let meta: SessionMeta = {};
    try { meta = JSON.parse(here.file('session', key, 'meta.json')!.toString('utf8')); } catch {}
    const recorded = (): Recorded => {
      if (!facts.has(file)) try { facts.set(file, readShareFile(bytes(), id).recorded); } catch { facts.set(file, { turns: 0 }); }
      return facts.get(file)!;
    };
    return {
      // Its name and turns are in the file, which can be long: read only when they are needed.
      about: { owner: recorder, id, how: 'commits', get name() { return recorded().firstRequest ?? id; }, get turns() { return recorded().turns ?? 0; }, ...(meta.identity?.name ? { by: meta.identity.name } : {}) },
      recordedAs: id, repo,
      file: n => { if (n !== undefined) throw new BadRequest('a session that went with commits has no versions: leave --version out'); return { file, bytes }; },
    };
  };

  /** `repo`: only sessions of this repository. */
  return (person: Person, typed: string, repo?: string): Found => {
    const [, owner, id] = /^(?:([^/]+)\/)?([^/]+)$/.exec(typed) ?? [];
    if (!id) throw new BadRequest('say which session: its id, or <owner>/<id>');
    const all: Copy[] = [], meant = (x: string) => x === id || (id.length >= LEAST && x.startsWith(id));
    const here = (list: Session[]) => repo ? list.filter(s => s.repo === repo) : list;
    const add = (whose: string, ids: string[], make: () => Copy | undefined) => { const copy = (!owner || owner === whose) && ids.some(meant) ? make() : undefined; if (copy) all.push(copy); };
    for (const s of here(sessions.list(person))) add(s.owner, [s.id, s.recordedAs], () => kept(person, s, 'own'));
    for (const s of here(sessions.list(person, 'shared'))) add(s.owner, [s.id, s.recordedAs], () => kept(person, s, 'shared'));
    for (const at of team.repos()) if ((!repo || at === repo) && people.mayRead(person, at)) for (const item of Object.keys(team.index(at))) {
      const key = item.startsWith('session:') && item.slice(8), slash = key ? key.indexOf('/') : -1;
      if (key && slash > 0) add(key.slice(0, slash), [key.slice(slash + 1)], () => committed(at, key));
    }
    for (const s of here(sessions.opened(person))) add(s.owner, [s.id, s.recordedAs], () => kept(person, s, 'opened'));

    const whole = all.filter(c => c.about.id === id || c.recordedAs === id), fit = whole.length ? whole : all;
    if (!fit.length) throw new NotFound('no such session');
    const recordings = [...Map.groupBy(fit, c => c.recordedAs).values()];
    if (recordings.length > 1) throw new Refused(`more than one session you can read starts with ${id}. Type more of it:\n${recordings.slice(0, MOST_NAMED).map(([c]) => `  ${c.about.owner}/${c.about.id}  ${c.about.name}`).join('\n')}${recordings.length > MOST_NAMED ? `\n  and ${recordings.length - MOST_NAMED} more` : ''}`);
    // Of as many turns, the first: one's own, then what is shared, sent with commits, opened.
    const copy = fit.length === 1 ? fit[0] : fit.reduce((best, c) => c.about.turns > best.about.turns ? c : best);
    const ends = copy.repo && people.mayRead(person, copy.repo) && team.repos().includes(copy.repo) ? [...behind(copy.repo).ends(copy.recordedAs)].flatMap(([turn, at]) => at.map(end => ({ turn, end }))).sort((a, b) => a.turn - b.turn) : [];
    return { copy, others: fit.filter(c => c !== copy).map(c => ({ ...c.about })), ends };
  };
}
