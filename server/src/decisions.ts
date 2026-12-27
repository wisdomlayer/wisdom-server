// Decisions: what a project has decided, as it stands now. One decision answers one question in
// several points, each with its source. It changes only by a proposal that an owner of its
// folder approves, which adds a version; versions are never edited.
//
//   decisions/<repo>/<number>.json   one decision, with its versions and its proposals
//   decisions/<repo>/folders.json    the folders, and who owns each
//   decisions/<repo>/numbers.json    the last numbers given: one is never given twice
//   decisions/<repo>/imports/        what is being brought in from elsewhere (decision-import.ts)
//
// A decision and its proposals are one document because approving changes both: one write, so there is
// never an approved proposal without its version. Some checks read other decisions as well; nothing is
// awaited between them and the write, so they hold as long as one server process does all the writing.
//
// The log says who did what to which number, never what was written: deleting a decision (3.1) would
// otherwise leave its words there.
import { createHash } from 'node:crypto';
import type { ApprovedOne, CloseDecision, Considered, Decision, DecisionDifference, DecisionDraft, DecisionExport, DecisionFolders, DecisionInList, DecisionLink, DecisionList, DecisionPoint, DecisionProposal, DecisionSource, DecisionState, DecisionsWaiting, DecisionText, DecisionVersion, DeletedDecision, LinkedFrom, Person, ProposalCheck, ProposedDecision, UnownedFolder } from './api.d.ts';
import type { Among, Close, LookFor } from './close-decisions.ts';
import { decisionImports } from './decision-import.ts';
import type { Events } from './events.ts';
import { Forbidden, type People } from './people.ts';
import { NotFound } from './sessions.ts';
import { BadRequest, Refused } from './team-data.ts';
import { StampMoved, type Shelf } from './shelf/folder.ts';

const FORMAT = 1;
const REPO = /^[A-Za-z0-9._-]{8,}$/, FOLDER = /^[a-z0-9][a-z0-9-]{0,39}$/, SESSION = /^[A-Za-z0-9][\w.-]{7,199}$/;
const MAX_TITLE = 120, MAX_POINT = 500, MAX_TEXT = 2000;
const MAX_POINTS = 20, MAX_LIST = 20, MAX_DRAFTS = 50, MAX_QUESTIONS = 100, MAX_FOLDERS = 100;
const MAX_AT_ONCE = 100;
const MANY_POINTS = 10;  // from here on it may be several decisions: said, never refused

type Reader = Pick<Person, 'name' | 'admin' | 'repos' | 'github'>;
type KeptVersion = Omit<DecisionVersion, 'difference'>;
type KeptProposal = Omit<DecisionProposal, 'difference'>;
/** decisions/<repo>/<number>.json. What the API adds to it is worked out from all of them. */
interface Kept { format: number; number: number; folder: string; lastPoint: number; versions: KeptVersion[]; proposals: KeptProposal[] }
interface Held { d: Kept; stamp: string }

/** What a proposer sends. Only its shape as it should be: it is checked, whatever it is. A point with an `id` is that point, kept or changed. */
export interface DraftInput { base?: number; text?: { title?: string; points?: { id?: number; text?: string; why?: string; sources?: DecisionSource[] }[]; turnedDown?: string[]; alsoKnownAs?: string[]; links?: DecisionLink[] }; considered?: Considered[]; changed?: string; folder?: string }
export interface DecisionParts {
  people: Pick<People, 'get' | 'mayRead' | 'repoName'>;
  events?: Events;
  now?: () => Date;
  /** Which of these decisions are close to this, closest first (close-decisions.ts). */
  closeTo: (repo: string, text: LookFor, among: Among[]) => Close[];
}
export type Decisions = ReturnType<typeof projectDecisions>;
export interface TurnSource { session: string; turn: number }
/** The turn meant, under the full id of its session, if the person proposing can open it. Found beforehand: nothing is awaited in here. */
export type Opens = ((source: TurnSource) => TurnSource | undefined) & {
  /** Asked last, once all the rest is in order: throws while a session it cites cannot go with it (cited-sessions.ts). */
  allGo?: () => void;
};
/** What the code host says of a pull request that is over, its people by their names here: those it does not know are left out. */
export interface MergedPull {
  number: number;
  state: 'merged' | 'closed';
  at: string;
  author?: string;
  mergedBy?: string;
  /** Whose review approves it now, and since when. */
  approvals: { by: string; at: string }[];
}

/** The turns some points rest on, each once. */
export const turnsOf = (points: DecisionPoint[]): TurnSource[] => once(points.flatMap(p => p.sources.filter(s => 'session' in s)));
/** Every turn a decision cites, in any version or draft. */
export const turnsIn = (d: Pick<Decision, 'versions' | 'proposals'>): TurnSource[] => turnsOf([...d.versions, ...d.proposals.flatMap(p => p.drafts)].flatMap(x => x.points));

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const numberOf = (to: string) => Number(/^D-(\d+)$/.exec(to)?.[1]);
const whole = (value: unknown, from = 1): value is number => Number.isSafeInteger(value) && (value as number) >= from;
const last = <T>(list: T[]): T => list.at(-1)!;
const pullsIn = (text: DecisionText | undefined) => (text?.links ?? []).filter(l => l.type === 'carried-out-by').map(l => Number(l.to.slice(1)));
const replacedIn = (text: DecisionText | undefined) => (text?.links ?? []).filter(l => l.type === 'replaces').map(l => l.to);

function textOf(value: unknown, what: string, max: number): string {
  if (value !== undefined && value !== null && typeof value !== 'string') throw new BadRequest(`${what} is not text`);
  const text = (value ?? '').replace(/\r\n/g, '\n').trim();
  if (text.length > max) throw new BadRequest(`${what} is longer than ${max} characters`);
  return text;
}
function needed(value: unknown, what: string, max: number): string {
  const text = textOf(value, what, max);
  if (!text) throw new BadRequest(`${what} is missing`);
  return text;
}
function listOf(value: unknown, what: string, max = MAX_LIST): any[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new BadRequest(`${what} is not a list`);
  if (value.length > max) throw new BadRequest(`${what}: at most ${max}`);
  return value;
}
const once = <T>(list: T[]): T[] => list.filter((x, i) => list.findIndex(y => same(x, y)) === i);

