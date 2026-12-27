// Bringing in what a team has decided already: an agent groups the rules in its files into
// decisions, an Admin sends them all, and an owner of every folder in it reads them as one and
// approves once. Until then it is one document, decisions/<repo>/imports/<id>.json.
//
// Approving writes many documents. The state says `approving` from the first to the last, with each
// number given beforehand, so if the server stops in between, approving again finishes it. After
// that only the numbers stay here: a decision deleted later (3.1) must not leave its words behind.
import { randomBytes } from 'node:crypto';
import type { DecisionDraft, DecisionFolders, DecisionImport, DecisionText, ImportInList, Person } from './api.d.ts';
import type { Among, Close, LookFor } from './close-decisions.ts';
import type { Events } from './events.ts';
import { Forbidden } from './people.ts';
import { NotFound } from './sessions.ts';
import { BadRequest, Refused } from './team-data.ts';
import type { Shelf } from './shelf/folder.ts';

const FORMAT = 1, ID = /^i-[0-9a-f]{8}$/;
const MAX_DECISIONS = 200, MAX_LEFT_OUT = 500, MAX_TEXT = 2000;

type Reader = Pick<Person, 'name' | 'admin' | 'repos' | 'github'>;
interface Item extends DecisionText { folder: string; lastPoint: number; number?: number }
interface Kept {
  format: number; id: string; state: DecisionImport['state']; by: string; at: string; draft: number;
  items: Item[]; leftOut: { text: string; why: string }[];
  /** Once approved. */
  approved?: { by: string; at: string }; made?: number[];
}
/** What an Admin sends. It is checked, whatever it is. */
export interface ImportInput { decisions?: unknown; leftOut?: unknown }

/** What it needs of the decisions it is part of (decisions.ts). */
export interface ImportParts<Opens> {
  shelf: Shelf;
  events?: Events;
  when: () => string;
  enter: (person: Reader, repo: string) => void;
  settled: <T>(work: () => T) => T;
  /** One decision as sent, checked as a draft is; sources may be missing or only a note. */
  read: (repo: string, raw: any, opens: Opens) => { folder: string; lastPoint: number; draft: DecisionDraft };
  current: (repo: string) => Among[];
  closeTo: (repo: string, text: LookFor, among: Among[]) => Close[];
  folders: (repo: string) => DecisionFolders;
  ownersIn: (folders: DecisionFolders, folder: string) => string[];
  ownerOnly: (person: Reader, repo: string, folder: string, what: string) => void;
  nextNumber: (repo: string, count: number) => number;
  /** Writes it as version 1 of this number, unless that is there. */
  make: (repo: string, number: number, item: { folder: string; lastPoint: number; text: DecisionText }, about: { import: string; by: string; approvedBy: string; at: string }) => void;
}

const textIn = ({ title, points, turnedDown, alsoKnownAs, links }: DecisionText): DecisionText => ({ title, points, ...(turnedDown ? { turnedDown } : {}), ...(alsoKnownAs ? { alsoKnownAs } : {}), links });
/** What makes two decisions the same one: the question and what each point says. */
const saying = (d: DecisionText) => JSON.stringify([d.title, ...d.points.map(p => p.text)]).toLowerCase().replace(/\s+/g, ' ');

