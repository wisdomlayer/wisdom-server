// Which commits a session is behind, read from Wisdom's records and links in the team's data: the
// other way round from commits.ts, which starts at a commit. Each item is parsed once per version.
import type { End } from './api.d.ts';
import { lastPoint } from './last-point.ts';
import type { TeamData, TeamView } from './team-data.ts';
import type { CommitLink, CommitRecord } from './wisdom-formats.d.ts';

/** What one item names: a session, with its last point there; or, in a link, a commit. */
interface Named { name: string; last?: number; subject?: string }
interface Behind { pushed: Set<string>; commits: (session: string) => string[]; ends: (session: string) => Map<number, End[]>; became: (sha: string) => string[] }
/** For a repository, by its Wisdom id. */
export type SessionCommits = (repo: string) => Behind;

const list = <T>(value: T[] | undefined): T[] => Array.isArray(value) ? value : [];
const json = <T>(bytes: Buffer | undefined): Partial<T> => { try { return JSON.parse(bytes?.toString('utf8')!); } catch { return {}; } };
const MOST_LINKS = 200;  // how many commits one commit can be followed through

// A record names its sessions, each with its last point; a link names the commits it was made from.
const READ: Record<string, (file: TeamView['file'], id: string) => Named[]> = {
  record: (file, id) => { const r = json<CommitRecord>(file('record', id, 'record.json')); return r.kind === 'wisdom-commit-record' && r.version === 1 ? list(r.sessions).map(s => ({ name: s.id, last: lastPoint(s), subject: String(r.commit?.subject ?? '') })) : []; },
  link: (file, id) => { const l = json<CommitLink>(file('link', id, 'link.json')); return l.kind === 'wisdom-commit-link' && l.version === 1 ? list(l.from).map(name => ({ name })) : []; },
};

/** For a repository: { pushed: ids of the sessions pushed with its commits, commits(session), ends(session) }. */
export function sessionCommits(team: TeamData): SessionCommits {
  const held = new Map<string, Map<string, { version: string; names: Named[] }>>();  // repo → Map of item → { version, names }
  return repo => {
    const before = held.get(repo) ?? new Map<string, { version: string; names: Named[] }>(), items = new Map<string, { version: string; names: Named[] }>(), pushed = new Set<string>(), made = new Map<string, Set<string>>(), into = new Map<string, Set<string>>(), points = new Map<string, { last: number; subject: string }>();
    const add = (map: Map<string, Set<string>>, key: string, value: string) => map.has(key) ? map.get(key)!.add(value) : map.set(key, new Set([value]));
    const { file } = team.view(repo);
    for (const [key, version] of Object.entries(team.index(repo))) {
      const kind = key.slice(0, key.indexOf(':')), id = key.slice(kind.length + 1);
      if (kind === 'session') pushed.add(id.slice(id.indexOf('/') + 1));
      if (!READ[kind]) continue;
      const was = before.get(key), item = was?.version === version ? was! : { version, names: READ[kind](file, id) };
      items.set(key, item);
      for (const { name, last, subject } of item.names) {
        add(kind === 'record' ? made : into, name, id);
        if (kind === 'record' && last) points.set(`${name} ${id}`, { last, subject: subject! });
      }
    }
    held.set(repo, items);
    /** What git or the host made of a commit in the end (an amend, a rebase, a squash). */
    const became = (sha: string) => {
      const seen = new Set([sha]), todo = [sha], ends: string[] = [];
      while (todo.length && seen.size < MOST_LINKS) for (const next of into.get(todo.pop()!) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next); todo.push(next);
        if (!into.has(next)) ends.push(next);
      }
      return ends;
    };
    /** Its commits, and what git or the host later made of them. */
    const commits = (session: string) => {
      const found = new Set(made.get(session)), todo = [...found];
      while (todo.length) for (const next of into.get(todo.pop()!) ?? []) if (!found.has(next)) { found.add(next); todo.push(next); }
      return [...found];
    };
    /**
     * Turn → the commits whose last point it is in this session: [{ sha, subject, became? }], `became` being
     * what that commit turned into later. Turn numbers only grow, so they hold in a later version.
     */
    const ends = (session: string) => {
      const at = new Map<number, End[]>();
      for (const sha of made.get(session) ?? []) {
        const point = points.get(`${session} ${sha}`);
        if (!point) continue;
        const later = became(sha);
        if (!at.has(point.last)) at.set(point.last, []);
        at.get(point.last)!.push({ sha, subject: point.subject, ...(later.length ? { became: later } : {}) });
      }
      return at;
    };
    return { pushed, commits, ends, became };
  };
}
