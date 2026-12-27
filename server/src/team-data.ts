// The team's data per repository: what Wisdom's store interface moves (records,
// links, commit sessions, the deletion list), kept as sealed git objects plus one pointers
// document per repository. A send moves several pointers at once, all or none, each only forward
// (to a version built on the one there), as a git push that is not a fast-forward is refused.
import type { Events } from './events.ts';
import { BadObject, checkObject, commitLinks, descends, isName, reachable, treeFiles, type GitObject } from './git-object.ts';
import type { Shelf } from './shelf/folder.ts';

/** One thing the team holds: a commit's record or link, a session pushed with one, or the deletion list. */
export interface TeamItem { kind: string; id: string }
export type TeamData = ReturnType<typeof teamData>;
/** The files of a repository's items, as they were at one moment. */
export type TeamView = ReturnType<TeamData['view']>;

const KINDS = new Set(['record', 'link', 'session', 'deleted']);
const REPO = /^[A-Za-z0-9._-]{8,}$/;

export class Refused extends Error {
  /** What whoever asked needs besides the sentence, to ask again. */
  detail?: Record<string, unknown>;
  constructor(reason: string, detail?: Record<string, unknown>) { super(reason); this.name = 'Refused'; this.detail = detail; }
}
export class BadRequest extends Error {
  constructor(message: string) { super(message); this.name = 'BadRequest'; }
}

const itemKey = ({ kind, id }: TeamItem) => {
  if (!KINDS.has(kind) || typeof id !== 'string' || id.length > 300 || /[\0\n]/.test(id)) throw new BadRequest(`not a team item: ${JSON.stringify({ kind, id }).slice(0, 120)}`);
  return `${kind}:${id}`;
};

