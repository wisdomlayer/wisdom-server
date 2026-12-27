// Search over the five levels: pull request → commit → session → turn → code change. Here: what
// each leads to (up, down, earlier, later), so whoever searches can go on from any result, and filters
// that need no words (a file, a date, what failed, what no recorded step made). And words: every level
// is searched at once, in the index words.ts keeps, and what is found is put together from the top.
//
// Every answer is put together from what the person may read at that moment: a session or
// a repository they cannot read is not there, and is not counted either. What is kept between answers is
// kept in memory only, by item and version, and goes when its item goes. Decisions stand beside the levels
//: found by their words among the rest, each with its state, what is only proposed marked as that. What the code host says is asked
// of commits.ts, which holds it a few minutes and never stores it.
import type { CitedTurn, Commit, Decision, DecisionText, Found, FoundList, Level, Links, Person, SearchPage, Snippet } from './api.d.ts';
import { linkOf, list, recordOf, recordsOf } from './commit-records.ts';
import type { ProjectCommits } from './commits.ts';
import { turnsOf, type Decisions, type TurnSource } from './decisions.ts';
import type { Events } from './events.ts';
import type { Said } from './host-text.ts';
import { HostUnreachable, type PullBehind } from './hosts/github.ts';
import { citedTurns } from './intent.ts';
import { lastPoint } from './last-point.ts';
import { readSession, type Outline, type OutlineChange, type OutlineTurn, type SessionText } from './outline.ts';
import type { People } from './people.ts';
import type { prIntents } from './pr-intent.ts';
import { NotFound, type Sessions } from './sessions.ts';
import { oneLine } from './share-file.ts';
import { BadRequest, Refused, type TeamData } from './team-data.ts';
import { askedIn, wordIndex, type Doc, type WordHit } from './words.ts';
import type { SessionMeta } from './wisdom-formats.d.ts';

const LEVELS: Level[] = ['pull', 'commit', 'session', 'turn', 'change'];
const MOST_SHOWN = 100;     // in one direction from one thing
const MOST_BESIDE = 10;     // earlier or later changes of the same file
const MOST_NAMED = 8;       // in a message that says what a short name could mean
const MOST_INSIDE = 3;      // of the best matches a result holds
const MOST_COMMAND = 400;   // of each command in the index: past that it is a script, and what it wrote is there as code
const AGREES = 0.25;        // how much another level that has the words too adds: more, and large pull requests win by size
const TRIES = 5;            // things may arrive while others are being read

/** What a record says of one commit. `last`: each session's last point; the changes by session and position. */
interface Made {
  sha: string;
  subject: string;
  at?: string;
  guide?: string;
  sessions: { key: string; id: string; last?: number }[];
  changes: { session: string; position: string; path: string; operation: string }[];
  unrecorded: { path: string; pieces: number }[];
}
/** What the records and links of one repository say, both ways. */
interface Work { made: Map<string, Made>; into: Map<string, string[]>; pulls: Map<string, number>; known: Set<string>; commitsOf: Map<string, string[]> }
/** A session as this person sees it: of the copies they may read, the one with the most turns. */
interface Seen {
  /** `<recorder>/<id>` where a commit's record or the team's copy says who recorded it. */
  key: string;
  id: string;
  repo?: string;
  name: string;
  by: string[];
  /** Other names it goes by: a private copy's own id, with and without its owner. */
  also: string[];
  /** Missing: a commit's record names it, but no copy of it is here. */
  open?: Found['open'];
  /** Everyone who reads its repository can read it up to this turn: it went with commits, or was opened for a decision. */
  everyone: number;
  outline: Outline;
  /** Where its words are in the index: its turns and changes, and what its owners say of it. */
  text?: string;
  about: string[];
  /** Turns its intent rests on. */
  cited: Set<number>;
}
interface Graph { repos: string[]; work: Map<string, Work>; sessions: Map<string, Seen>; twice: Set<string> }
type Node =
  | { level: 'pull'; repo: string; number: number }
  | { level: 'commit'; repo: string; sha: string }
  | { level: 'session'; s: Seen }
  | { level: 'turn'; s: Seen; turn: OutlineTurn }
  | { level: 'change'; s: Seen; change: OutlineChange };
/** What a decision says now, or, with `p`, what an open proposal would have it say. */
interface Decided { level: 'decision'; repo: string; d: Omit<Decision, 'linkedFrom'>; p?: Decision['proposals'][number] }
interface Hint { subject: string; at?: string; author?: string }
interface Query { words?: string; within?: string; repo?: string; file?: string; since?: string; until?: string; by?: string; failed?: boolean; unexplained?: boolean; level?: string; page: number; per: number }
/** A turn someone can open. `everyone`: so can all who read the project that asks. */
export interface OpenTurn extends TurnSource { name: string; repo?: string; open: NonNullable<Found['open']>; everyone: boolean }
export type Search = ReturnType<typeof searchLevels>;

const time = (at: string | undefined) => Date.parse(at ?? '') || 0;
const newest = <T extends { at?: string }>(a: T, b: T) => time(b.at) - time(a.at);
/** Is this file the one named, or in the folder named? `src/pay` is also `src/pay.ts`, and what it was called as `src/pay.js`. */
const isUnder = (file: string, named: string) => slashed(file).includes(named) || slashed(file.replace(/\.[^./\\]+$/, '')).endsWith(named);
const slashed = (path: string) => `/${path.replaceAll('\\', '/').replace(/^(\.\/)+|^\/+|\/+$/g, '')}/`;
const breathe = () => new Promise(resolve => setImmediate(resolve));  // others are answered in between
const sessionKey = (repo: string | undefined, key: string) => `${repo ?? ''} ${key}`;
const placeOf = (c: { position: string; path: string }) => `${c.position}:${c.path}`;

