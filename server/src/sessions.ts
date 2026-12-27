// A person's own sessions, pushed privately: each push is a new version, a whole
// share file as `wisdom share` writes it; the owner shares it with chosen people and can stop.
// Nobody else reads it, Admins included. A session tied to a repository is shared only
// with people who can read that repository, since it holds that repository's code.
//
// Attributes are kept beside the session, never in it: the name (the first request until
// the owner renames it), tags, and an optional intent. Only the owner edits them; whoever may read
// the session reads them. What is already recorded (harness, start, status, turns) is read from
// the share file on each push and never edited. Ownership can move to another person; who
// recorded the session (recordedBy) never changes. Anyone may draft the intent; the owner sends it,
// and it is the session's, with no drafter named. Its format is checked (intent.ts).
//
// A session a decision cites is opened up to the last turn cited to everyone who reads its repository
//. They read a copy cut there, kept beside the versions: the rest is not hidden from them, it
// is not in it, and neither are the owner's name for it, tags and intent. Deleting the session takes it too.
import { createHash, randomUUID } from 'node:crypto';
import type { Compared, Copied, Handed, Intent, Peek, Person, PushedSession, Recorded, SentOne, Session, SessionVersion, SharedOne, SessionWithHistory, Turn, TurnBrief, UnsharedOne } from './api.d.ts';
import type { Events } from './events.ts';
import { checkIntent } from './intent.ts';
import { against, keptSecrets, oneLine, readShareFile, recordingIn } from './share-file.ts';
import { Refused } from './team-data.ts';
import { StampMoved, type Shelf } from './shelf/folder.ts';
import { PERSON, type People } from './people.ts';
import { turnBrief, turnReader } from './turns.ts';
import { upToTurn } from './up-to-turn.ts';

const ID = /^[A-Za-z0-9._-]{4,120}$/;
const REPO = /^[A-Za-z0-9._-]{8,}$/;
const TAG = /^[\p{L}\p{N}][\p{L}\p{N} ._\/-]{0,39}$/u;
const MOST_AT_ONCE = 500;
const MAX_TAGS = 20, MAX_NAME = 120;

/** meta.json: a session as the shelf keeps it, beside the bytes of each version. */
interface Meta {
  owner: string;
  recordedBy?: string;
  id: string;
  repo?: string;
  name?: string;
  named?: boolean;
  tags?: string[];
  intent?: Intent | null;
  recorded?: Recorded;
  handed?: Handed[];
  /** `session`: the id it was recorded under. */
  copied?: Copied & { session: string };
  sent?: { to: string; turn: number; at: string }[];
  /** What everyone who reads the repository may read. */
  opened?: { turn: number; at: string; version: SessionVersion; recorded: Recorded };
  created: string;
  versions: SessionVersion[];
  sharedWith: string[];
}
/** Who is asking: only the name counts here. */
type Reader = Pick<Person, 'name'>;
export interface OwnedSession { id: string; repo?: string; sharedWith: string[] }
export type Sessions = ReturnType<typeof ownSessions>;

/** The owner's tags, checked: trimmed, each once (case aside), at most 20. */
export function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) throw new Error('tags must be a list');
  const out: string[] = [], seen = new Set<string>();
  for (const raw of tags) {
    const tag = String(raw).trim().replace(/\s+/g, ' ');
    if (!tag) continue;
    if (!TAG.test(tag)) throw new Error(`not a tag: ${tag.slice(0, 50)} (up to 40 letters, digits, spaces, . _ / -)`);
    if (!seen.has(tag.toLowerCase())) { seen.add(tag.toLowerCase()); out.push(tag); }
  }
  if (out.length > MAX_TAGS) throw new Error(`at most ${MAX_TAGS} tags`);
  return out;
}

export class NotFound extends Error {
  constructor(message: string) { super(message); this.name = 'NotFound'; }
}