export function teamData(shelf: Shelf, { events, now = () => Date.now() }: { events?: Events; now?: () => number } = {}) {
  const locks = new Map<string, Promise<unknown>>();
  /** One send at a time per repository (one server instance; Blob's ETags take over later). */
  const locked = <T>(repo: string, work: () => T): Promise<T> => {
    const before = locks.get(repo) ?? Promise.resolve();
    const run = before.then(work, work);
    locks.set(repo, run.catch(() => {}));
    return run;
  };

  const repoKey = (repo: string) => {
    if (!REPO.test(repo)) throw new BadRequest(`not a repository id: ${String(repo).slice(0, 80)}`);
    return `repo-${repo}`;
  };
  const objectKey = (repo: string, name: string) => `${repoKey(repo)}/objects/${name.slice(0, 2)}/${name.slice(2)}`;
  const pointersKey = (repo: string) => `${repoKey(repo)}/pointers.json`;

  /** Stored as git's loose form, uncompressed: "<type> <size>\0<bytes>". */
  const readObject = (repo: string) => (name: string | undefined): GitObject | undefined => {
    if (!isName(name)) return undefined;
    const raw = shelf.get(objectKey(repo, name));
    if (!raw) return undefined;
    const zero = raw.indexOf(0);
    const type = raw.subarray(0, zero).toString('utf8').split(' ')[0];
    return { name, type, bytes: raw.subarray(zero + 1) };
  };

  const readPointers = (repo: string): { items: Record<string, string>; stamp: string } => {
    const { bytes, stamp } = shelf.read(pointersKey(repo));
    return { items: bytes ? JSON.parse(bytes.toString('utf8')) : {}, stamp };
  };

  return {
    /** Every item the team holds in this repository, with its version. */
    index(repo: string): Record<string, string> {
      return readPointers(repo).items;
    },

    /** The repository's items as they are at this moment, to read files out of their current versions. */
    view(repo: string) {
      const read = readObject(repo), { items } = readPointers(repo);
      const has = (kind: string, id: string) => Object.hasOwn(items, itemKey({ kind, id }));
      /** The object name of one file in an item, or undefined. */
      const fileName = (kind: string, id: string, file: string): string | undefined => {
        const version = has(kind, id) ? read(items[itemKey({ kind, id })]) : undefined;
        const tree = version?.type === 'commit' ? read(commitLinks(version.bytes).tree) : undefined;
        return tree && treeFiles(tree.bytes, tree.name.length === 64 ? 32 : 20).find(e => e.file === file)?.name;
      };
      /** Its bytes, or undefined. */
      const file = (...of: [kind: string, id: string, file: string]): Buffer | undefined => { const name = fileName(...of); return (name && read(name)?.bytes) as Buffer | undefined; };
      return { has, fileName, file };
    },

    /** Which of these objects the server does not have. */
    missing(repo: string, names: string[]): string[] {
      if (!Array.isArray(names)) throw new BadRequest('names must be a list');
      return names.filter(name => !isName(name) || !shelf.has(objectKey(repo, name)));
    },

    /** Keep these objects, each checked against its name. Returns how many were new. */
    receive(repo: string, objects: GitObject[], by?: string): number {
      if (!Array.isArray(objects)) throw new BadRequest('objects must be a list');
      let added = 0;
      for (const object of objects) {
        try { checkObject(object); } catch (error) { if (error instanceof BadObject) throw new BadRequest(error.message); throw error; }
        const raw = Buffer.concat([Buffer.from(`${object.type} ${object.bytes.length}\0`), object.bytes]);
        if (shelf.put(objectKey(repo, object.name), raw)) added++;
      }
      if (added) events?.add({ what: 'objects', repo, by, count: added });
      return added;
    },

    /** The objects of `versions`, minus those of `have`: what a clone lacks. */
    fetch(repo: string, versions: string[], have: string[] = []): GitObject[] {
      if (!Array.isArray(versions) || !Array.isArray(have)) throw new BadRequest('versions and have must be lists');
      const read = readObject(repo);
      const { found, missing } = reachable(read, versions.filter(isName), have.filter(isName));
      if (missing.length) throw new BadRequest(`the server does not hold ${missing.length} object(s) these versions need, such as ${missing[0]}`);
      return found.map(read) as GitObject[];
    },

    /**
     * Move pointers to new versions and take others away, all or none. Each version must be
     * complete here, and new, the same, or built on the version there (else Refused, which the
     * client turns into Wisdom's SendFailed, and Wisdom settles and sends again).
     */
    send(repo: string, put: (TeamItem & { version: string })[] = [], remove: TeamItem[] = [], by?: string): Promise<{ moved: number; removed: number }> {
      return locked(repo, () => {
        const read = readObject(repo);
        const { items, stamp } = readPointers(repo);
        const next = { ...items };
        for (const item of put) {
          const key = itemKey(item);
          if (!isName(item.version)) throw new BadRequest(`${key}: not a version`);
          const { missing } = reachable(read, [item.version]);
          if (missing.length) throw new BadRequest(`${key}: the server lacks ${missing.length} object(s) of ${item.version}, such as ${missing[0]}`);
          const there = items[key];
          if (there && there !== item.version && !descends(read, there, item.version)) {
            throw new Refused(`rejected ${key}: it does not build on the team's version`);
          }
          next[key] = item.version;
        }
        for (const item of remove) delete next[itemKey(item)];
        shelf.write(pointersKey(repo), Buffer.from(JSON.stringify(next, null, 1)), stamp);
        events?.add({ what: 'send', repo, by, put: put.map(item => `${itemKey(item)}=${item.version}`), remove: remove.map(itemKey) });
        return { moved: put.length, removed: remove.length };
      });
    },

    /**
     * Delete every object no pointer reaches, if older than `graceMs`: an upload whose send
     * has not arrived yet is younger than that, so it stays.
     */
    sweep(repo: string, graceMs = 60 * 60 * 1000): Promise<number> {
      return locked(repo, () => {
        const read = readObject(repo);
        const keep = new Set(reachable(read, Object.values(readPointers(repo).items)).found);
        const prefix = `${repoKey(repo)}/objects`;
        let deleted = 0;
        for (const { key, at } of shelf.list(prefix)) {
          const name = key.slice(prefix.length + 1).replace('/', '');
          if (!keep.has(name) && now() - at >= graceMs && shelf.delete(key)) deleted++;
        }
        if (deleted) events?.add({ what: 'sweep', repo, deleted });
        return deleted;
      });
    },

    /** Adds to `wrong` every object an item needs that is missing or not what its name says. Returns how many items there are. */
    check(repo: string, wrong: string[]): number {
      const read = readObject(repo), { items } = readPointers(repo), seen = new Set<string>();
      for (const [item, version] of Object.entries(items)) {
        const { found, missing } = reachable(read, [version]);
        if (missing.length) wrong.push(`repository ${repo}, ${item}: ${missing.length} object(s) missing, such as ${missing[0]}`);
        for (const name of found) {
          if (seen.has(name)) continue;
          seen.add(name);
          try { checkObject(read(name)!); } catch (error) { wrong.push(`repository ${repo}, ${item}: ${(error as Error).message}`); }
        }
      }
      return Object.keys(items).length;
    },

    /** The repositories this server holds team data for. */
    repos(): string[] {
      return shelf.children('').filter(name => name.startsWith('repo-')).map(name => name.slice(5));
    },
  };
}