export function searchLevels({ team, sessions, people, events, commits, pullIntents, decisions, connected = () => [] }: { team: TeamData; sessions: Sessions; people: People; events: Events; commits?: ProjectCommits; pullIntents?: ReturnType<typeof prIntents>; decisions: Decisions; connected?: () => string[] }) {
  const held = new Map<string, { version: string; value: unknown }>(), index = wordIndex();
  const drop = (label: string) => { held.delete(label); index.drop(label); };
  const dropAll = (start: string) => { for (const label of [...held.keys()]) if (label.startsWith(start)) drop(label); };
  events.on(e => {
    if (e.what === 'session-delete' || e.what === 'session-owner') { const gone = e.what === 'session-delete' ? e.session : e.from; for (const kind of ['own', 'about', 'opened']) drop(`${kind} ${gone}`); }
    else if (e.what === 'pr-intent' || e.what === 'pr-intent-clear') drop(`intents ${e.repo}`);
    else if (e.what === 'decision-delete') dropAll(`decision ${e.repo} D-${e.decision} `);
    else if (e.what === 'disconnect') { commits?.text.drop(e.repo as string); dropAll(`host ${e.repo} `); dropAll(`decision ${e.repo} `); }
    else if (e.what === 'send') for (const item of list(e.remove as string[])) drop(`${e.repo} ${item}`);
  });
  /** Kept at this version, or put on `missing` to be read first. */
  function kept<T>(missing: (() => void)[], label: string, version: string, read: () => T | undefined): T | undefined {
    const there = held.get(label);
    if (there?.version === version) return there.value as T | undefined;
    missing.push(() => { let value: T | undefined; index.drop(label); try { value = read(); } catch (error) { console.error(`search cannot read ${label}: ${(error as Error).message}`); } held.set(label, { version, value }); });
    return undefined;
  }

  /** Reads a session: its outline is kept, its words go into the index. */
  function readInto(label: string, bytes: Uint8Array): Outline {
    const { outline, text } = readSession(bytes);
    index.put(label, docsOf(text));
    return outline;
  }
  const docsOf = (text: SessionText): Doc[] => [
    ...text.turns.map((t): Doc => {
      // What a tool or a subagent handed back stands where a request does, but nobody asked it.
      const asked = !t.notice && !/^<(agent-message|task-notification)\b/.test(t.request);
      return { level: 'turn', place: String(t.n), head: asked ? t.request : '', body: [asked ? '' : t.request, t.reply].filter(Boolean).join('\n'), command: t.commands.map(c => c.slice(0, MOST_COMMAND)).join('\n') };
    }),
    ...text.changes.map((c): Doc => ({ level: 'change', place: placeOf(c), head: c.path, code: c.code }))];

  /** One repository's records and links. */
  function workOf(repo: string, items: Record<string, string>, missing: (() => void)[]): Work {
    const here = team.view(repo), work: Work = { made: new Map(), into: new Map(), pulls: new Map(), known: new Set(), commitsOf: new Map() };
    for (const [item, version] of Object.entries(items)) {
      const kind = item.slice(0, item.indexOf(':')), sha = item.slice(kind.length + 1);
      if (kind === 'link') {
        const link = kept(missing, `${repo} ${item}`, version, () => linkOf(here, sha)), from = link?.from ?? [];
        work.known.add(sha);
        if (link?.pr) work.pulls.set(sha, link.pr);
        for (const f of from) { work.known.add(f); work.into.set(f, [...work.into.get(f) ?? [], sha]); }
      } else if (kind === 'record') {
        work.known.add(sha);
        const made = kept(missing, `${repo} ${item}`, version, () => {
          const read = madeOf(here, sha);
          if (read) index.put(`${repo} ${item}`, [{ level: 'commit', place: sha, head: read.subject, body: read.guide }]);
          return read && { ...read, guide: undefined };
        });
        if (!made) continue;
        work.made.set(sha, made);
        for (const c of made.changes) { const at = `${c.session} ${placeOf(c)}`; work.commitsOf.set(at, [...work.commitsOf.get(at) ?? [], sha]); }
      }
    }
    return work;
  }
  function madeOf(here: ReturnType<TeamData['view']>, sha: string): Made | undefined {
    const record = recordOf(here, sha);
    if (!record || record.newer) return undefined;
    const steps = list(record.steps), changes = new Map<string, Made['changes'][number]>(), unrecorded: Made['unrecorded'] = [];
    const keyOf = (id: string, recorder?: string) => `${recorder ?? list(record.sessions).find(s => s.id === id)?.recorder ?? record.recorder}/${id}`;
    for (const f of list(record.files)) {
      const pieces = list(f.pieces), chain = list(f.chain);
      for (const i of new Set([...chain, ...pieces.flatMap(p => list(p.steps))])) {
        const step = steps[i];
        if (step) { const c = { session: keyOf(step.session), position: step.position, path: f.path, operation: f.operation ?? 'modify' }; changes.set(`${c.session} ${placeOf(c)}`, c); }
      }
      const missing = pieces.length ? pieces.filter(p => p.unexplained || !list(p.steps).length).length : chain.length ? 0 : 1;
      if (missing) unrecorded.push({ path: f.path, pieces: missing });
    }
    return { sha, subject: String(record.commit.subject ?? ''), at: record.commit.committedAt, unrecorded, changes: [...changes.values()], guide: record.guide?.text === undefined ? undefined : String(record.guide.text),
      sessions: list(record.sessions).map(s => ({ key: keyOf(s.id, s.recorder), id: s.id, last: lastPoint(s) })) };
  }

  /** Everything the person may read, in one repository or all of them; what is not read yet goes on `missing`. */
  function look(person: Person, only: string | undefined, missing: (() => void)[]): Graph {
    const repos = [...new Set([...team.repos(), ...connected()])].filter(r => (!only || r === only) && people.mayRead(person, r));
    const g: Graph = { repos, work: new Map(), sessions: new Map(), twice: new Set() };
    const add = (s: Seen) => {
      const at = sessionKey(s.repo, s.key), there = g.sessions.get(at);
      if (!there) { g.sessions.set(at, s); return; }
      if (!there.open || s.outline.turns.length > there.outline.turns.length) Object.assign(there, { open: s.open, outline: s.outline, text: s.text });
      if (s.also.length) { there.name = s.name; there.also.push(...s.also); there.about.push(...s.about); for (const n of s.cited) there.cited.add(n); }
      there.by = [...new Set([...there.by, ...s.by])];
      there.everyone = Math.max(there.everyone, s.everyone);
    };
    const keys = new Map<string, string>();  // a private copy says which session it is, not who recorded it
    for (const repo of repos) {
      const items = team.index(repo), here = team.view(repo), work = workOf(repo, items, missing);
      g.work.set(repo, work);
      for (const made of work.made.values()) for (const s of made.sessions) {
        keys.set(sessionKey(repo, s.id), s.key);
        if (!Object.hasOwn(items, `session:${s.key}`)) add({ key: s.key, id: s.id, repo, name: s.id, by: [], also: [], everyone: 0, about: [], cited: new Set(), outline: { turns: [], failed: [], changes: [] } });
      }
      for (const [item, version] of Object.entries(items)) {
        if (!item.startsWith('session:')) continue;
        const key = item.slice(8), id = key.slice(key.indexOf('/') + 1), recorder = key.slice(0, key.indexOf('/'));
        const read = kept(missing, `${repo} ${item}`, version, () => {
          const bytes = here.file('session', key, 'session.wisdom-share');
          let meta: SessionMeta = {};
          try { meta = JSON.parse(here.file('session', key, 'meta.json')!.toString('utf8')); } catch {}
          return bytes && { outline: readInto(`${repo} ${item}`, bytes), by: meta.identity?.name };
        });
        if (!read) continue;
        keys.set(sessionKey(repo, id), key);
        add({ key, id, repo, name: read.outline.turns.find(t => t.request)?.request ?? id, by: read.by ? [read.by] : [], also: [], open: { repo, recorder, id }, everyone: read.outline.turns.length, outline: read.outline, text: `${repo} ${item}`, about: [], cited: new Set() });
      }
    }
    for (const s of [...sessions.list(person), ...sessions.list(person, 'shared')]) {
      if (only && s.repo !== only) continue;
      const own = `${s.owner}/${s.id}`, named = s.named ? s.name : '', intent = s.intent?.text ?? '';
      const outline = kept(missing, `own ${own}`, s.latest.sha256, () => { const bytes = sessions.latestBytes(s.owner, s.id); return bytes && readInto(`own ${own}`, bytes); });
      const cited = kept(missing, `about ${own}`, JSON.stringify([named, s.tags, intent]), () => { index.put(`about ${own}`, [{ level: 'session', place: '', head: [named, ...s.tags].filter(Boolean).join(' · '), intent }]); return new Set(citedTurns(intent)); });
      if (!outline) continue;
      add({ key: keys.get(sessionKey(s.repo, s.recordedAs)) ?? own, id: s.recordedAs, repo: s.repo, name: s.name, by: [s.recordedBy], also: [s.id, own], open: { owner: s.owner, id: s.id }, everyone: s.opened?.turn ?? 0, outline, text: `own ${own}`, about: [`about ${own}`], cited: new Set(cited) });
    }
    for (const s of sessions.opened(person)) {
      if (only && s.repo !== only) continue;
      const own = `${s.owner}/${s.id}`, outline = kept(missing, `opened ${own}`, s.latest.sha256, () => { const bytes = sessions.openedBytes(s.owner, s.id); return bytes && readInto(`opened ${own}`, bytes); });
      if (outline) add({ key: keys.get(sessionKey(s.repo, s.recordedAs)) ?? own, id: s.recordedAs, repo: s.repo, name: s.name, by: [s.recordedBy], also: [s.id, own], open: { owner: s.owner, id: s.id }, everyone: s.opened!.turn, outline, text: `opened ${own}`, about: [], cited: new Set() });
    }
    // A session a record names, with no copy here: the changes the record itself tells of.
    for (const [repo, work] of g.work) for (const made of work.made.values()) for (const { session, ...c } of made.changes) {
      const s = g.sessions.get(sessionKey(repo, session));
      if (s && !s.open && !s.outline.changes.some(x => placeOf(x) === placeOf(c))) s.outline.changes.push({ ...c, turn: Number(/^t(\d+)/.exec(c.position)?.[1]) || undefined, added: 0, removed: 0, at: made.at });
    }
    const ids = new Set<string>();
    for (const s of g.sessions.values()) (ids.has(s.id) ? g.twice : ids).add(s.id);
    return g;
  }
  /** The same, once everything it needs has been read; who may read what is asked again after the last of it. */
  async function graph(person: Person, only?: string): Promise<Graph> {
    for (let tries = 0; ; tries++) {
      const missing: (() => void)[] = [], g = look(person, only, missing);
      if (!missing.length || tries >= TRIES) return g;
      for (const read of missing) { read(); await breathe(); }
    }
  }

  // What each thing looks like in an answer.
  const nameOf = (g: Graph, s: Seen) => g.twice.has(s.id) ? s.key : s.id;
  const inRepo = (repo: string | undefined) => repo ? { repo, repoName: people.repoName(repo) } : {};
  const foundSession = (g: Graph, s: Seen, upTo?: number): Found => ({ level: 'session', ref: nameOf(g, s), title: oneLine(s.name), ...inRepo(s.repo), at: s.outline.turns.at(-1)?.at, by: s.by[0],
    turns: s.outline.turns.length, ...(upTo ? { upTo } : {}), ...(s.open ? { open: s.open } : { here: false }) });
  const foundTurn = (g: Graph, s: Seen, t: OutlineTurn): Found => {
    const failed = s.outline.failed.filter(c => c.turn === t.n).map(({ turn, ...c }) => c);
    return { level: 'turn', ref: `${nameOf(g, s)}/t${t.n}`, title: oneLine(t.request) || '(no text)', ...inRepo(s.repo), at: t.at, by: s.by[0], ...(failed.length ? { failed } : {}), open: s.open };
  };
  const foundChange = (g: Graph, s: Seen, c: OutlineChange): Found => ({ level: 'change', ref: `${nameOf(g, s)}/${placeOf(c)}`, title: c.path, ...inRepo(s.repo), at: c.at, by: s.by[0], path: c.path, operation: c.operation, ...(c.turn ? { turn: c.turn } : {}),
    ...(c.git ? { git: c.git } : {}), ...(s.open ? { added: c.added, removed: c.removed, open: s.open } : { here: false }) });
  const foundCommit = (g: Graph, repo: string, sha: string, { hint, turn }: { hint?: Hint; turn?: number } = {}): Found => {
    const work = g.work.get(repo), made = work?.made.get(sha), became = work?.into.get(sha);
    return { level: 'commit', ref: sha, title: made?.subject || hint?.subject || sha.slice(0, 10), ...inRepo(repo), at: made?.at ?? hint?.at, by: hint?.author || undefined, recorded: !!made || recordsOf(team.view(repo), sha).records.length > 0,
      ...(turn ? { turn } : {}), ...(became ? { became } : {}), ...(made?.unrecorded.length ? { unrecorded: made.unrecorded } : {}) };
  };
  const foundPull = (repo: string, p: { number: number; title: string; state: Found['state']; at?: string; author?: string }): Found => ({ level: 'pull', ref: `#${p.number}`, title: p.title, ...inRepo(repo), at: p.at, by: p.author, state: p.state });
  const listed = (items: Found[], most = MOST_SHOWN): FoundList => ({ total: items.length, items: items.slice(0, most) });

  /** The commits whose records tell how this one came to be: itself, or those it was made from. */
  const behind = (repo: string, sha: string, landed?: Commit['cameFrom']) => recordsOf(team.view(repo), sha, landed).records.map(r => r.sha);
  /** Where a session stood at each commit it is behind, latest first. */
  const endsOf = (g: Graph, s: Seen): { sha: string; last?: number }[] => [...g.work.get(s.repo!)?.made.values() ?? []]
    .flatMap(made => made.sessions.filter(x => x.key === s.key).map(x => ({ sha: made.sha, last: x.last, at: made.at })))
    .sort((a, b) => (b.last ?? 0) - (a.last ?? 0) || newest(a, b));
  /** The first commits made at or after this turn: the ones it went into. */
  const endsAfter = (g: Graph, s: Seen, n: number) => {
    const later = endsOf(g, s).filter(e => e.last && e.last >= n), first = Math.min(...later.map(e => e.last!));
    return later.filter(e => e.last === first);
  };
  const commitsWith = (g: Graph, s: Seen, c: OutlineChange) => g.work.get(s.repo!)?.commitsOf.get(`${s.key} ${placeOf(c)}`) ?? [];
  /** What some commits hold together: each session up to its latest last point, and the changes. */
  function heldBy(g: Graph, repo: string, shas: Iterable<string>): { sessions: Map<Seen, number | undefined>; changes: { s: Seen; change: OutlineChange }[] } {
    const upTo = new Map<Seen, number | undefined>(), changes = new Map<string, { s: Seen; change: OutlineChange }>(), work = g.work.get(repo);
    for (const sha of shas) {
      const made = work?.made.get(sha);
      for (const x of made?.sessions ?? []) { const s = g.sessions.get(sessionKey(repo, x.key)); if (s) upTo.set(s, Math.max(upTo.get(s) ?? 0, x.last ?? 0) || undefined); }
      for (const { session, ...c } of made?.changes ?? []) {
        const s = g.sessions.get(sessionKey(repo, session)), at = `${session} ${placeOf(c)}`;
        if (s && !changes.has(at)) changes.set(at, { s, change: s.outline.changes.find(x => placeOf(x) === placeOf(c)) ?? { ...c, added: 0, removed: 0, at: made!.at } });
      }
    }
    return { sessions: upTo, changes: [...changes.values()] };
  }

  const needHost = (): ProjectCommits => { if (!commits) throw new Refused('no code host is set up on this server, so it knows no pull requests'); return commits; };
  /** What the host says of a commit no record or link names; undefined: no such commit there. */
  async function asked(repo: string, sha: string): Promise<Commit | undefined> {
    try { return await commits?.get(repo, sha); } catch (error) { if (error instanceof NotFound) return undefined; throw error; }
  }
  const tooMany = (text: string, names: string[]) => new BadRequest(`${text} could be ${names.slice(0, MOST_NAMED).join(', ')}${names.length > MOST_NAMED ? ` and ${names.length - MOST_NAMED} more` : ''}: write more of it, or say which repository`);

  /** What a person or an agent means by #8, d352652, 74387cab, 74387cab/t5, 74387cab/t5/c2 or 74387cab/t5/c2:src/a.ts. */
  async function resolve(g: Graph, text: string): Promise<Node> {
    const ref = text.trim(), nothing = () => new NotFound(`nothing you can read here is called ${ref.slice(0, 200)}`);
    const number = /^#?([1-9]\d{0,5})$/.exec(ref)?.[1];
    if (number) {
      needHost();
      if (!g.repos.length) throw nothing();
      if (g.repos.length > 1) throw new BadRequest(`${ref} is a pull request's number: say which repository`);
      return { level: 'pull', repo: g.repos[0], number: Number(number) };
    }
    const [, head, scope, call, path] = /^(.+?)(?:\/(t\d+|a\d+|outside)(?:\/(c\d+))?(?::(.+))?)?$/s.exec(ref) ?? [];
    if (!head || head.length < 4) throw new BadRequest('say what to start from: a pull request (#8), a commit, a session, or a place in one (74387cab/t5, 74387cab/t5/c2)');
    const all = [...g.sessions.values()], names = (s: Seen) => [s.id, s.key, ...s.also];
    const exact = all.filter(s => names(s).includes(head)), found = exact.length ? exact : all.filter(s => names(s).some(n => n.startsWith(head)));
    const shas = scope || exact.length || !/^[0-9a-f]{7,64}$/.test(head) ? [] : [...g.work].flatMap(([repo, w]) => [...w.known].filter(sha => sha.startsWith(head)).map(sha => ({ repo, sha })));
    if (found.length + shas.length > 1) throw tooMany(head, [...shas.map(c => `commit ${c.sha.slice(0, 12)} in ${people.repoName(c.repo)}`), ...found.map(s => `session ${s.key}`)]);
    if (shas.length) return { level: 'commit', ...shas[0] };
    if (!found.length) {
      if (!scope && commits && /^[0-9a-f]{7,64}$/.test(head)) for (const repo of g.repos) { const c = await asked(repo, head); if (c) return { level: 'commit', repo, sha: c.sha }; }
      throw nothing();
    }
    const s = found[0], position = call ? `${scope}/${call}` : scope;
    if (!scope) return { level: 'session', s };
    const turn = (n: number | undefined) => s.outline.turns.find(t => t.n === n);
    if (/^t/.test(scope) && !call && !path) { const t = turn(Number(scope.slice(1))); if (!t) throw nothing(); return { level: 'turn', s, turn: t }; }
    const changes = s.outline.changes.filter(c => c.position === position && (!path || c.path === path));
    if (changes.length > 1) throw tooMany(ref, changes.map(c => `${head}/${placeOf(c)}`));
    if (changes.length) return { level: 'change', s, change: changes[0] };
    // A call that changed no file: the turn it ran in is the nearest there is.
    const t = path ? undefined : turn(/^t/.test(scope) ? Number(scope.slice(1)) : s.outline.failed.find(c => c.position === position)?.turn);
    if (!t) throw nothing();
    return { level: 'turn', s, turn: t };
  }

  async function follow(g: Graph, node: Node): Promise<Links> {
    const none = listed([]);
    if (node.level === 'pull') {
      const p = await needHost().pull(node.repo, node.number);
      return { item: foundPull(node.repo, p), up: none, down: listed(p.commits.map(c => foundCommit(g, node.repo, c.sha, { hint: c }))), earlier: none, later: none };
    }
    if (node.level === 'commit') {
      const { repo, sha } = node, work = g.work.get(repo), link = linkOf(team.view(repo), sha);
      const said = work?.made.has(sha) ? undefined : await asked(repo, sha), came = link ?? said?.cameFrom;
      const { pulls, silent } = await commits?.pullsFor(repo, [sha]) ?? { pulls: new Map() };
      const { sessions: from, changes } = heldBy(g, repo, behind(repo, sha, came));
      const p = pulls.get(sha), commit = (x: string) => foundCommit(g, repo, x);
      return { item: { ...foundCommit(g, repo, sha, { hint: said }), recorded: from.size > 0 || !!work?.made.has(sha) },
        up: listed(p ? [foundPull(repo, p)] : came?.pr ? [{ level: 'pull', ref: `#${came.pr}`, title: `Pull request #${came.pr}`, ...inRepo(repo) }] : []),
        down: listed([...[...from].map(([s, upTo]) => foundSession(g, s, upTo)), ...changes.map(({ s, change }) => foundChange(g, s, change))]),
        earlier: listed((came?.from ?? []).map(commit)), later: listed((work?.into.get(sha) ?? []).map(commit)), ...(silent ? { silent } : {}) };
    }
    const { s } = node, up = (ends: { sha: string; last?: number }[]) => ends.map(e => foundCommit(g, s.repo!, e.sha, { turn: e.last }));
    if (node.level === 'session') return { item: foundSession(g, s), up: listed(up(endsOf(g, s))),
      // Without a copy here there are no turns to show, only the changes the records tell of.
      down: listed(s.open ? s.outline.turns.map(t => foundTurn(g, s, t)) : s.outline.changes.map(c => foundChange(g, s, c))), earlier: none, later: none };
    if (node.level === 'turn') {
      const beside = (n: number) => listed(s.outline.turns.filter(t => t.n === n).map(t => foundTurn(g, s, t)));
      return { item: foundTurn(g, s, node.turn), up: listed([foundSession(g, s), ...up(endsAfter(g, s, node.turn.n))]),
        down: listed(s.outline.changes.filter(c => c.turn === node.turn.n).map(c => foundChange(g, s, c))), earlier: beside(node.turn.n - 1), later: beside(node.turn.n + 1) };
    }
    const { change } = node, turn = s.outline.turns.find(t => t.n === change.turn);
    // Every change of that file the person may read, in every session of the repository, in the order they were made.
    const history = [...g.sessions.values()].filter(x => x.repo === s.repo && (s.repo || x === s)).flatMap(x => x.outline.changes.filter(c => c.path === change.path).map(c => ({ s: x, c, at: c.at })))
      .sort((a, b) => newest(b, a)), here = history.findIndex(h => h.s === s && placeOf(h.c) === placeOf(change));
    const show = (some: typeof history) => listed(some.map(h => foundChange(g, h.s, h.c)), MOST_BESIDE);
    return { item: foundChange(g, s, change), up: listed([turn ? foundTurn(g, s, turn) : foundSession(g, s), ...commitsWith(g, s, change).map(sha => foundCommit(g, s.repo!, sha))]),
      down: none, earlier: show(history.slice(0, here).reverse()), later: show(history.slice(here + 1)) };
  }

  /**
   * The turn a decision cites, if it is in what this person may read. A session is named by the id it was
   * recorded under, which a new owner or a copy does not change; the start of one is enough to propose.
   */
  function citedTurn(g: Graph, repo: string, { session, turn }: TurnSource): { s: Seen; turn: OutlineTurn } | undefined {
    const all = [...g.sessions.values()].filter(s => s.open), exact = all.filter(s => s.id === session || s.also.includes(session)), found = exact.length ? exact : all.filter(s => s.id.startsWith(session));
    const ids = [...new Set(found.map(s => s.id))];
    if (ids.length > 1) throw new BadRequest(`session ${session} could be ${ids.slice(0, MOST_NAMED).join(', ')}: write more of it`);
    // Where several people's sessions have one id: this project's before others, what everyone in it can read before the rest, and what went with its commits before a private push.
    const rank = (s: Seen) => (s.repo === repo ? 4 : 0) + (turn <= s.everyone ? 2 : 0) + ('recorder' in s.open! ? 1 : 0);
    return found.sort((a, b) => rank(b) - rank(a)).flatMap(s => s.outline.turns.filter(t => t.n === turn).map(t => ({ s, turn: t })))[0];
  }
  const cited = ({ s, turn }: { s: Seen; turn: OutlineTurn }): CitedTurn => ({ session: s.id, turn: turn.n, request: oneLine(turn.request) || '(no text)', at: turn.at, by: s.by[0], open: s.open! });

  const foundDecision = ({ repo, d, p }: Pick<Decided, 'repo' | 'd' | 'p'>): Found => {
    const now = p ? undefined : d.versions.at(-1), from = p ?? d.proposals.at(-1)!;
    return { level: 'decision', ref: `D-${d.number}`, title: (now ?? from.drafts.at(-1)!).title, ...inRepo(repo), at: now?.at ?? from.drafts.at(-1)!.at, by: now?.by ?? from.by, state: p ? 'proposed' : d.state, ...(p ? { proposal: p.number } : {}) };
  };
  /** The words of what holds now and of what is proposed, put into the index where they changed: which label is what. */
  function decidedIn(person: Person, only?: string): Map<string, Decided> {
    const out = new Map<string, Decided>(), repos = new Set<string>();
    for (const { repo, stamp, d } of decisions.toFind(person, only)) {
      repos.add(repo);
      const put = (label: string, version: string, { title, alsoKnownAs = [], points, turnedDown = [] }: DecisionText, of: Decided) => {
        out.set(label, of);
        if (held.get(label)?.version === version) return;
        held.set(label, { version, value: undefined });
        index.put(label, [{ level: 'decision', place: '', head: title, intent: alsoKnownAs.join(' · '), body: points.map(p => [p.text, p.why].filter(Boolean).join(' ')).join('\n'), command: turnedDown.join('\n') }]);
      };
      if (d.state === 'current') put(`decision ${repo} D-${d.number} `, stamp, d.versions.at(-1)!, { level: 'decision', repo, d });
      for (const p of d.proposals) if (p.state === 'open') put(`decision ${repo} D-${d.number} P-${p.number}`, stamp, p.drafts.at(-1)!, { level: 'decision', repo, d, p });
    }
    for (const label of [...held.keys()]) if (label.startsWith('decision ') && repos.has(label.split(' ')[1]) && !out.has(label)) drop(label);
    return out;
  }

  /** A decision's own links: the turns it came from, what carries it out, and what it replaced or was replaced by. */
  async function followDecision(person: Person, g: Graph, repo: string, d: Decision): Promise<Links> {
    const found = (d: Decision) => foundDecision({ repo, d });
    const text = d.versions.at(-1) ?? d.proposals.at(-1)!.drafts.at(-1)!, to = (type: string) => text.links.filter(l => l.type === type).map(l => l.to);
    // One that was deleted is not there any more.
    const others = (refs: string[]) => refs.flatMap(ref => { try { return [found(decisions.get(person, repo, Number(ref.slice(2))))]; } catch (error) { if (error instanceof NotFound) return []; throw error; } });
    const turns = turnsOf(text.points).flatMap(source => citedTurn(g, repo, source) ?? []), pulls = to('carried-out-by'), said = pulls.length ? await commits?.text.of(repo) : undefined;
    return { item: found(d), down: listed(turns.map(({ s, turn }) => foundTurn(g, s, turn))), earlier: listed(others(to('replaces'))), later: listed(others(d.replacedBy ? [d.replacedBy] : [])),
      up: listed(pulls.map((ref): Found => { const p = said?.pulls.get(Number(ref.slice(1))); return p ? foundPull(repo, p) : { level: 'pull', ref, title: `Pull request ${ref}`, ...inRepo(repo) }; })), ...(said?.silent ? { silent: said.silent } : {}) };
  }

  /** What to look in: some commits with their history, or one session, or one turn of it. */
  interface Inside { shas: { repo: string; sha: string }[]; sessions: Map<Seen, number | undefined>; turn?: number; changes?: Set<OutlineChange> }
  async function insideOf(g: Graph, node: Node, hints: Map<string, Hint>): Promise<Inside> {
    if (node.level === 'change') throw new BadRequest('a change holds nothing more: look in its turn, its session or its commit');
    if (node.level === 'session' || node.level === 'turn') return { sessions: new Map([[node.s, undefined]]), ...(node.level === 'turn' ? { turn: node.turn.n } : {}), shas: endsOf(g, node.s).map(e => ({ repo: node.s.repo!, sha: e.sha })) };
    const heads: { sha: string; came?: Commit['cameFrom'] }[] = [];
    if (node.level === 'pull') for (const c of (await needHost().pull(node.repo, node.number)).commits) { heads.push({ sha: c.sha }); hints.set(`${node.repo} ${c.sha}`, c); }
    else { const said = g.work.get(node.repo)?.made.has(node.sha) ? undefined : await asked(node.repo, node.sha); heads.push({ sha: node.sha, came: said?.cameFrom }); if (said) hints.set(`${node.repo} ${node.sha}`, said); }
    // A commit with no record at all is itself unexplained, so it stays in the list.
    const shas = [...new Set(heads.flatMap(h => { const b = behind(node.repo, h.sha, h.came); return b.length ? b : [h.sha]; }))], held = heldBy(g, node.repo, shas);
    return { shas: shas.map(sha => ({ repo: node.repo, sha })), sessions: held.sessions, changes: new Set(held.changes.map(c => c.change)) };
  }

  /** What the code host says in words, put into the index where it changed. */
  const saidAt = new Map<string, Said['pulls']>();
  async function hostWords(repo: string): Promise<Said | undefined> {
    const said = await commits?.text.of(repo);
    if (!said || saidAt.get(repo) === said.pulls) return said;
    const now = new Set<string>();
    let n = 0;
    const put = async (label: string, version: string, doc: () => Doc) => {
      now.add(label);
      if (held.get(label)?.version === version) return;
      held.set(label, { version, value: undefined });
      index.put(label, [doc()]);
      if (++n % 100 === 0) await breathe();
    };
    for (const p of said.pulls.values()) await put(`host ${repo} #${p.number}`, p.changedAt, () => ({ level: 'pull', place: String(p.number), head: p.title, body: p.body }));
    for (const c of said.commits.values()) await put(`host ${repo} ${c.sha}`, '', () => { const [subject, ...rest] = c.message.split('\n'); return { level: 'commit', place: c.sha, head: subject, body: rest.join('\n') }; });
    for (const label of [...held.keys()]) if (label.startsWith(`host ${repo} `) && !now.has(label)) drop(label);
    if (!connected().includes(repo)) dropAll(`host ${repo} `);  // disconnected meanwhile
    else saidAt.set(repo, said.pulls);
    return said;
  }
  /** The intents of a repository's pull requests: by number, in the index too. */
  function intentsOf(repo: string): number[] {
    const label = `intents ${repo}`, there = held.get(label);
    if (there) return there.value as number[];
    const all = pullIntents?.all(repo) ?? new Map(), numbers = [...all.keys()];
    index.put(label, [...all].map(([n, { text }]) => ({ level: 'pull', place: String(n), intent: text })));
    held.set(label, { version: '', value: numbers });
    return numbers;
  }

  /** What a field is called where it is shown. */
  const WHERE: Record<Level | 'decision', Record<string, string>> = {
    decision: { head: 'title', intent: 'also called', body: 'says', command: 'turned down' },
    pull: { head: 'title', intent: 'intent', body: 'description' }, commit: { head: 'subject', body: 'message' }, session: { head: 'name', intent: 'intent' },
    turn: { head: 'request', body: 'reply', command: 'command' }, change: { head: 'path', code: 'code' } };
  type Any = Node | Decided;
  type Hit = WordHit & { node: Any; at?: string };
  const keyOf = (n: Any) => n.level === 'decision' ? `${n.repo} D-${n.d.number}${n.p ? ` P-${n.p.number}` : ''}` : n.level === 'pull' ? `${n.repo} #${n.number}` : n.level === 'commit' ? `${n.repo} ${n.sha}` : `${sessionKey(n.s.repo, n.s.key)}${n.level === 'turn' ? `/t${n.turn.n}` : n.level === 'change' ? `/${placeOf(n.change)}` : ''}`;

  /**
   * What holds these words, best first. All levels are looked through at once; a result is the highest
   * thing a match belongs to (its pull request, else its commit, else its session), or what `level`
   * says, or, inside something, the matches as they are. It carries the best matches it holds.
   */
  async function byWords(person: Person, q: Query & { words: string; level?: Level | 'decision' }): Promise<SearchPage> {
    const mine = [...new Set([...team.repos(), ...connected()])].filter(r => (!q.repo || r === q.repo) && people.mayRead(person, r));
    const spoken = new Map<string, Said>();
    if (commits) await Promise.all(mine.map(async r => { const said = await hostWords(r); if (said) spoken.set(r, said); }));
    const g = await graph(person, q.repo), hints = new Map<string, Hint>();
    for (const r of spoken.keys()) if (!g.repos.includes(r)) spoken.delete(r);
    const silent = [...spoken.values()].find(s => s.silent)?.silent;
    const hintOf = (repo: string, sha: string): Hint | undefined => { const c = spoken.get(repo)?.commits.get(sha); return c ? { subject: c.message.split('\n')[0], at: c.at, author: c.author } : hints.get(`${repo} ${sha}`); };
    const inside = q.within ? await insideOf(g, await resolve(g, q.within), hints) : undefined;
    const decided = inside ? new Map<string, Decided>() : decidedIn(person, q.repo);
    const { refs, rest } = await refsIn(g, spoken, decided, q.words), asked = askedIn(rest);

    // The filters, for each kind of thing.
    const path = q.file && slashed(q.file), named = q.by?.trim().toLowerCase(), from = time(q.since), to = q.until ? time(q.until) : Infinity;
    const inTime = (at: string | undefined) => (!q.since && !q.until) || (!!at && time(at) >= from && time(at) <= to);
    const onFile = (p: string) => !path || isUnder(p, path);
    const isNamed = (names: (string | undefined)[]) => !named || names.some(n => n?.toLowerCase().includes(named));
    const at = (n: Any) => n.level === 'decision' ? foundDecision(n).at : n.level === 'pull' ? spoken.get(n.repo)?.pulls.get(n.number)?.at : n.level === 'commit' ? g.work.get(n.repo)?.made.get(n.sha)?.at ?? hintOf(n.repo, n.sha)?.at
      : n.level === 'session' ? n.s.outline.turns.at(-1)?.at : n.level === 'turn' ? n.turn.at : n.change.at;
    function passes(n: Any): boolean {
      if (!inTime(at(n))) return false;
      if (n.level === 'decision') return !path && !q.failed && !q.unexplained && isNamed([foundDecision(n).by, n.p ? undefined : n.d.versions.at(-1)?.approvedBy]);
      if (n.level === 'pull') return !inside && !path && !q.failed && !q.unexplained && isNamed([spoken.get(n.repo)?.pulls.get(n.number)?.author]);
      if (n.level === 'commit') {
        const made = g.work.get(n.repo)?.made.get(n.sha), who = () => (made?.sessions ?? []).flatMap(x => g.sessions.get(sessionKey(n.repo, x.key))?.by ?? []);
        return !q.failed && (!inside || (!inside.turn && inside.shas.some(c => c.repo === n.repo && c.sha === n.sha))) && isNamed([hintOf(n.repo, n.sha)?.author, ...who()])
          && (q.unexplained ? !!made?.unrecorded.some(u => onFile(u.path)) : !path || !!made && [...made.changes, ...made.unrecorded].some(c => onFile(c.path)));
      }
      const { s } = n;
      if (q.unexplained || !isNamed(s.by) || (inside && !inside.sessions.has(s))) return false;
      const held = (c: OutlineChange) => onFile(c.path) && (inside?.changes ? inside.changes.has(c) : !inside?.turn || c.turn === inside.turn);
      if (n.level === 'change') return !q.failed && held(n.change);
      if (n.level === 'session') return !q.failed && !inside?.turn && (!path || s.outline.changes.some(held));
      return n.turn.n <= (inside?.sessions.get(s) ?? Infinity) && (!inside?.turn || n.turn.n === inside.turn) && (!q.failed || s.outline.failed.some(c => c.turn === n.turn.n)) && (!path || s.outline.changes.some(c => c.turn === n.turn.n && held(c)));
    }

    // Only what this person may read is looked through at all.
    const labels = new Map<string, { s: Seen } | { repo: string } | Decided>(decided);
    for (const s of g.sessions.values()) for (const label of [s.text, ...s.about]) if (label) labels.set(label, { s });
    for (const repo of g.repos) {
      for (const sha of g.work.get(repo)!.made.keys()) labels.set(`${repo} record:${sha}`, { repo });
      for (const n of spoken.get(repo)?.pulls.keys() ?? []) labels.set(`host ${repo} #${n}`, { repo });
      for (const sha of spoken.get(repo)?.commits.keys() ?? []) labels.set(`host ${repo} ${sha}`, { repo });
      if (intentsOf(repo).length) labels.set(`intents ${repo}`, { repo });
    }
    const places = new Map<Seen, Map<string, OutlineChange>>();
    const changeAt = (s: Seen, place: string) => { let all = places.get(s); if (!all) places.set(s, all = new Map(s.outline.changes.map(c => [placeOf(c), c]))); return all.get(place); };
    const nodeOf = (h: WordHit): Any | undefined => {
      const of = labels.get(h.label)!;
      if ('d' in of) return of;
      if ('repo' in of) return h.level === 'pull' ? { level: 'pull', repo: of.repo, number: Number(h.place) } : { level: 'commit', repo: of.repo, sha: h.place };
      if (h.level === 'session') return { level: 'session', s: of.s };
      if (h.level === 'turn') { const turn = of.s.outline.turns[Number(h.place) - 1]; return turn && { level: 'turn', s: of.s, turn }; }
      const change = changeAt(of.s, h.place);
      return change && { level: 'change', s: of.s, change };
    };
    const { hits: all, nowhere, weights } = index.search(asked, new Set(labels.keys()));
    const hits = all.map(h => ({ ...h, node: nodeOf(h) })).filter((h): h is Hit => !!h.node && passes(h.node)).map(h => ({ ...h, at: at(h.node) }));

    // What says more than the words alone: work that was committed, turns an intent rests on, and what is newer.
    const latest = hits.reduce((t, h) => Math.max(t, time(h.at)), 0);
    for (const h of hits) {
      const n = h.node;
      if (n.level === 'decision' && n.p) h.score *= 0.8;  // not decided yet
      if (n.level === 'change') h.score *= n.change.git ? 0.3 : commitsWith(g, n.s, n.change).length ? 1.1 : 1;
      if (n.level === 'turn') h.score *= (n.s.cited.has(n.turn.n) ? 1.15 : 1) * (n.s.outline.changes.some(c => c.turn === n.turn.n && !c.git && commitsWith(g, n.s, c).length) ? 1.1 : 1);
      if (h.at) h.score *= 1 + 0.1 * 0.5 ** ((latest - time(h.at)) / (60 * 86_400_000));
    }

    // Which result each match goes under.
    const ends = new Map<Seen, ReturnType<typeof endsOf>>();
    const endsFrom = (s: Seen) => { let e = ends.get(s); if (!e) ends.set(s, e = endsOf(g, s)); return e; };
    const pullOf = (repo: string, sha: string) => spoken.get(repo)?.pullOf.get(sha) ?? g.work.get(repo)?.pulls.get(sha);
    const topOf = (repo: string, sha: string): Node => {
      const became = g.work.get(repo)?.into.get(sha) ?? [], number = [sha, ...became].map(x => pullOf(repo, x)).find(Boolean);
      return number ? { level: 'pull', repo, number } : { level: 'commit', repo, sha: became.at(-1) ?? sha };
    };
    const commitsOf = (n: Node): { repo: string; sha: string }[] => {
      if (n.level === 'pull') return [];
      if (n.level === 'commit') return [n];
      const { s } = n, all = endsFrom(s), into = n.level === 'change' ? commitsWith(g, s, n.change) : [], last = n.level === 'change' ? n.change.turn : n.level === 'turn' ? n.turn.n : undefined;
      const later = all.filter(e => e.last && last && e.last >= last), first = Math.min(...later.map(e => e.last!));
      return (n.level === 'session' ? all.map(e => e.sha) : into.length ? into : later.filter(e => e.last === first).map(e => e.sha)).map(sha => ({ repo: s.repo!, sha }));
    };
    const each = <N extends Any>(nodes: N[]): N[] => [...new Map(nodes.map(n => [keyOf(n), n])).values()];
    function resultsOf(n: Any): Any[] {
      if (n.level === 'decision') return !q.level || q.level === n.level ? [n] : [];
      if (q.level === 'decision') return [];
      if (q.level) {
        if (LEVELS.indexOf(n.level) < LEVELS.indexOf(q.level)) return [];
        if (n.level === q.level) return [n];
        if (q.level === 'pull') return each(commitsOf(n).map(c => topOf(c.repo, c.sha))).filter(t => t.level === 'pull');
        if (q.level === 'commit') return commitsOf(n).filter(c => !inside || inside.shas.some(x => x.sha === c.sha)).map(c => ({ level: 'commit', ...c }));
      }
      if (n.level === 'pull') return [n];
      if (q.level || inside) {
        if (n.level === 'commit') return [n];
        const turn = n.level === 'change' ? n.s.outline.turns.find(t => t.n === n.change.turn) : undefined;
        return [q.level === 'session' ? { level: 'session', s: n.s } : turn ? { level: 'turn', s: n.s, turn } : n];
      }
      const tops = each(commitsOf(n).map(c => topOf(c.repo, c.sha)));
      if (n.level === 'commit') return tops;
      // A session that went into several is a result of its own; a turn or a change belongs to one.
      return tops.length && (n.level !== 'session' || tops.length === 1) ? [tops.find(t => t.level === 'pull') ?? tops[0]] : [{ level: 'session', s: n.s }];
    }
    interface Result { node: Any; hits: Hit[]; score: number; found: Set<number>; part: number }
    const results = new Map<string, Result>(), part = (found: Iterable<number>) => [...found].reduce((sum, i) => sum + weights[i], 0);
    const resultAt = (node: Any) => { const key = keyOf(node); let r = results.get(key); if (!r) results.set(key, r = { node, hits: [], score: 0, found: new Set(), part: 0 }); return r; };
    for (const h of hits) for (const node of resultsOf(h.node)) resultAt(node).hits.push(h);
    for (const r of results.values()) {
      r.hits.sort((a, b) => b.score - a.score);
      for (const h of r.hits) for (const i of h.found) r.found.add(i);
      // Its best match counts whole; the best of each other level that agrees adds to it, each less than the one before.
      r.score = [...new Map([...r.hits].reverse().map(h => [h.level, h.score])).values()].sort((a, b) => b - a).reduce((sum, s, i) => sum + s * AGREES ** i, 0);
      r.part = part(r.found);
    }
    // Something named outright (#8, a commit, a session) comes first, whatever else was typed.
    const first = inside ? [] : each(refs.filter(n => (!q.level || n.level === q.level) && passes(n))).map(resultAt), most = Math.max(0, ...[...results.values()].map(r => r.part));
    const others = [...results.values()].filter(r => !first.includes(r) && r.part >= most / 2).sort((a, b) => b.score - a.score);
    // What holds goes before the session it came from, where it has as many of the words: that is where the matter ended.
    for (const r of others.filter(r => r.node.level === 'decision' && !r.node.p)) {
      const rests = new Set(turnsOf((r.node as Decided).d.versions.at(-1)!.points).map(s => s.session)), to = others.findIndex(o => o.node.level === 'session' && rests.has(o.node.s.id) && r.part >= o.part), from = others.indexOf(r);
      if (to >= 0 && to < from) others.splice(to, 0, ...others.splice(from, 1));
    }
    const ranked = [...first, ...others], shown = ranked.slice((q.page - 1) * q.per, q.page * q.per);

    const show = (n: Any): Found => {
      if (n.level === 'decision') return foundDecision(n);
      if (n.level === 'pull') { const p = spoken.get(n.repo)?.pulls.get(n.number); return p ? foundPull(n.repo, p) : { level: 'pull', ref: `#${n.number}`, title: `Pull request #${n.number}`, ...inRepo(n.repo) }; }
      return n.level === 'commit' ? foundCommit(g, n.repo, n.sha, { hint: hintOf(n.repo, n.sha) }) : n.level === 'session' ? foundSession(g, n.s) : n.level === 'turn' ? foundTurn(g, n.s, n.turn) : foundChange(g, n.s, n.change);
    };
    const picked = shown.map(r => {
      const key = keyOf(r.node), best = [...new Map([...r.hits].reverse().map(h => [keyOf(h.node), h])).values()].sort((a, b) => b.score - a.score), enough = part(best[0]?.found ?? []) / 2;
      return { r, own: best.find(h => keyOf(h.node) === key), within: best.filter(h => keyOf(h.node) !== key && part(h.found) >= enough) };
    });
    const texts = index.snippets(asked, picked.flatMap(p => [...(p.own ? [p.own] : []), ...p.within.slice(0, MOST_INSIDE)].map(h => h.id)));
    const textOf = (h: Hit | undefined): { snippet?: Snippet } => { const s = h && texts.get(h.id); return s ? { snippet: { ...s, where: h.level === 'commit' && s.where === 'body' && !h.label.startsWith('host ') ? 'guide' : WHERE[h.level][s.where] ?? s.where } } : {}; };
    const items = picked.map(({ r, own, within }): Found => {
      const without = asked.words.filter((_, i) => !r.found.has(i)).map(w => w.text);
      return { ...show(r.node), ...(within.length ? { matches: within.length + (own ? 1 : 0) } : {}), ...textOf(own), ...(r.hits.length && without.length ? { without } : {}),
        ...(within.length ? { inside: within.slice(0, MOST_INSIDE).map(h => ({ ...show(h.node), ...textOf(h) })) } : {}) };
    });
    const read = readIn(items.flatMap(i => [i, ...i.inside ?? []]));
    if (read.length) events.add({ what: 'search', by: person.name, read });
    return { ...(q.level ? { level: q.level } : {}), page: q.page, per: q.per, pages: Math.max(1, Math.ceil(ranked.length / q.per)), total: ranked.length, items, ...(nowhere.length ? { nowhere: nowhere.map(i => asked.words[i].text) } : {}), ...(silent ? { silent } : {}) };
  }

  /** What was named outright among the words (#8, PR 8, a commit, a session, a place in one, D-3), and the words without it. */
  async function refsIn(g: Graph, spoken: Map<string, Said>, decided: Map<string, Decided>, text: string): Promise<{ refs: Any[]; rest: string }> {
    const refs: Any[] = [];
    let rest = text;
    for (const m of text.matchAll(/(?<![\w/.-])D-([1-9]\d{0,8})(?![\w-])/gi)) {
      const found = [...decided.values()].filter(x => x.d.number === Number(m[1]));
      if (found.length) { refs.push(...found); rest = rest.replace(m[0], ' '); }
    }
    for (const m of text.matchAll(/(?<![\w/.-])(?:(?:pr|pull request)\s*#?|#)([1-9]\d{0,5})(?![\w.-])|(?<![\w/.-])(?=[\w./:-]*\d)[\w-][\w./:-]{6,}/gi)) {
      let found: Node[] = [];
      if (m[1]) found = [...spoken].filter(([, s]) => s.pulls.has(Number(m[1]))).map(([repo]) => ({ level: 'pull', repo, number: Number(m[1]) }));
      else {
        const word = m[0].replace(/[.:]+$/, '');
        if (/^[0-9a-f]{7,64}$/i.test(word)) found = [...spoken].flatMap(([repo, s]) => [...s.commits.keys()].filter(sha => sha.startsWith(word.toLowerCase())).map((sha): Node => ({ level: 'commit', repo, sha })));
        if (!found.length) try { found = [await resolve(g, word)]; } catch (error) { if (!(error instanceof BadRequest || error instanceof NotFound || error instanceof HostUnreachable)) throw error; }
      }
      if (found.length) { refs.push(...found); rest = rest.replace(m[0], ' '); }
    }
    return { refs, rest };
  }

  /** Which sessions an answer showed something of, for the log. */
  const readIn = (items: Found[]) => [...new Set(items.filter(i => i.open).map(i => 'owner' in i.open! ? `${i.open.owner}/${i.open.id}` : `${i.open!.recorder}/${i.open!.id}`))];

  return {
    /** One thing, and what it leads to. */
    async links(person: Person, ref: string, repo?: string): Promise<Links> {
      const number = Number(/^\s*D-([1-9]\d{0,8})\s*$/i.exec(ref)?.[1]), has = number ? decisions.where(person, number).filter(r => !repo || r === repo) : [];
      if (number && !has.length) throw new NotFound(`nothing you can read here is called ${ref.trim()}`);
      if (has.length > 1) throw new BadRequest(`${ref} is a decision's number in ${has.map(r => people.repoName(r)).join(', ')}: say which repository`);
      // What it cites may have been recorded in another project, so for a decision all of them are looked in.
      const g = await graph(person, has.length ? undefined : repo), found = has.length ? await followDecision(person, g, has[0], decisions.get(person, has[0], number)) : await follow(g, await resolve(g, ref));
      const read = readIn([found.item, ...[found.up, found.down, found.earlier, found.later].flatMap(l => l.items)]);
      if (read.length) events.add({ what: 'search', by: person.name, read });
      return found;
    },

    /**
     * With words, see byWords. Else what the filters leave, newest first. They pick changes (a file), turns (what failed) or commits
     * (what no recorded step made); \`level\` then answers with what those belong to, each once.
     */
    async find(person: Person, { words, within, repo, file, since, until, by, failed, unexplained, level, page, per }: Query): Promise<SearchPage> {
      if (level && level !== 'decision' && !LEVELS.includes(level as Level)) throw new BadRequest(`level is ${LEVELS.join(', ')} or decision`);
      if (level === 'decision' && !words?.trim()) throw new BadRequest('decisions are found by words: write some');
      for (const at of [since, until]) if (at && !time(at)) throw new BadRequest(`not a date: ${at.slice(0, 40)}`);
      if (![words?.trim(), within, file, since, until, by, failed, unexplained].some(Boolean)) throw new BadRequest('say what to look for: words, a file, what failed, what is unexplained, a date, a person, or what to look in');
      if (failed && unexplained) throw new BadRequest('failed finds turns and unexplained finds commits: ask for one of them');
      const finds: Level = unexplained ? 'commit' : failed ? 'turn' : words || file || level === 'change' ? 'change' : 'turn', wanted = (level ?? finds) as Level;
      if (LEVELS.indexOf(wanted) > LEVELS.indexOf(finds)) throw new BadRequest(`that finds ${finds}s: level is ${LEVELS.slice(0, LEVELS.indexOf(finds) + 1).join(', ')}`);
      if (by && unexplained) throw new BadRequest('nobody is recorded behind an unexplained change: leave out who');

      if (words?.trim()) return byWords(person, { words, within, repo, file, since, until, by, failed, unexplained, level: level as Level | 'decision' | undefined, page, per });

      const g = await graph(person, repo), hints = new Map<string, Hint>();
      const path = file && slashed(file), named = by?.trim().toLowerCase(), from = time(since), to = until ? time(until) : Infinity;
      const inTime = (at: string | undefined) => (!since && !until) || (!!at && time(at) >= from && time(at) <= to);
      const onFile = (p: string) => !path || isUnder(p, path);

      const inside = within ? await insideOf(g, await resolve(g, within), hints) : undefined;

      type Hit = { at?: string; s?: Seen; turn?: OutlineTurn; change?: OutlineChange; commit?: { repo: string; sha: string } };
      let hits: Hit[] = [];
      if (finds === 'commit') {
        const all = inside?.shas ?? [...g.work].flatMap(([r, w]) => [...w.made.keys()].map(sha => ({ repo: r, sha })));
        for (const c of all) {
          const made = g.work.get(c.repo)?.made.get(c.sha), at = made?.at ?? hints.get(`${c.repo} ${c.sha}`)?.at;
          if (inTime(at) && (made ? made.unrecorded.some(u => onFile(u.path)) : !path)) hits.push({ at, commit: c });
        }
      } else for (const s of inside?.sessions.keys() ?? g.sessions.values()) {
        if (named && !s.by.some(n => n.toLowerCase().includes(named))) continue;
        const upTo = inside?.sessions.get(s) ?? Infinity;
        const mine = s.outline.changes.filter(c => onFile(c.path) && (inside?.changes ? inside.changes.has(c) : !inside?.turn || c.turn === inside.turn));
        if (finds === 'change') hits.push(...mine.filter(c => inTime(c.at)).map(change => ({ at: change.at, s, change, turn: s.outline.turns.find(t => t.n === change.turn) })));
        else hits.push(...s.outline.turns.filter(t => t.n <= upTo && (!inside?.turn || t.n === inside.turn) && inTime(t.at) && (!failed || s.outline.failed.some(c => c.turn === t.n)) && (!path || mine.some(c => c.turn === t.n)))
          .map(turn => ({ at: turn.at, s, turn })));
      }
      hits = hits.sort(newest);

      // Each hit as the level asked for, once, with how many of them it stands for.
      let silent: string | undefined;
      const out = new Map<string, { matches: number; show: () => Found }>();
      const put = (key: string, show: () => Found) => { const there = out.get(key); if (there) there.matches++; else out.set(key, { matches: 1, show }); };
      const commitsIn = (h: Hit) => (h.commit ? [h.commit] : (h.change ? commitsWith(g, h.s!, h.change) : endsAfter(g, h.s!, h.turn!.n).map(e => e.sha)).map(sha => ({ repo: h.s!.repo!, sha })))
        .filter(c => !inside?.changes || inside.shas!.some(x => x.sha === c.sha));
      const pulls = new Map<string, PullBehind>();
      if (wanted === 'pull') {
        needHost();
        const shas = Map.groupBy(hits.flatMap(commitsIn), c => c.repo);
        for (const [r, some] of shas) { const got = await commits!.pullsFor(r, [...new Set(some.map(c => c.sha))]); silent ??= got.silent; for (const [sha, p] of got.pulls) pulls.set(`${r} ${sha}`, p); }
      }
      for (const h of hits) {
        const s = h.s!, at = h.s && sessionKey(s.repo, s.key);
        if (wanted === 'change') put(`${at} ${placeOf(h.change!)}`, () => foundChange(g, s, h.change!));
        else if (wanted === 'turn') { if (h.turn) put(`${at} t${h.turn.n}`, () => foundTurn(g, s, h.turn!)); }
        else if (wanted === 'session') { if (h.s) put(at!, () => foundSession(g, s)); else for (const x of heldBy(g, h.commit!.repo, [h.commit!.sha]).sessions.keys()) put(sessionKey(x.repo, x.key), () => foundSession(g, x)); }
        else for (const c of commitsIn(h)) {
          const key = `${c.repo} ${c.sha}`, p = pulls.get(key);
          if (wanted === 'commit') put(key, () => foundCommit(g, c.repo, c.sha, { hint: hints.get(key) }));
          else if (p) put(`${c.repo} #${p.number}`, () => foundPull(c.repo, p));
        }
      }
      const all = [...out.values()], items = all.slice((page - 1) * per, page * per).map(({ matches, show }) => ({ ...show(), ...(wanted === finds ? {} : { matches }) }));
      const read = readIn(items);
      if (read.length) events.add({ what: 'search', by: person.name, read });
      return { level: wanted, page, per, pages: Math.max(1, Math.ceil(all.length / per)), total: all.length, items, ...(silent ? { silent } : {}) };
    },

    /** Which turns this person can open, for a decision of this project to cite; and for each, where, and whether everyone in the project can. */
    async opener(person: Person, repo: string): Promise<(source: TurnSource) => OpenTurn | undefined> {
      const g = await graph(person);
      return source => { const found = citedTurn(g, repo, source); return found && { session: found.s.id, turn: found.turn.n, name: oneLine(found.s.name), repo: found.s.repo, open: found.s.open!, everyone: found.s.repo === repo && found.turn.n <= found.s.everyone }; };
    },
    /** Those of the cited turns this person can open, as they are now. */
    async cited(person: Person, repo: string, sources: TurnSource[]): Promise<CitedTurn[]> {
      if (!sources.length) return [];
      const g = await graph(person), found = sources.flatMap(source => citedTurn(g, repo, source) ?? []);
      const read = readIn(found.map(({ s, turn }) => foundTurn(g, s, turn)));
      if (read.length) events.add({ what: 'search', by: person.name, read });
      return found.map(cited);
    },

    /** Reads everything once, so that the first search does not wait for it. */
    async warm(): Promise<void> {
      for (const person of people.list()) await graph(person);
      for (const repo of connected()) await hostWords(repo);
    },
  };
}