export function decisionImports<Opens extends { allGo?: () => void }>({ shelf, events, when, enter, settled, read, current, closeTo, folders, ownersIn, ownerOnly, nextNumber, make }: ImportParts<Opens>) {
  const dir = (repo: string) => `decisions/${repo}/imports`;
  const load = (repo: string, id: string): { i: Kept; stamp: string } => {
    if (!ID.test(id)) throw new NotFound('no such import');
    const { bytes, stamp } = shelf.read(`${dir(repo)}/${id}.json`);
    if (!bytes) throw new NotFound('no such import');
    const i = JSON.parse(bytes.toString('utf8')) as Kept;
    if (i.format !== FORMAT) throw new Refused(`this import was made by a newer server (format ${i.format})`);
    return { i, stamp };
  };
  const write = (repo: string, i: Kept, stamp: string) => shelf.write(`${dir(repo)}/${i.id}.json`, Buffer.from(JSON.stringify(i, null, 1)), stamp);
  const foldersIn = (i: Kept) => [...new Set(i.items.map(x => x.folder))];
  const ownsAll = (person: Reader, repo: string, i: Kept) => { const known = folders(repo); return !!i.items.length && foldersIn(i).every(f => ownersIn(known, f).includes(person.name)); };
  const ownersOf = (repo: string, i: Kept) => { const known = folders(repo); return [...new Set(foldersIn(i).flatMap(f => ownersIn(known, f)))]; };
  const stillOpen = (i: Kept) => { if (i.state !== 'open') throw new Refused(i.state === 'approved' ? 'this import was approved: change its decisions one by one' : 'this import is being approved: approve it again to finish'); };

  function readAll(repo: string, input: ImportInput, opens: Opens): Pick<Kept, 'items' | 'leftOut'> {
    const { decisions, leftOut = [] } = input ?? {};
    if (!Array.isArray(decisions) || !decisions.length) throw new BadRequest('say which decisions to bring in');
    if (decisions.length > MAX_DECISIONS) throw new BadRequest(`at most ${MAX_DECISIONS} decisions in one import`);
    if (!Array.isArray(leftOut) || leftOut.length > MAX_LEFT_OUT) throw new BadRequest(`what was left out is a list of at most ${MAX_LEFT_OUT}`);
    const items = decisions.map((raw, n): Item => {
      try { const { folder, lastPoint, draft } = read(repo, raw, opens); return { folder, lastPoint, ...textIn(draft) }; }
      catch (error) { if (error instanceof BadRequest) throw new BadRequest(`decision ${n + 1}: ${error.message}`); throw error; }
    });
    const seen = new Map<string, number>();
    items.forEach((x, n) => { const same = seen.get(saying(x)); if (same) throw new BadRequest(`decision ${n + 1} is the same as decision ${same}`); seen.set(saying(x), n + 1); });
    const left = leftOut.map((x: any) => {
      if (typeof x?.text !== 'string' || typeof x?.why !== 'string' || !x.text.trim() || !x.why.trim() || x.text.length > MAX_TEXT || x.why.length > MAX_TEXT) throw new BadRequest(`what was left out has a text and a why, each up to ${MAX_TEXT} characters`);
      return { text: x.text.trim(), why: x.why.trim() };
    });
    opens.allGo?.();
    return { items, leftOut: left };
  }
  /** Those that are here already, word for word: brought in again, they add nothing. */
  const already = (repo: string): Map<string, number> => new Map(current(repo).map(a => [saying(a.version), a.number]));

  /** `close`: near ones are shown, not refused. There may be many, and whoever approves sees them together. */
  function view(person: Reader, repo: string, i: Kept): DecisionImport {
    const about = { id: i.id, state: i.state, by: i.by, at: i.at, draft: i.draft, mayApprove: i.state !== 'approved' && ownsAll(person, repo, i), leftOut: i.leftOut, ...(i.approved ? { approved: i.approved } : {}), ...(i.made ? { made: i.made.map(n => `D-${n}`) } : {}) };
    if (i.state !== 'open') return { ...about, decisions: i.items.map(({ lastPoint, number, ...x }) => ({ ...x, close: [] })) };
    const here = current(repo), same = already(repo), among = i.items.map((x, n): Among => ({ number: n + 1, version: { ...textIn(x), n: i.draft } })), aside = `${repo} ${i.id}`;
    // Within the import only two that are each other's closest: decisions of one team share their words,
    // and grouped on purpose they need no more than that (ours: 63 near ones, 5 pairs).
    const closest = i.items.map((x, n) => same.has(saying(x)) ? undefined : closeTo(aside, x, among).find(c => c.number !== n + 1));
    const decisions = i.items.map(({ lastPoint, number, ...x }, n) => {
      const there = same.get(saying(x));
      if (there) return { ...x, already: `D-${there}`, close: [] };
      return { ...x, close: [
        ...closeTo(repo, x, here).map(c => ({ to: `D-${c.number}`, title: here.find(h => h.number === c.number)!.version.title, points: c.points })),
        ...(closest[n] && closest[closest[n].number - 1]?.number === n + 1 ? [{ item: closest[n].number, title: among[closest[n].number - 1].version.title, points: closest[n].points }] : [])] };
    });
    closeTo(aside, { title: '', points: [] }, []);  // nothing of it is held once this is answered
    return { ...about, decisions };
  }

  return {
    list(person: Reader, repo: string): ImportInList[] {
      enter(person, repo);
      return shelf.children(dir(repo)).map(f => load(repo, f.replace(/\.json$/, '')).i).sort((a, b) => b.at.localeCompare(a.at))
        .map(i => ({ id: i.id, state: i.state, by: i.by, at: i.at, draft: i.draft, decisions: i.items.length || i.made?.length || 0, mayApprove: i.state !== 'approved' && ownsAll(person, repo, i) }));
    },

    get(person: Reader, repo: string, id: string): DecisionImport {
      enter(person, repo);
      return view(person, repo, load(repo, id).i);
    },

    /** Changes nothing yet: it waits for an owner. */
    send(person: Reader, repo: string, input: ImportInput, opens: Opens): DecisionImport {
      enter(person, repo);
      if (!person.admin) throw new Forbidden('only an Admin brings in decisions');
      const i: Kept = { format: FORMAT, id: `i-${randomBytes(4).toString('hex')}`, state: 'open', by: person.name, at: when(), draft: 1, ...readAll(repo, input, opens) };
      write(repo, i, '');
      events?.add({ what: 'decision-import', by: person.name, repo, import: i.id, draft: 1, decisions: i.items.length, with: ownersOf(repo, i) });
      return view(person, repo, i);
    },

    /** Another grouping, in full, by an Admin or by whoever may approve it. */
    change(person: Reader, repo: string, id: string, input: ImportInput, opens: Opens): DecisionImport {
      enter(person, repo);
      const { i, before } = settled(() => {
        const { i, stamp } = load(repo, id), before = ownersOf(repo, i);
        if (!person.admin && !ownsAll(person, repo, i)) throw new Forbidden('only an Admin, or an owner of every folder in it, changes an import');
        stillOpen(i);
        Object.assign(i, readAll(repo, input, opens), { draft: i.draft + 1, by: person.name, at: when() });
        write(repo, i, stamp);
        return { i, before };
      });
      events?.add({ what: 'decision-import', by: person.name, repo, import: id, draft: i.draft, decisions: i.items.length, with: [...new Set([...before, ...ownersOf(repo, i)])] });
      return view(person, repo, i);
    },

    /** An owner of every folder in it approves the draft they read. Asked again after a stop, it finishes. */
    approve(person: Reader, repo: string, id: string, draft: number): DecisionImport {
      enter(person, repo);
      const i = settled(() => {
        const { i, stamp } = load(repo, id);
        if (i.state === 'approved') stillOpen(i);
        for (const folder of foldersIn(i)) ownerOnly(person, repo, folder, 'approve this');
        if (draft !== i.draft) throw new Refused(`this import is at draft ${i.draft} now: read that one first`, { draft: i.draft });
        if (i.state === 'approving') return i;
        const known = folders(repo), gone = foldersIn(i).find(f => !Object.hasOwn(known, f));
        if (gone) throw new Refused(`there is no folder ${gone} any more: send a new draft`);
        const same = already(repo), fresh = i.items.filter(x => !same.has(saying(x)));
        if (fresh.length) { let next = nextNumber(repo, fresh.length); for (const x of fresh) x.number = next++; }
        i.state = 'approving';
        i.approved = { by: person.name, at: when() };
        write(repo, i, stamp);
        return i;
      });
      const made: number[] = [];
      for (const { number, folder, lastPoint, ...text } of i.items) if (number) {
        make(repo, number, { folder, lastPoint, text: textIn(text) }, { import: id, by: i.by, approvedBy: i.approved!.by, at: i.approved!.at });
        made.push(number);
      }
      const owners = ownersOf(repo, i), done: Kept = { ...i, state: 'approved', items: [], leftOut: [], made };
      settled(() => { const { i: now, stamp } = load(repo, id); if (now.state !== 'approved') write(repo, done, stamp); });
      events?.add({ what: 'decision-import-approve', by: person.name, repo, import: id, draft, made, with: owners });
      return view(person, repo, done);
    },

    /** Takes one out that nobody approved, words and all. */
    drop(person: Reader, repo: string, id: string): { dropped: string } {
      enter(person, repo);
      const { i } = load(repo, id);
      if (!person.admin) throw new Forbidden('only an Admin takes out an import');
      stillOpen(i);
      const owners = ownersOf(repo, i);
      shelf.delete(`${dir(repo)}/${id}.json`);
      events?.add({ what: 'decision-import-drop', by: person.name, repo, import: id, with: owners });
      return { dropped: id };
    },

    /** The import whose approval stopped before its end, if this decision is one of it. Deleted now, it would be made again when that is finished. */
    unfinished(repo: string, number: number): string | undefined {
      return shelf.children(dir(repo)).map(f => load(repo, f.replace(/\.json$/, '')).i).find(i => i.state === 'approving' && i.items.some(x => x.number === number))?.id;
    },

    /** Those that wait for this person to approve them. */
    waiting(person: Reader, repo: string): ImportInList[] {
      return this.list(person, repo).filter(i => i.mayApprove);
    },
  };
}