export function ownSessions(shelf: Shelf, { people, events, now = () => new Date() }: { people: People; events?: Events; now?: () => Date }) {
  const base = (owner: string, id: string) => {
    if (!PERSON.test(owner) || !ID.test(id)) throw new NotFound('no such session');
    return `sessions/${owner}/${id}`;
  };
  const metaKey = (owner: string, id: string) => `${base(owner, id)}/meta.json`;
  const fileKey = (owner: string, id: string, sha256: string) => `${base(owner, id)}/${sha256}.wisdom-share`;
  const load = (owner: string, id: string): { meta: Meta | undefined; stamp: string } => {
    const { bytes, stamp } = shelf.read(metaKey(owner, id));
    return { meta: bytes ? JSON.parse(bytes.toString('utf8')) : undefined, stamp };
  };
  /** `edit` is given undefined for a session that is not there yet: only `push` and `transfer` make one. */
  const change = (owner: string, id: string, edit: (meta: Meta) => Meta): Meta => {
    for (let tries = 0; ; tries++) {
      const { meta, stamp } = load(owner, id);
      const next = edit(meta!);
      try { shelf.write(metaKey(owner, id), Buffer.from(JSON.stringify(next, null, 1)), stamp); return next; }
      catch (error) { if (!(error instanceof StampMoved) || tries > 5) throw error; }
    }
  };
  const mayRead = (person: Reader, meta: Meta | undefined): meta is Meta => !!meta && ((meta.owner === person.name && (!meta.copied || readsRepo(person.name, meta.repo))) || (meta.sharedWith.includes(person.name) && readsRepo(person.name, meta.repo)));
  // A copy someone sent is its owner's, but holds code they did not record: it closes with the repository too.
  // Asked again on every read: a share stops counting when its reader loses the repository.
  const readsRepo = (name: string, repo: string | undefined) => !repo || people.mayRead(people.get(name), repo);
  /** What is left of a session for someone who may read only what was opened of it, if anything was. */
  const openedFor = (person: Reader, meta: Meta | undefined): Meta | undefined => meta?.opened && meta.repo && people.mayRead(people.get(person.name), meta.repo) ? {
    ...meta, name: undefined, named: false, tags: [], intent: null, sent: undefined, sharedWith: [], recorded: meta.opened.recorded, versions: [meta.opened.version], created: meta.opened.at } : undefined;
  const readable = (person: Reader, owner: string, id: string) => {
    const { meta } = load(owner, id), seen = mayRead(person, meta) ? meta : openedFor(person, meta);
    if (!seen) throw new NotFound('no such session');  // the same answer as absent
    return seen;
  };
  /** Every file a session has here, by content. */
  const filesOf = (meta: Meta) => [...new Set([...meta.versions, ...(meta.opened ? [meta.opened.version] : [])].map(v => v.sha256))];
  const turnsOf = turnReader();
  const defaultName = (meta: Meta) => meta.recorded?.firstRequest ? oneLine(meta.recorded.firstRequest, MAX_NAME) : meta.id;
  const summary = (meta: Meta): Session => ({
    // `recordedAs`: the id it was recorded under, which a handoff may have given a number after.
    owner: meta.owner, recordedBy: meta.recordedBy ?? meta.owner, recordedAs: meta.copied?.session ?? meta.handed?.[0]?.session.split('/')[1] ?? meta.id, handed: meta.handed ?? [], id: meta.id, repo: meta.repo,
    name: meta.named ? meta.name! : defaultName(meta), named: !!meta.named,
    tags: meta.tags ?? [], intent: meta.intent ?? null, recorded: meta.recorded ?? {},
    versions: meta.versions.length, latest: meta.versions.at(-1)!, created: meta.created, sharedWith: meta.sharedWith,
    ...(meta.copied ? { copied: { from: meta.copied.from, turn: meta.copied.turn, whole: meta.copied.whole, at: meta.copied.at } } : {}),
    ...(meta.opened ? { opened: { turn: meta.opened.turn, at: meta.opened.at } } : {}),
  });

  /** Cuts what is opened from the latest version, up to `turn`. What was cut before goes, unless a version is the same file. */
  function cutTo(owner: string, id: string, turn: number): void {
    const { meta } = load(owner, id), held = shelf.get(fileKey(owner, id, meta!.versions.at(-1)!.sha256));
    if (!held) throw new NotFound('no such version');
    const bytes = upToTurn(held, turn), sha256 = createHash('sha256').update(bytes).digest('hex'), at = now().toISOString();
    shelf.put(fileKey(owner, id, sha256), bytes);
    const next = change(owner, id, m => ({ ...m, opened: { turn, at: m.opened?.at ?? at, version: { n: 1, at, bytes: bytes.length, sha256 }, recorded: readShareFile(bytes).recorded } })), old = meta!.opened?.version.sha256;
    if (old && !filesOf(next).includes(old)) shelf.delete(fileKey(owner, id, old));
  }

  /** One of the person's own that they may read now. */
  const mine = (person: Reader, id: string): Meta | undefined => { const { meta } = load(person.name, id); return mayRead(person, meta) ? meta : undefined; };
  /** Several of the person's own, each once; one that is not theirs stops all of it before anything changes. */
  const several = (person: Reader, ids: unknown, names: unknown): { metas: Meta[]; names: string[] } => {
    const texts = (x: unknown): x is string[] => Array.isArray(x) && x.length > 0 && x.every(v => typeof v === 'string');
    if (!texts(ids)) throw new Error('name the sessions');
    if (!texts(names)) throw new Error('name who');
    if (ids.length > MOST_AT_ONCE) throw new Error(`at most ${MOST_AT_ONCE} sessions at once`);
    const metas = [...new Set(ids)].map(id => mine(person, id));
    if (!metas.every(m => !!m)) throw new NotFound('no such session');
    return { metas: metas as Meta[], names: [...new Set(names)] };
  };

  return {
    /**
     * Keep what is new in the owner's session as its next version. Nothing new: no version. A
     * copy that lacks something the latest has is refused, unless the owner says to `replace` it; the
     * versions before stay either way.
     */
    push(owner: string, id: string, bytes: Uint8Array, { repo, name, replace }: { repo?: string; name?: string; replace?: boolean } = {}): PushedSession {
      if (!ID.test(id)) throw new Error('a session id is 4–120 letters, digits, . _ -');
      if (repo !== undefined && !REPO.test(repo)) throw new Error('not a repository id');
      if (!bytes.length) throw new Error('an empty session file');
      const { recorded } = readShareFile(bytes, id);
      const at = now().toISOString();
      const sha256 = createHash('sha256').update(bytes).digest('hex'), sent = recordingIn(bytes);
      /** Is there anything new in it, after `was`? Throws when it would replace newer work. */
      const isNew = (was: Meta | undefined): boolean => {
        const latest = was?.versions.at(-1), held = latest && shelf.get(fileKey(owner, id, latest.sha256));
        if (!held) return true;
        const there = recordingIn(held), here = against(sent.records, there.records);
        if (here === 'same') return sent.body !== there.body;  // redacted since, say
        if (here !== 'ahead' && !replace) {
          throw new Refused(here === 'behind' ? `the server has more of this session than you sent (version ${latest.n}), so nothing was replaced. Read that one with: wisdom server get ${owner}/${id}. To make yours the latest anyway, push it with --replace`
            : `this session was continued in two places: version ${latest.n} on the server and the one you sent each have turns the other lacks. Nothing was replaced. Read the server's with: wisdom server get ${owner}/${id}. To make yours the latest, push it with --replace`);
        }
        return true;
      };
      const before = load(owner, id).meta;
      if (!isNew(before)) return { ...(name ? this.setAttributes({ name: owner }, id, { name }) : summary(before!)), unchanged: true };
      shelf.put(fileKey(owner, id, sha256), bytes);  // sealed, by content: a racing push cannot overwrite it
      const meta = change(owner, id, (was: Meta | undefined) => {
        // Another push came in between: look again. If this one is refused now, its bytes go too.
        if (was?.versions.at(-1)?.sha256 !== before?.versions.at(-1)?.sha256) try { isNew(was); } catch (error) { if (!filesOf(was!).includes(sha256)) shelf.delete(fileKey(owner, id, sha256)); throw error; }
        const version = { n: (was?.versions.length ?? 0) + 1, at, bytes: bytes.length, sha256 };
        const named = name ? { name: oneLine(name, MAX_NAME), named: true } : { name: was?.name, named: !!was?.named };
        return { ...was, owner, id, repo: repo ?? was?.repo, ...named, tags: was?.tags ?? [], intent: was?.intent ?? null, recorded,
          created: was?.created ?? at, versions: [...was?.versions ?? [], version], sharedWith: was?.sharedWith ?? [] };
      });
      // What everyone may read of it follows, so that a secret replaced since goes from there too. Not when the owner
      // put another history in its place: the turns cited may not be in that one.
      if (meta.opened && !replace && !keptSecrets(bytes)) cutTo(owner, id, meta.opened.turn);
      events?.add({ what: 'session-push', by: owner, session: `${owner}/${id}`, version: meta.versions.length });
      return summary(meta);
    },

    /** The laptop's copy, by its records' ids, against the latest version here. */
    compare(person: Reader, id: string, records: unknown): Compared {
      if (!Array.isArray(records) || records.some(r => typeof r !== 'string')) throw new Error('records must be a list of ids');
      const { meta } = load(person.name, id);
      if (!meta) throw new NotFound('no such session');
      const held = shelf.get(fileKey(person.name, id, meta.versions.at(-1)!.sha256));
      if (!held) throw new NotFound('no such version');
      return { here: against(records, recordingIn(held).records), versions: meta.versions.length };
    },

    /**
     * Opens the person's own session, up to this turn, to everyone who reads its repository.
     * What is open already stays open.
     */
    openUpTo(person: Reader, id: string, turn: number): void {
      const meta = mine(person, id);
      if (!meta?.repo) throw new NotFound('no such session');
      if (meta.opened && meta.opened.turn >= turn) return;
      cutTo(person.name, id, turn);
      events?.add({ what: 'session-open', by: person.name, session: `${person.name}/${id}`, repo: meta.repo, turn });
    },

    /** Was its latest version sent with possible secrets kept as they are? */
    keepsSecrets(owner: string, id: string): boolean {
      const bytes = this.latestBytes(owner, id);
      return !!bytes && keptSecrets(bytes);
    },

    /** What was opened of others' sessions, where this person may not read all of it. */
    opened(person: Reader): Session[] {
      return shelf.children('sessions').filter(owner => owner !== person.name && PERSON.test(owner)).flatMap(owner => shelf.children(`sessions/${owner}`).flatMap(id => {
        const { meta } = load(owner, id), seen = mayRead(person, meta) ? undefined : openedFor(person, meta);
        return seen ? [summary(seen)] : [];
      }));
    },
    openedBytes(owner: string, id: string): Buffer | undefined {
      const opened = load(owner, id).meta?.opened;
      return opened && shelf.get(fileKey(owner, id, opened.version.sha256));
    },

    /** `mine`: the person's own; `shared`: those shared with them; `tag`: only those with it. */
    list(person: Reader, scope: 'mine' | 'shared' = 'mine', tag?: string): Session[] {
      const tagged = (s: Session) => !tag || s.tags.some(t => t.toLowerCase() === tag.toLowerCase());
      if (scope === 'mine') return (shelf.children(`sessions/${person.name}`).map(id => mine(person, id)).filter(Boolean) as Meta[]).map(summary).filter(tagged);
      const out: Session[] = [];
      for (const owner of shelf.children('sessions')) {
        if (owner === person.name || !PERSON.test(owner)) continue;
        for (const id of shelf.children(`sessions/${owner}`)) {
          const { meta } = load(owner, id);
          if (mayRead(person, meta)) out.push(summary(meta));
        }
      }
      return out.filter(tagged);
    },

    get(person: Reader, owner: string, id: string): SessionWithHistory {
      const meta = readable(person, owner, id);
      return { ...summary(meta), history: meta.versions, ...(meta.sent?.length && owner === person.name ? { sent: meta.sent } : {}) };
    },

    /** The bytes of one version (the latest when n is omitted). */
    version(person: Reader, owner: string, id: string, n?: number): { version: SessionVersion; bytes: Buffer } {
      const meta = readable(person, owner, id);
      const v = n === undefined ? meta.versions.at(-1) : meta.versions.find(x => x.n === n);
      if (!v) throw new NotFound('no such version');
      const bytes = shelf.get(fileKey(owner, id, v.sha256));
      if (!bytes) throw new NotFound('no such version');
      events?.add({ what: 'session-read', by: person.name, session: `${owner}/${id}`, version: v.n });
      return { version: v, bytes };
    },

    /** A version as the reader takes it (reader.ts): its content's name, and its bytes, asked for only if they are needed. */
    fileOf(person: Reader, owner: string, id: string, n?: number): { file: string; bytes: () => Buffer; version: number } {
      const meta = readable(person, owner, id), v = n === undefined ? meta.versions.at(-1) : meta.versions.find(x => x.n === n);
      if (!v) throw new NotFound('no such version');
      events?.add({ what: 'session-read', by: person.name, session: `${owner}/${id}`, version: v.n });
      return { file: v.sha256, version: v.n, bytes: () => { const held = shelf.get(fileKey(owner, id, v.sha256)); if (!held) throw new NotFound('no such version'); return held; } };
    },

    /** The latest version's bytes, for the search index: whoever then shows any of it says who read it. */
    latestBytes(owner: string, id: string): Buffer | undefined {
      const { meta } = load(owner, id);
      return meta && shelf.get(fileKey(owner, id, meta.versions.at(-1)!.sha256));
    },

    /** Every turn of the latest version, short: what was asked and answered, and how much was done. */
    turns(person: Reader, owner: string, id: string): { version: number; turns: TurnBrief[] } {
      const meta = readable(person, owner, id), v = meta.versions.at(-1)!;
      const turns = turnsOf(v.sha256, () => shelf.get(fileKey(owner, id, v.sha256))!);
      events?.add({ what: 'session-read', by: person.name, session: `${owner}/${id}`, version: v.n });
      return { version: v.n, turns: turns.map(turnBrief) };
    },

    /** One turn whole: its tool calls and file changes (10.3: only when the person opens it). */
    turn(person: Reader, owner: string, id: string, n: number): Turn {
      const v = readable(person, owner, id).versions.at(-1)!;
      const turn = turnsOf(v.sha256, () => shelf.get(fileKey(owner, id, v.sha256))!)[n - 1];
      if (!turn) throw new NotFound('no such turn');
      return turn;
    },

    /**
     * The owner changes the name, tags or intent (only those given). An empty name goes back to
     * the first request; an empty intent means none. An intent follows the format in intent.ts
     *, checked against the latest version's turns; whoever drafted it, it is the owner's.
     */
    setAttributes(person: Reader, id: string, { name, tags, intent }: { name?: string | null; tags?: string[]; intent?: string | { text?: string } | null } = {}): Session {
      const meta = mine(person, id);
      if (!meta) throw new NotFound('no such session');
      const changes: { name?: { name?: string; named: boolean }; tags?: string[]; intent?: Intent | null } = {};
      if (name !== undefined) changes.name = name === null || !String(name).trim() ? { named: false } : { name: oneLine(name, MAX_NAME), named: true };
      if (tags !== undefined) changes.tags = cleanTags(tags);
      if (intent !== undefined) {
        const text = intent === null ? '' : String(typeof intent === 'object' ? intent.text ?? '' : intent).trim();
        changes.intent = text ? { text: checkIntent(text, meta.recorded?.turns ?? 0), by: 'owner', at: now().toISOString() } : null;
      }
      const next = change(person.name, id, m => ({ ...m, ...(changes.name ?? {}), ...('tags' in changes ? { tags: changes.tags } : {}), ...('intent' in changes ? { intent: changes.intent } : {}) }));
      events?.add({ what: 'session-attributes', by: person.name, session: `${person.name}/${id}`,
        ...(changes.name ? { name: changes.name.named ? changes.name.name : null } : {}), ...('tags' in changes ? { tags: changes.tags } : {}), ...('intent' in changes ? { intent: changes.intent } : {}) });
      return summary(next);
    },

    share(person: Reader, id: string, names: string[]): Session {
      if (!Array.isArray(names) || !names.length) throw new Error('name who to share with');
      const meta = mine(person, id);
      if (!meta) throw new NotFound('no such session');
      for (const name of names) {
        const other = people.get(name);
        if (!other) throw new Error(`nobody called ${name} on this server`);
        if (meta.repo && !people.mayRead(other, meta.repo)) throw new Error(`${name} cannot read repository ${people.repoName(meta.repo)}, which this session's code comes from`);
      }
      const next = change(person.name, id, m => ({ ...m, sharedWith: [...new Set([...m.sharedWith, ...names])].sort() }));
      events?.add({ what: 'session-share', by: person.name, session: `${person.name}/${id}`, with: names });
      return summary(next);
    },

    /** Share several at once. Whoever cannot read one's repository does not get that one; the rest go. */
    shareAll(person: Reader, ids: unknown, to: unknown): SharedOne[] {
      const { metas, names } = several(person, ids, to);
      for (const name of names) {
        if (name === person.name) throw new Error('they are yours already');
        if (!people.get(name)) throw new Error(`nobody called ${name} on this server`);
      }
      return metas.map(meta => {
        const can = names.filter(n => readsRepo(n, meta.repo)), fresh = can.filter(n => !meta.sharedWith.includes(n));
        if (fresh.length) this.share(person, meta.id, fresh);
        return { id: meta.id, name: summary(meta).name, with: fresh, cannot: names.filter(n => !can.includes(n)) };
      });
    },

    /**
     * Give people a copy of their own, up to `turn` (the last one, unless said), for good: it is
     * theirs under a new id, nothing done to this session reaches it, and nobody takes it back. What came
     * after that turn is not in it (up-to-turn.ts). The intent goes only with a whole one: it may tell the rest.
     */
    copyAll(person: Reader, ids: unknown, to: unknown, turn?: unknown): SentOne[] {
      const { metas, names } = several(person, ids, to);
      if (turn !== undefined && metas.length > 1) throw new Error('a turn is of one session: send that one by itself');
      for (const name of names) {
        if (name === person.name) throw new Error('it is yours already');
        if (!people.get(name)) throw new Error(`nobody called ${name} on this server`);
      }
      const made = metas.map(meta => {
        const last = meta.recorded?.turns ?? 0, n = turn === undefined ? last : Number(turn);
        return { meta, n, whole: n === last };
      });
      if (turn === undefined && made.some(({ n }) => !n)) throw new Error('a session with no turns has nothing to send');
      return made.map(({ meta, n, whole }) => {
        const held = shelf.get(fileKey(person.name, meta.id, meta.versions.at(-1)!.sha256));
        if (!held) throw new NotFound('no such version');
        const bytes = whole ? held : upToTurn(held, n), sha256 = createHash('sha256').update(bytes).digest('hex');
        const was = summary(meta), can = names.filter(name => readsRepo(name, meta.repo)), already: string[] = [], got: string[] = [];
        for (const name of can) {
          if (shelf.children(`sessions/${name}`).some(x => { const m = load(name, x).meta; return m?.copied?.from === person.name && m.versions[0].sha256 === sha256; })) { already.push(name); continue; }
          const id = randomUUID(), at = now().toISOString();
          shelf.put(fileKey(name, id, sha256), bytes);
          change(name, id, () => ({ owner: name, recordedBy: was.recordedBy, id, repo: meta.repo, name: was.named ? was.name : undefined, named: was.named, tags: [], intent: whole ? was.intent : null,
            recorded: readShareFile(bytes).recorded, created: at, versions: [{ n: 1, at, bytes: bytes.length, sha256 }], sharedWith: [], copied: { from: person.name, session: was.recordedAs, turn: n, whole, at } }));
          change(person.name, meta.id, m => ({ ...m, sent: [...(m.sent ?? []), { to: name, turn: n, at }] }));
          events?.add({ what: 'session-copy', by: person.name, session: `${name}/${id}`, from: `${person.name}/${meta.id}`, turn: n });
          got.push(name);
        }
        return { id: meta.id, name: was.name, turn: n, to: got, cannot: names.filter(name => !can.includes(name)), already };
      });
    },

    unshareAll(person: Reader, ids: unknown, from: unknown): UnsharedOne[] {
      const { metas, names } = several(person, ids, from);
      return metas.map(meta => {
        const had = names.filter(n => meta.sharedWith.includes(n));
        if (had.length) this.unshare(person, meta.id, had);
        return { id: meta.id, name: summary(meta).name, without: had };
      });
    },

    unshare(person: Reader, id: string, names: string[]): Session {
      if (!mine(person, id)) throw new NotFound('no such session');
      const next = change(person.name, id, m => ({ ...m, sharedWith: m.sharedWith.filter(n => !names.includes(n)) }));
      events?.add({ what: 'session-unshare', by: person.name, session: `${person.name}/${id}`, with: names });
      return summary(next);
    },

    /** What a person owns, for a removal: enough to choose a new owner, nothing of what it says. */
    ownedBy(name: string): OwnedSession[] {
      if (!PERSON.test(name)) return [];
      return (shelf.children(`sessions/${name}`).map(id => load(name, id).meta).filter(Boolean) as Meta[]).map(({ id, repo, sharedWith }) => ({ id, repo, sharedWith }));
    },

    /**
     * Give a session to a new owner: every version and its name, tags and intent, as they are. Its
     * readers stay. It is whole under the new owner before anything of the old one goes, so
     * stopping halfway loses nothing, and doing it again finishes it. If the new owner already has
     * another session with this id, the one that arrives gets a number after its id. `handoff`: the
     * handoff it moves in; `keepReader`: the old owner can still read it.
     */
    transfer(from: string, id: string, to: string, by: string, { handoff, keepReader = false }: { handoff?: string; keepReader?: boolean } = {}): { owner: string; id: string } {
      const { meta } = load(from, id);
      if (!meta) throw new NotFound('no such session');
      const source = `${from}/${id}`, files = filesOf(meta);
      let target = id, there: Meta | undefined;
      for (let n = 2; (there = load(to, target).meta); n++) {
        const last = there.handed?.at(-1);
        if (last?.session === source && files.every(f => filesOf(there!).includes(f))) break;  // already moved, not yet cleared here
        target = `${id.slice(0, 110)}-${n}`;
      }
      if (!there) {
        for (const sha256 of files) {
          const bytes = shelf.get(fileKey(from, id, sha256));
          if (!bytes) throw new Error(`the server lacks a version of ${source}`);
          shelf.put(fileKey(to, target, sha256), bytes);
        }
        change(to, target, () => ({ ...meta, id: target, owner: to, recordedBy: meta.recordedBy ?? from,
          handed: [...(meta.handed ?? []), { session: source, from, to, by, at: now().toISOString(), ...(handoff ? { handoff } : {}) }],
          sharedWith: [...meta.sharedWith.filter(n => n !== to && n !== from), ...(keepReader ? [from] : [])].sort() }));
        events?.add({ what: 'session-owner', by, session: `${to}/${target}`, from: source, unshared: !meta.sharedWith.length, ...(handoff ? { handoff } : {}) });
      }
      for (const sha256 of files) shelf.delete(fileKey(from, id, sha256));
      shelf.delete(metaKey(from, id));
      return { owner: to, id: target };
    },

    /** The id a session has with its new owner after a handoff; not moved yet: what `move` gives, or undefined. */
    movedIn(to: string, handoff: string, source: string, move?: () => string): string | undefined {
      const [from, id] = source.split('/');
      if (load(from, id).meta) { if (move) return move(); }
      return shelf.children(`sessions/${to}`).find(x => { const last = load(to, x).meta?.handed?.at(-1); return last?.handoff === handoff && last.session === source; });
    },

    /** What a handoff shows before it is accepted: which session, not what it says (beyond its name). */
    peek(owner: string, id: string): Peek | undefined {
      const { meta } = load(owner, id);
      if (!meta) return undefined;
      const { name, recordedBy, recordedAs, repo, recorded, latest, sharedWith } = summary(meta);
      return { owner, id, name, recordedBy, recordedAs, repo, turns: recorded.turns ?? 0, startedAt: recorded.startedAt, pushedAt: latest.at, unshared: !sharedWith.length };
    },

    /** Who it is shared with now. */
    readers(owner: string, id: string): string[] { return load(owner, id).meta?.sharedWith ?? []; },

    canRead(person: Reader, owner: string, id: string): boolean { return mayRead(person, load(owner, id).meta); },

    /** The person has left: nothing stays shared with their name. */
    unshareEverywhere(name: string, by: string): void {
      for (const owner of shelf.children('sessions').filter(o => PERSON.test(o))) {
        for (const id of shelf.children(`sessions/${owner}`)) {
          if (!load(owner, id).meta?.sharedWith.includes(name)) continue;
          change(owner, id, m => ({ ...m, sharedWith: m.sharedWith.filter(n => n !== name) }));
          events?.add({ what: 'session-unshare', by, session: `${owner}/${id}`, with: [name] });
        }
      }
    },

    /** Gone at once: every version's bytes and the session itself (own sessions share nothing). */
    delete(person: Reader, id: string): { deleted: string } {
      const { meta } = load(person.name, id);
      if (!meta) throw new NotFound('no such session');
      for (const sha256 of filesOf(meta)) shelf.delete(fileKey(person.name, id, sha256));
      shelf.delete(metaKey(person.name, id));
      events?.add({ what: 'session-delete', by: person.name, session: `${person.name}/${id}`, with: meta.sharedWith, ...(meta.opened ? { repo: meta.repo } : {}) });
      return { deleted: `${person.name}/${id}` };
    },
  };
}