function sourceOf(raw: any): DecisionSource {
  if (typeof raw?.session === 'string' && SESSION.test(raw.session) && whole(raw.turn)) return { session: raw.session, turn: raw.turn };
  if (whole(raw?.proposal)) return { proposal: raw.proposal };
  if (typeof raw?.note === 'string') return { note: needed(raw.note, 'a source\'s note', MAX_TEXT) };
  throw new BadRequest('a source is a session and a turn in it');
}
function linkOf(raw: any): DecisionLink {
  const type = raw?.type as DecisionLink['type'], to = String(raw?.to ?? '');
  if (!['replaces', 'relies-on', 'conflicts-with', 'carried-out-by'].includes(type)) throw new BadRequest('a link replaces, relies-on, conflicts-with or is carried-out-by');
  if (!(type === 'carried-out-by' ? /^#[1-9]\d{0,8}$/ : /^D-[1-9]\d{0,8}$/).test(to)) throw new BadRequest(`${type} names ${type === 'carried-out-by' ? 'a pull request, such as #12' : 'a decision, such as D-4'}`);
  return { type, to };
}
function consideredOf(raw: any): Considered {
  if (!whole(raw?.decision) || !whole(raw?.version) || !['replaces', 'relies-on', 'conflicts-with', 'unrelated'].includes(raw?.as)) throw new BadRequest('a decision looked at has its number, its version, and what it is to this one: replaces, relies-on, conflicts-with or unrelated');
  const why = textOf(raw.why, 'what a decision looked at is to this one', MAX_TEXT);
  return { decision: raw.decision, version: raw.version, as: raw.as, ...(why ? { why } : {}) };
}

/** What `after` changes in `before`; without one, all of it is new. */
function differenceOf(before: DecisionText | undefined, after: DecisionText): DecisionDifference {
  const was = new Map((before?.points ?? []).map(p => [p.id, p])), is = new Set(after.points.map(p => p.id));
  const replaced = replacedIn(before), replaces = replacedIn(after).filter(to => !replaced.includes(to)), restores = replaced.filter(to => !replacedIn(after).includes(to));
  return {
    ...(before && before.title !== after.title ? { title: true } : {}),
    added: after.points.filter(p => !was.has(p.id)).map(p => p.id),
    changed: after.points.filter(p => was.has(p.id) && !same(was.get(p.id), p)).map(p => p.id),
    removed: [...was.keys()].filter(id => !is.has(id)),
    ...(replaces.length ? { replaces } : {}), ...(restores.length ? { restores } : {}),
  };
}

export function projectDecisions(shelf: Shelf, { people, events, now = () => new Date(), closeTo }: DecisionParts) {
  const when = () => now().toISOString();
  const dir = (repo: string) => `decisions/${repo}`;
  const keyOf = (repo: string, number: number) => `${dir(repo)}/${number}.json`;
  const write = (key: string, doc: unknown, stamp: string) => shelf.write(key, Buffer.from(JSON.stringify(doc, null, 1)), stamp);
  /** Tried again from the start when what it read has changed meanwhile. */
  const settled = <T>(work: () => T): T => {
    for (let tries = 0; ; tries++) try { return work(); } catch (error) { if (!(error instanceof StampMoved) || tries > 5) throw error; }
  };

  /** To someone who cannot read the project, nothing in it exists: the same answer as for what is not there. */
  const enter = (person: Reader, repo: string) => { if (!REPO.test(repo) || !people.mayRead(person, repo)) throw new NotFound('no such decision'); };

  function all(repo: string): Held[] {
    return shelf.children(dir(repo)).flatMap(name => {
      const number = Number(/^([1-9]\d*)\.json$/.exec(name)?.[1]);
      if (!number) return [];
      const { bytes, stamp } = shelf.read(keyOf(repo, number));
      if (!bytes) return [];
      const d = JSON.parse(bytes.toString('utf8')) as Kept;
      // Never left out in silence: it may replace another, which would then look current.
      if (d.format !== FORMAT) throw new Refused(`D-${number} was made by a newer server (format ${d.format})`);
      return [{ d, stamp }];
    }).sort((a, b) => a.d.number - b.d.number);
  }
  const decisionIn = (held: Held[], number: number): Held => held.find(h => h.d.number === number) ?? (() => { throw new NotFound('no such decision'); })();
  function proposalIn(held: Held[], number: number): Held & { p: KeptProposal } {
    for (const h of held) { const p = h.d.proposals.find(x => x.number === number); if (p) return { ...h, p }; }
    throw new NotFound('no such proposal');
  }

  /** The decision whose latest version says it replaces this one, itself replaced since or not. */
  const replacedBy = (held: Held[], number: number) => held.find(({ d }) => d.number !== number && replacedIn(d.versions.at(-1)).includes(`D-${number}`))?.d.number;
  const stateOf = (held: Held[], d: Kept): DecisionState => d.versions.length ? (replacedBy(held, d.number) ? 'replaced' : 'current') : d.proposals.some(p => p.state === 'open') ? 'proposed' : 'never';
  function view(person: Reader, folders: DecisionFolders, held: Held[], d: Kept): Omit<Decision, 'linkedFrom'> {
    const by = replacedBy(held, d.number);
    return { number: d.number, folder: d.folder, state: stateOf(held, d), ...(d.versions.length && by ? { replacedBy: `D-${by}` } : {}), mayApprove: ownersIn(folders, d.folder).includes(person.name),
      versions: d.versions.map((v, i) => ({ ...v, difference: differenceOf(d.versions[i - 1], v) })),
      proposals: d.proposals.map(p => ({ ...p, difference: differenceOf(d.versions[last(p.drafts).base - 1], last(p.drafts)) })) };
  }
  const shown = (person: Reader, repo: string, number: number): Decision => { const held = all(repo); return { ...view(person, foldersOf(repo).folders, held, decisionIn(held, number).d), linkedFrom: linkedFrom(held, number) }; };
  /** What the others say of it now, and what is proposed that they say. */
  function linkedFrom(held: Held[], number: number): LinkedFrom[] {
    const of = (text: DecisionText | undefined) => (text?.links ?? []).filter(l => l.to === `D-${number}`).map(l => l.type as LinkedFrom['type']);
    return held.filter(h => h.d.number !== number).flatMap(({ d }) => {
      const now = d.versions.at(-1), from = `D-${d.number}`, said = of(now);
      return [...said.map(type => ({ type, from, title: now!.title })), ...d.proposals.filter(p => p.state === 'open').flatMap(p => of(last(p.drafts)).filter(type => !said.includes(type)).map(type => ({ type, from, title: last(p.drafts).title, proposal: p.number })))];
    });
  }
  /** What a list says of it: the whole history is for whoever opens it. */
  function inList({ versions, proposals, ...d }: Omit<Decision, 'linkedFrom'>): DecisionInList {
    return { ...d, ...(versions.length ? { version: last(versions) } : {}), open: proposals.filter(p => p.state === 'open').map(({ number, by, at, difference, drafts, questions }) =>
      ({ number, by, at, difference, title: last(drafts).title, ...(goesWith({ versions }, { drafts }).length ? { pulls: goesWith({ versions }, { drafts }) } : {}), base: last(drafts).base, drafts: drafts.length, questions: questions.length, unanswered: questions.filter(q => !q.answer).length })),
      ended: proposals.flatMap(({ number, by, state, drafts, ended }) => state === 'turned-down' || state === 'taken-back' ? [{ number, by, at: ended!.at, state, title: last(drafts).title }] : []) };
  }

  function foldersOf(repo: string): { folders: DecisionFolders; stamp: string } {
    const { bytes, stamp } = shelf.read(`${dir(repo)}/folders.json`);
    return { folders: { '': [], ...(bytes ? JSON.parse(bytes.toString('utf8')).folders : {}) }, stamp };
  }
  /** Whoever approves in a folder: its own owners, or those of the top where it has none. */
  const ownersIn = (folders: DecisionFolders, folder: string): string[] => (Object.hasOwn(folders, folder) && folders[folder].length ? folders[folder] : folders['']);
  const without = (folders: DecisionFolders, name: string): DecisionFolders => Object.fromEntries(Object.entries(folders).map(([folder, owners]) => [folder, owners.filter(o => o !== name)]));
  function ownerOnly(person: Reader, repo: string, folder: string, what: string): void {
    const owners = ownersIn(foldersOf(repo).folders, folder), where = folder ? `the folder ${folder}` : 'these decisions';
    if (!owners.length) throw new Refused(`nobody owns ${where} yet: an Admin names who does`);
    if (!owners.includes(person.name)) throw new Forbidden(`only an owner of ${where} can ${what} (${owners.join(', ')})`);
  }
  function knownFolder(repo: string, raw: unknown): string {
    const folder = textOf(raw, 'the folder', MAX_TEXT);
    if (folder && !Object.hasOwn(foldersOf(repo).folders, folder)) throw new BadRequest(`there is no folder ${folder.slice(0, 50)}: an Admin adds folders`);
    return folder;
  }

  /** The next number of its kind, or the first of several. One is lost if the server stops before it is used, and none is given twice. */
  const nextNumber = (repo: string, kind: 'decision' | 'proposal', count = 1): number => settled(() => {
    const key = `${dir(repo)}/numbers.json`, { bytes, stamp } = shelf.read(key);
    const numbers = { decision: 0, proposal: 0, ...(bytes ? JSON.parse(bytes.toString('utf8')) : {}) };
    const first = numbers[kind] + 1;
    numbers[kind] += count;
    write(key, numbers, stamp);
    return first;
  });

  /**
   * What was sent, checked, as a draft of `d`. What the version under it already says is taken as it
   * is: a point left alone is not asked for its source again.
   */
  function draftOf(opens: Opens, held: Held[], d: Kept, own: KeptProposal | undefined, input: DraftInput, imported = false): DecisionDraft {
    const sent = input?.text;
    if (!sent || typeof sent !== 'object') throw new BadRequest('say what is decided: a title and its points');
    if (!whole(input.base, 0)) throw new BadRequest('say which version this is based on (0 for a new decision)');
    const before = d.versions[input.base - 1], name = (id: number) => `D-${d.number}.${id}`;
    const there = new Map((before?.points ?? []).map(p => [p.id, p])), known = new Set([...there.keys(), ...(own?.drafts ?? []).flatMap(x => x.points.map(p => p.id))]);
    const title = needed(sent.title, 'the title', MAX_TITLE).replace(/\s+/g, ' ');

    const taken = new Set<number>(), rows = listOf(sent.points, 'points', MAX_POINTS);
    if (!rows.length) throw new BadRequest('a decision has at least one point');
    let next = d.lastPoint;
    const points = rows.map((raw): DecisionPoint => {
      const given = raw?.id ?? undefined;
      if (given !== undefined && (!known.has(given) || taken.has(given))) throw new BadRequest(taken.has(given) ? `point ${given} is there twice` : `there is no point ${String(given).slice(0, 20)} to change: leave the number out for a new one`);
      const id: number = given ?? ++next, what = given ? `point ${given}` : 'a new point', old = there.get(id);
      taken.add(id);
      const why = textOf(raw?.why, `the reason of ${what}`, MAX_TEXT), kept = (s: DecisionSource) => old?.sources.some(x => same(x, s));
      const sources = once(listOf(raw?.sources, `the sources of ${what}`).map(sourceOf).map(s => {
        if (!('session' in s) || kept(s)) return s;
        const found = opens(s);
        if (!found) throw new BadRequest(`${what} names t${s.turn} of session ${s.session.slice(0, 8)}, which is not on the server or not yours to read`);
        return { session: found.session, turn: found.turn };
      }));
      const point: DecisionPoint = { id, text: needed(raw?.text, what, MAX_POINT), ...(why ? { why } : {}), sources };
      if (!sources.length && !imported && !(old && same(old, point))) throw new BadRequest(`${what} has no source: name the turn where it was decided`);
      for (const source of sources) {
        if ('session' in source || kept(source)) continue;
        if ('note' in source) if (imported) continue; else throw new BadRequest(`the source of ${what} is a note: name the turn where it was decided`);
        if (!d.proposals.some(p => p.number === source.proposal && p.questions.some(q => q.answer))) throw new BadRequest(`no question was answered in P-${source.proposal} of this decision`);
      }
      return point;
    });

    const considered = listOf(input.considered, 'decisions looked at', 100).map(consideredOf);
    if (new Set(considered.map(c => c.decision)).size !== considered.length) throw new BadRequest('a decision looked at is there twice');
    const links = once([...listOf(sent.links, 'links').map(linkOf), ...considered.flatMap(c => c.as === 'unrelated' ? [] : [{ type: c.as, to: `D-${c.decision}` }])]);
    for (const link of links) {
      const to = numberOf(link.to);
      if (!to || before?.links.some(l => same(l, link))) continue;
      if (to === d.number) throw new BadRequest('a decision has no link to itself');
      const other = held.find(h => h.d.number === to)?.d;
      if (!other || (link.type === 'replaces' && !other.versions.length)) throw new BadRequest(other ? `D-${to} was never approved, so there is nothing to replace` : `there is no D-${to}`);
    }
    const texts = (value: unknown, what: string, max: number) => once(listOf(value, what).map(t => needed(t, `one of ${what}`, max)));
    const turnedDown = texts(sent.turnedDown, 'what was turned down', MAX_TEXT), alsoKnownAs = texts(sent.alsoKnownAs, 'other names', MAX_TITLE), changed = textOf(input.changed, 'what changed since', MAX_TEXT);
    const text: DecisionText = { title, points, ...(turnedDown.length ? { turnedDown } : {}), ...(alsoKnownAs.length ? { alsoKnownAs } : {}), links };
    if (before && same(text, plain(before))) throw new BadRequest(`this says what version ${input.base} says already`);
    d.lastPoint = next;
    return { ...text, base: input.base, at: when(), considered, ...(changed ? { changed } : {}) };
  }
  const plain = ({ title, points, turnedDown, alsoKnownAs, links }: DecisionText): DecisionText => ({ title, points, ...(turnedDown ? { turnedDown } : {}), ...(alsoKnownAs ? { alsoKnownAs } : {}), links });

  /**
   * Whether a draft still fits what holds now: asked when it is sent and again when it is approved,
   * since others may have been approved in between.
   */
  function mustFit(person: Reader, repo: string, held: Held[], d: Kept, draft: DecisionDraft, only = false): void {
    const now = d.versions.length, by = now ? replacedBy(held, d.number) : undefined;
    if (by) throw new Refused(`D-${d.number} was replaced by D-${by}: change that one`, { replacedBy: `D-${by}` });
    if (draft.base !== now) throw new Refused(now ? `D-${d.number} is at version ${now} now, and this was written on version ${draft.base}: look at what changed, then send a new draft` : 'a new decision is based on version 0', { current: now });
    for (const to of replacedIn(draft)) {
      const other = replacedBy(held.filter(h => h.d !== d && h.d.number !== d.number), numberOf(to));
      if (other) throw new Refused(`${to} was already replaced by D-${other}`, { replacedBy: `D-${other}` });
    }
    if (only) return;
    const close = notLookedAt(repo, held, d, draft);
    if (close.length) {
      events?.add({ what: 'decision-close', by: person.name, repo, ...(d.number ? { decision: d.number } : {}), close: close.map(c => c.number) });
      throw new Refused(`${close.map(c => `D-${c.number}`).join(', ')} ${close.length === 1 ? 'is' : 'are'} close to this: say for each what it is to this one`, { close });
    }
  }
  /** Each decision close to what is new here is one the proposer has looked at, as it is now: those they have not. */
  function notLookedAt(repo: string, held: Held[], d: Kept, draft: DecisionDraft): CloseDecision[] {
    const { added, changed, title } = differenceOf(d.versions.at(-1), draft), fresh = new Set([...added, ...changed]);
    if (!fresh.size && !title) return [];
    const among = currentIn(held, d.number);
    return closeTo(repo, { title: draft.title, ...(draft.alsoKnownAs ? { alsoKnownAs: draft.alsoKnownAs } : {}), points: draft.points.filter(p => fresh.has(p.id)) }, among).flatMap(({ number, points }): CloseDecision[] => {
      const version = among.find(a => a.number === number)!.version;
      if (draft.considered.some(c => c.decision === number && c.version === version.n)) return [];
      return [{ number, version: version.n, title: version.title, points: version.points.filter(p => points.includes(p.id)).map(({ id, text }) => ({ id, text })) }];
    });
  }

  const currentIn = (held: Held[], besides?: number): Among[] => held.filter(h => h.d.number !== besides && stateOf(held, h.d) === 'current').map(h => ({ number: h.d.number, version: last(h.d.versions) }));
  const imports = decisionImports<Opens>({
    shelf, events, when, enter, settled, closeTo, ownersIn, ownerOnly,
    current: repo => currentIn(all(repo)),
    folders: repo => foldersOf(repo).folders,
    nextNumber: (repo, count) => nextNumber(repo, 'decision', count),
    read(repo, raw, opens) {
      const d: Kept = { format: FORMAT, number: 0, folder: knownFolder(repo, raw?.folder), lastPoint: 0, versions: [], proposals: [] };
      if (listOf(raw?.links, 'links').some(l => l?.type !== 'carried-out-by')) throw new BadRequest('it has no number yet, so say how it relates to other decisions by a proposal, afterwards');
      // Read back and sent again, its points have the numbers they were given: they are given anew.
      const points = Array.isArray(raw?.points) ? raw.points.map((p: any) => p && typeof p === 'object' ? { ...p, id: undefined } : p) : raw?.points;
      return { draft: draftOf(opens, [], d, undefined, { base: 0, text: { ...raw, points } }, true), folder: d.folder, lastPoint: d.lastPoint };
    },
    make(repo, number, { folder, lastPoint, text }, about) {
      if (shelf.has(keyOf(repo, number))) return;
      write(keyOf(repo, number), { format: FORMAT, number, folder, lastPoint, versions: [{ n: 1, ...about, ...text }], proposals: [] } satisfies Kept, '');
    },
  });

  /** Makes the last draft of a proposal what holds, in this owner's name. `pull`: the pull request that approved it. */
  function accept(person: Reader, repo: string, held: Held[], d: Kept, p: KeptProposal, pull?: number) {
    const text = last(p.drafts);
    mustFit(person, repo, held, d, text);
    const at = when(), n = d.versions.length + 1, unanswered = p.questions.filter(q => !q.answer).length, difference = differenceOf(d.versions.at(-1), text);
    d.versions.push({ n, proposal: p.number, ...plain(text), by: p.by, approvedBy: person.name, at, ...(unanswered ? { unanswered } : {}), ...(pull ? { pull } : {}) });
    p.state = 'approved';
    p.ended = { by: person.name, at };
    delete p.unmoved;
    return { what: 'decision-approve', draft: p.drafts.length, version: n, ...(pull ? { pull } : {}), ...points(difference) };
  }
  /** The pull requests a proposal goes with: those it names that the version under it does not, since that one is carried out already. */
  const goesWith = (d: { versions: DecisionText[] }, p: Pick<KeptProposal, 'drafts'>): number[] => { const before = pullsIn(d.versions[last(p.drafts).base - 1]); return pullsIn(last(p.drafts)).filter(n => !before.includes(n)); };
  /** Is this said of the draft as it is? */
  const toldOf = (p: KeptProposal, pull: number, state: string) => !!p.unmoved?.some(u => u.pull === pull && u.draft === p.drafts.length && u.state === state);
  /**
   * Who approves a proposal by having approved its code, or why nobody does. Only code of the
   * person who proposed: anybody can name a pull request, and an owner approving someone else's would
   * otherwise approve words they never saw.
   */
  function approverIn(repo: string, d: Kept, p: KeptProposal, pull: MergedPull): { person: Reader } | { why: string } {
    const since = Date.parse(last(p.drafts).at), owners = ownersIn(foldersOf(repo).folders, d.folder), here = (list: string[]) => list.join(' and ');
    if (pull.state === 'closed') return { why: 'was closed without merging' };
    if (pull.author !== p.by) return { why: `is not ${p.by}'s, who proposed this` };
    const said = [...pull.approvals, ...(pull.mergedBy && pull.mergedBy === pull.author ? [{ by: pull.mergedBy, at: pull.at }] : [])];
    const may = said.filter(a => owners.includes(a.by) && people.mayRead(people.get(a.by), repo)).sort((a, b) => a.at.localeCompare(b.at));
    const one = may.find(a => Date.parse(a.at) >= since);
    if (one) return { person: people.get(one.by)! };
    if (may.length) return { why: `merged, but ${here([...new Set(may.map(a => a.by))])} approved it before this draft was sent` };
    return { why: pull.approvals.length ? `merged, approved only by ${here([...new Set(pull.approvals.map(a => a.by))])}, who does not approve in this folder` : 'merged with no approval by an owner of this folder' };
  }

  /** The decision that is to change, or an empty one. */
  function proposedOn(repo: string, held: Held[], input: DraftInput & { decision?: number }): Held {
    if (input?.decision === undefined) return { d: { format: FORMAT, number: 0, folder: knownFolder(repo, input?.folder), lastPoint: 0, versions: [], proposals: [] }, stamp: '' };
    if (!whole(input.decision)) throw new BadRequest('a decision is named by its number');
    const on = decisionIn(held, input.decision), { d } = on;
    if (!d.versions.length) throw new Refused(`D-${d.number} is not approved, so there is nothing to change yet`);
    if (input.folder !== undefined && input.folder !== d.folder) throw new BadRequest('a decision is moved to another folder by its owners, not by a proposal');
    return on;
  }

  /** Changes the decision a proposal belongs to, while the proposal is open. */
  const onProposal = (person: Reader, repo: string, number: number, work: (d: Kept, p: KeptProposal, held: Held[]) => { what: string; [detail: string]: unknown }): Decision => {
    enter(person, repo);
    const { d, event } = settled(() => {
      const held = all(repo), { d, stamp, p } = proposalIn(held, number);
      if (p.state !== 'open') throw new Refused(`P-${number} was ${p.state === 'turned-down' ? 'turned down' : p.state === 'taken-back' ? 'taken back' : 'approved'}`);
      const event = work(d, p, held);
      write(keyOf(repo, d.number), d, stamp);
      return { d, event };
    });
    events?.add({ by: person.name, repo, decision: d.number, proposal: number, ...event });
    return shown(person, repo, d.number);
  };
  const proposerOnly = (person: Reader, p: KeptProposal, what: string) => { if (p.by !== person.name) throw new Forbidden(`only ${p.by}, who proposed it, can ${what}`); };
  const sentAs = (decision: Decision, proposal: number): ProposedDecision => ({ ...decision, proposal, ...(last(decision.proposals.find(p => p.number === proposal)!.drafts).points.length > MANY_POINTS ? { split: true } : {}) });
  /** For the log: which points, by number. */
  const points = ({ added, changed, removed }: DecisionDifference) => ({ added, changed, removed });

  return {
    /** What a team decided before, brought in at once (decision-import.ts). */
    imports,

    /** The project's decisions in one state, or all of them, by number. With the `mark` of the same question asked before: only whether it changed. */
    list(person: Reader, repo: string, { state = 'current', folder, mark: known }: { state?: string; folder?: string; mark?: string } = {}): DecisionList {
      enter(person, repo);
      if (!['proposed', 'current', 'replaced', 'never', 'all'].includes(state)) throw new BadRequest('state is current, proposed, replaced, never or all');
      const held = all(repo), { folders, stamp } = foldersOf(repo);
      const mark = createHash('sha256').update(JSON.stringify([person.name, state, folder, stamp, held.map(h => [h.d.number, h.stamp])])).digest('hex').slice(0, 32);
      if (mark === known) return { mark, unchanged: true };
      const numbers = shelf.get(`${dir(repo)}/numbers.json`);
      return { mark, last: numbers ? JSON.parse(numbers.toString('utf8')).decision ?? 0 : 0, decisions: held.map(({ d }) => inList(view(person, folders, held, d))).filter(d => (state === 'all' || d.state === state) && (folder === undefined || d.folder === folder)) };
    },

    /** Every document, as it is kept: what a team takes with it. */
    export(person: Reader, repo: string): DecisionExport {
      enter(person, repo);
      return { folders: foldersOf(repo).folders, decisions: all(repo).map(h => h.d) };
    },

    /** What waits for this person, in every project they can read: open proposals and imports to approve, and questions about their own to answer. */
    waiting(person: Reader): DecisionsWaiting[] {
      return shelf.children('decisions').filter(repo => people.mayRead(person, repo)).flatMap(repo => {
        try {
          const held = all(repo), { folders } = foldersOf(repo);
          const proposals = held.filter(h => h.d.proposals.some(p => p.state === 'open')).map(({ d }) => inList(view(person, folders, held, d)))
            .flatMap(({ number, folder, version, mayApprove, open }) => open.filter(p => mayApprove || (p.by === person.name && p.unanswered)).map(p => ({ ...p, decision: number, folder, version: version?.n ?? 0, mayApprove })));
          const brought = imports.waiting(person, repo);
          return proposals.length || brought.length ? [{ repo, repoName: people.repoName(repo), proposals, imports: brought }] : [];
        } catch (error) { if (!(error instanceof Refused)) throw error; return []; }  // made by a newer server: said where they are opened
      });
    },

    /** Whose waiting count a change to this decision can move: its folder's owners, and whoever proposed. */
    parties(repo: string, number: number): string[] {
      const d = all(repo).find(h => h.d.number === number)?.d;
      return d ? [...ownersIn(foldersOf(repo).folders, d.folder), ...d.proposals.map(p => p.by)] : [];
    },

    get(person: Reader, repo: string, number: number): Decision {
      enter(person, repo);
      return shown(person, repo, number);
    },

    /** What search goes through: each decision of these projects with a stamp that changes when it does. */
    toFind(person: Reader, only?: string): { repo: string; stamp: string; d: Omit<Decision, 'linkedFrom'> }[] {
      return shelf.children('decisions').filter(repo => (!only || repo === only) && people.mayRead(person, repo)).flatMap(repo => {
        try { const held = all(repo), { folders } = foldersOf(repo); return held.map(({ d, stamp }) => ({ repo, stamp, d: view(person, folders, held, d) })); }
        catch (error) { if (!(error instanceof Refused)) throw error; console.error(`search leaves out the decisions of ${repo}: ${error.message}`); return []; }
      });
    },

    /** The projects this person can read that have a decision of this number. */
    where(person: Reader, number: number): string[] {
      return shelf.children('decisions').filter(repo => people.mayRead(person, repo) && shelf.has(keyOf(repo, number)));
    },

    /** Who approves in this decision's folder and can read the project. */
    approvers(repo: string, folder: string): Reader[] {
      return ownersIn(foldersOf(repo).folders, folder).map(name => people.get(name)).filter(p => !!p && people.mayRead(p, repo)) as Reader[];
    },

    /** The decision a proposal is about. */
    ofProposal(person: Reader, repo: string, number: number): Decision {
      enter(person, repo);
      return shown(person, repo, proposalIn(all(repo), number).d.number);
    },

    /** Proposes a new decision, or a change to the one `decision` names. Nothing holds until an owner approves it. */
    propose(person: Reader, repo: string, input: DraftInput & { decision?: number }, opens: Opens): ProposedDecision {
      enter(person, repo);
      const { d, proposal, draft } = settled(() => {
        const held = all(repo), { d, stamp } = proposedOn(repo, held, input);
        const draft = draftOf(opens, held, d, undefined, input);
        mustFit(person, repo, held, d, draft);
        opens.allGo?.();
        const proposal = nextNumber(repo, 'proposal');
        d.number ||= nextNumber(repo, 'decision');
        d.proposals.push({ number: proposal, state: 'open', by: person.name, at: draft.at, drafts: [draft], questions: [] });
        write(keyOf(repo, d.number), d, stamp);
        return { d, proposal, draft };
      });
      events?.add({ what: 'decision-propose', by: person.name, repo, decision: d.number, proposal, base: draft.base, ...points(differenceOf(d.versions[draft.base - 1], draft)) });
      return sentAs(shown(person, repo, d.number), proposal);
    },

    /** What sending this would be refused for: all of it at once, and nothing is kept. `proposal`: it is the next draft of that one. */
    check(person: Reader, repo: string, input: DraftInput & { decision?: number; proposal?: number }, opens: Opens): ProposalCheck {
      enter(person, repo);
      const held = all(repo), own = input?.proposal === undefined ? undefined : proposalIn(held, whole(input.proposal) ? input.proposal : 0);
      if (own) proposerOnly(person, own.p, 'change it');
      const d = structuredClone(own?.d ?? proposedOn(repo, held, input).d), draft = draftOf(opens, held, d, own?.p, input), out: ProposalCheck = { close: [] };
      mustFit(person, repo, held, d, draft, true);
      out.close = notLookedAt(repo, held, d, draft);
      try { opens.allGo?.(); } catch (error) { if (!(error instanceof Refused) || !error.detail?.sessions) throw error; out.sessions = error.detail.sessions as ProposalCheck['sessions']; }
      return out;
    },

    /** The proposer's new draft, in full, on the version that holds now. Questions and answers stay. */
    redraft(person: Reader, repo: string, number: number, input: DraftInput, opens: Opens): ProposedDecision {
      return sentAs(onProposal(person, repo, number, (d, p, held) => {
        proposerOnly(person, p, 'change it');
        if (p.drafts.length >= MAX_DRAFTS) throw new Refused(`at most ${MAX_DRAFTS} drafts: take it back and propose it anew`);
        if (input?.folder !== undefined && input.folder !== d.folder) {
          if (d.versions.length) throw new BadRequest('a decision is moved to another folder by its owners, not by a proposal');
          d.folder = knownFolder(repo, input.folder);
        }
        const draft = draftOf(opens, held, d, p, input);
        mustFit(person, repo, held, d, draft);
        opens.allGo?.();
        p.drafts.push(draft);
        return { what: 'decision-draft', draft: p.drafts.length, base: draft.base, ...points(differenceOf(d.versions[draft.base - 1], draft)) };
      }), number);
    },

    ask(person: Reader, repo: string, number: number, text: string): Decision {
      return onProposal(person, repo, number, (_, p) => {
        if (p.questions.length >= MAX_QUESTIONS) throw new Refused(`at most ${MAX_QUESTIONS} questions on one proposal`);
        const id = `q${p.questions.length + 1}`;
        p.questions.push({ id, by: person.name, at: when(), text: needed(text, 'the question', MAX_TEXT) });
        return { what: 'decision-ask', question: id };
      });
    },

    /** The proposer's answer; while the proposal is open, another one takes its place. */
    answer(person: Reader, repo: string, number: number, question: string, text: string): Decision {
      return onProposal(person, repo, number, (_, p) => {
        proposerOnly(person, p, 'answer');
        const q = p.questions.find(x => x.id === question);
        if (!q) throw new NotFound('no such question');
        q.answer = { by: person.name, at: when(), text: needed(text, 'the answer', MAX_TEXT) };
        return { what: 'decision-answer', question: q.id };
      });
    },

    /** An owner approves draft `draft`, the one they read: it is the decision from now on. */
    approve(person: Reader, repo: string, number: number, draft: number): Decision {
      return onProposal(person, repo, number, (d, p, held) => {
        ownerOnly(person, repo, d.folder, 'approve this');
        if (draft !== p.drafts.length) throw new Refused(`P-${number} is at draft ${p.drafts.length} now: read that one first`, { draft: p.drafts.length });
        return accept(person, repo, held, d, p);
      });
    },

    /** The pull requests that open proposals here go with and that are not known to be merged. */
    pullsAwaited(repo: string): number[] {
      return [...new Set(all(repo).flatMap(({ d }) => d.proposals.filter(p => p.state === 'open').flatMap(p => goesWith(d, p).filter(n => !toldOf(p, n, 'merged')))))];
    },

    /**
     * A pull request is over. Each open proposal that goes with it is approved in the name of an
     * owner who approved its code, or keeps in one line why not, and waits for an owner as before.
     */
    pullEnded(repo: string, pull: MergedPull): void {
      const numbers = all(repo).flatMap(({ d }) => d.proposals.filter(p => p.state === 'open' && goesWith(d, p).includes(pull.number) && !toldOf(p, pull.number, pull.state)).map(p => p.number));
      for (const number of numbers) {
        const done = settled(() => {
          const held = all(repo), { d, stamp, p } = proposalIn(held, number);
          if (p.state !== 'open' || !goesWith(d, p).includes(pull.number)) return undefined;
          const found = approverIn(repo, d, p, pull);
          let event: { what: string; [detail: string]: unknown }, by = p.by, why = 'why' in found ? found.why : undefined;
          if ('person' in found) try { event = accept(found.person, repo, held, d, p, pull.number); by = found.person.name; }
          catch (error) { if (!(error instanceof Refused)) throw error; why = `merged, but ${error.message}`; }
          if (why) { p.unmoved = [...(p.unmoved ?? []).filter(u => u.draft === p.drafts.length && u.pull !== pull.number), { pull: pull.number, state: pull.state, draft: p.drafts.length, why }]; event = { what: 'decision-unmoved', pull: pull.number }; }
          write(keyOf(repo, d.number), d, stamp);
          return { by, event: event!, decision: d.number };
        });
        if (done) events?.add({ by: done.by, repo, decision: done.decision, proposal: number, ...done.event });
      }
    },

    /** Several at once, each as if alone: one that is refused stops no other. */
    approveAll(person: Reader, repo: string, list: { number: number; draft: number }[]): ApprovedOne[] {
      enter(person, repo);
      const ones = listOf(list, 'proposals', MAX_AT_ONCE);
      if (!ones.length) throw new BadRequest('say which proposals, and the draft you read of each');
      return ones.map((one): ApprovedOne => {
        const proposal = one?.number;
        try {
          const { number: decision, versions } = this.approve(person, repo, proposal, one?.draft);
          return { proposal, decision, version: versions.length };
        } catch (error) {
          if (error instanceof Refused || error instanceof Forbidden || error instanceof NotFound) return { proposal, error: error.message, ...(error instanceof Refused && error.detail ? { detail: error.detail } : {}) };
          throw error;
        }
      });
    },

    /** An owner turns it down, with a reason, which is kept. */
    turnDown(person: Reader, repo: string, number: number, reason: string): Decision {
      return onProposal(person, repo, number, (d, p) => {
        ownerOnly(person, repo, d.folder, 'turn this down');
        p.state = 'turned-down';
        p.ended = { by: person.name, at: when(), reason: needed(reason, 'the reason', MAX_TEXT) };
        return { what: 'decision-turn-down' };
      });
    },

    takeBack(person: Reader, repo: string, number: number): Decision {
      return onProposal(person, repo, number, (_, p) => {
        proposerOnly(person, p, 'take it back');
        p.state = 'taken-back';
        p.ended = { by: person.name, at: when() };
        return { what: 'decision-take-back' };
      });
    },

    /** To another folder, which may have other owners: so an owner of both does it. */
    move(person: Reader, repo: string, number: number, to: string): Decision {
      enter(person, repo);
      const { folder, before } = settled(() => {
        const { d, stamp } = decisionIn(all(repo), number), folder = knownFolder(repo, to);
        ownerOnly(person, repo, d.folder, 'move this');
        ownerOnly(person, repo, folder, 'move something there');
        const before = d.folder;
        d.folder = folder;
        write(keyOf(repo, number), d, stamp);
        return { folder, before };
      });
      events?.add({ what: 'decision-move', by: person.name, repo, decision: number, folder, with: ownersIn(foldersOf(repo).folders, before) });
      return shown(person, repo, number);
    },

    /** For good, with its history (3.1). `restores`: those it had replaced, which hold again. */
    delete(person: Reader, repo: string, number: number): DeletedDecision {
      enter(person, repo);
      if (!person.admin) throw new Forbidden('only an Admin deletes a decision');
      const { d } = decisionIn(all(repo), number), concerned = this.parties(repo, number), unfinished = imports.unfinished(repo, number);
      if (unfinished) throw new Refused(`the import it came with (${unfinished}) is half approved: an owner approves it again to finish it, then delete this`);
      shelf.delete(keyOf(repo, number));
      const held = all(repo), restores = replacedIn(d.versions.at(-1)).filter(to => held.some(h => `D-${h.d.number}` === to && stateOf(held, h.d) === 'current'));
      events?.add({ what: 'decision-delete', by: person.name, repo, decision: number, with: once(concerned) });
      return { deleted: `D-${number}`, restores };
    },

    folders(person: Reader, repo: string): DecisionFolders {
      enter(person, repo);
      return foldersOf(repo).folders;
    },

    /** An Admin names the folders and their owners, all of them at once. */
    setFolders(person: Reader, repo: string, sent: DecisionFolders): DecisionFolders {
      enter(person, repo);
      if (!person.admin) throw new Forbidden('only an Admin names folders and their owners');
      if (!sent || typeof sent !== 'object' || Array.isArray(sent)) throw new BadRequest('say the folders and the owners of each');
      const entries = Object.entries(sent);
      if (entries.length > MAX_FOLDERS) throw new BadRequest(`at most ${MAX_FOLDERS} folders`);
      const folders: DecisionFolders = { '': [] };
      for (const [folder, raw] of entries) {
        if (folder && !FOLDER.test(folder)) throw new BadRequest(`not a folder name: ${folder.slice(0, 50)} (small letters, digits and -, up to 40)`);
        const owners = once(listOf(raw, `the owners of ${folder || 'the top'}`, 100).map(String));
        for (const name of owners) if (!people.mayRead(people.get(name), repo)) throw new BadRequest(`${name.slice(0, 64)} cannot own decisions here: nobody by that name can read this repository`);
        folders[folder] = owners;
      }
      const before = settled(() => {
        const { folders: before, stamp } = foldersOf(repo), used = all(repo).find(({ d }) => !Object.hasOwn(folders, d.folder) && (d.versions.length || d.proposals.some(p => p.state === 'open')));
        if (used) throw new Refused(`the folder ${used.d.folder} still holds D-${used.d.number}: move it first`);
        write(`${dir(repo)}/folders.json`, { folders }, stamp);
        return before;
      });
      events?.add({ what: 'decision-folders', by: person.name, repo, folders, with: once([...Object.values(before), ...Object.values(folders)].flat()) });
      return folders;
    },

    /** What removing this person does here: how many proposals are taken back, and which folders are left with nobody to approve. Changes nothing. */
    leaving(name: string): { proposals: number; unowned: UnownedFolder[] } {
      const repos = shelf.children('decisions');
      return {
        proposals: repos.reduce((n, repo) => n + all(repo).flatMap(h => h.d.proposals).filter(p => p.state === 'open' && p.by === name).length, 0),
        unowned: repos.flatMap(repo => {
          const { folders } = foldersOf(repo), after = without(folders, name);
          return Object.keys(folders).filter(folder => ownersIn(folders, folder).length && !ownersIn(after, folder).length).map(folder => ({ repo, repoName: people.repoName(repo), folder }));
        }),
      };
    },

    /** The person is being removed: their open proposals are taken back, and they own nothing any more. Asking again is safe. */
    leave(name: string, by: string): void {
      for (const repo of shelf.children('decisions')) {
        for (const number of all(repo).flatMap(({ d }) => d.proposals.filter(p => p.state === 'open' && p.by === name).map(() => d.number))) settled(() => {
          const { d, stamp } = decisionIn(all(repo), number);
          const theirs = d.proposals.filter(p => p.state === 'open' && p.by === name);
          if (!theirs.length) return;
          for (const p of theirs) { p.state = 'taken-back'; p.ended = { by: name, at: when() }; }
          write(keyOf(repo, number), d, stamp);
          for (const p of theirs) events?.add({ what: 'decision-take-back', by, name, repo, decision: number, proposal: p.number, left: true });
        });
        settled(() => {
          const { folders, stamp } = foldersOf(repo);
          if (!Object.values(folders).some(owners => owners.includes(name))) return;
          const after = without(folders, name);
          write(`${dir(repo)}/folders.json`, { folders: after }, stamp);
          events?.add({ what: 'decision-folders', by, name, repo, folders: after, with: once(Object.values(after).flat()), left: true });
        });
      }
    },
  };
}
