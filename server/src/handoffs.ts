// Handoffs: one person's work, whole sessions and every turn, given to a new owner. The giver
// offers; nothing moves until the other person accepts. Then they own the sessions and can sort
// them into sections of their own; the giver keeps reading until the new owner stops that.
// Only the two of them see a handoff. One document each, handoffs/<id>.json.
//
// Accepting moves sessions one by one. The state says `accepting` from the first to the last, so if
// the server stops in between, accepting again finishes it, and nothing else can happen meanwhile.
import { createHash, randomBytes } from 'node:crypto';
import type { Handoff, HandoffItem, HandoffState, HandoffSummary, OfferedHandoff, Peek, Person, Section } from './api.d.ts';
import type { Events } from './events.ts';
import type { Groups } from './groups.ts';
import type { People } from './people.ts';
import type { SessionCommits } from './session-commits.ts';
import { Refused } from './team-data.ts';
import { NotFound, type Sessions } from './sessions.ts';
import { oneLine } from './share-file.ts';
import { StampMoved, type Shelf } from './shelf/folder.ts';

const ID = /^h-[0-9a-f]{8}$/;
const SECTION = /^[\p{L}\p{N}][\p{L}\p{N} ._\/&()'-]{0,59}$/u;
const MAX_SESSIONS = 5000, MAX_SECTIONS = 50;
const OPEN = new Set<HandoffState>(['offered', 'accepting']);

/** handoffs/<id>.json */
interface Kept {
  id: string;
  from: string;
  to: string;
  name: string;
  project?: string;
  note: string;
  state: HandoffState;
  at: string;
  /** `session`: its id with the giver; `now`: its id with the new owner, once moved. */
  items: { session: string; now?: string }[];
  sections: Section[];
  /** Session id → section id. */
  place: Record<string, string>;
  gone: string[];
}
/** Who is asking: only the name counts here. */
type Party = Pick<Person, 'name'>;
export interface Offer { to: string; name?: string; note?: string; sessions?: string[]; project?: string; unseen?: boolean }
export interface Organize { addSection?: string; renameSection?: { id: string; name: string }; removeSection?: string; move?: { session: string | string[]; section: string | null } }
export interface ReadySession { id: string; name: string; repo?: string; turns: number; at: string; unseen: boolean }
export type Handoffs = ReturnType<typeof personHandoffs>;

export function personHandoffs(shelf: Shelf, { people, sessions, groups, behind, events, now = () => new Date() }: { people: People; sessions: Sessions; groups: Groups; behind: SessionCommits; events?: Events; now?: () => Date }) {
  const key = (id: string) => { if (!ID.test(id)) throw new NotFound('no such handoff'); return `handoffs/${id}.json`; };
  const load = (id: string): { h: Kept | undefined; stamp: string } => {
    const { bytes, stamp } = shelf.read(key(id));
    return { h: bytes ? JSON.parse(bytes.toString('utf8')) : undefined, stamp };
  };
  /** `edit` is given undefined where the handoff is made: it is not there yet. */
  const change = (id: string, edit: (h: Kept) => Kept): Kept => {
    for (let tries = 0; ; tries++) {
      const { h, stamp } = load(id);
      const next = edit(h!);
      try { shelf.write(key(id), Buffer.from(JSON.stringify(next, null, 1)), stamp); return next; }
      catch (error) { if (!(error instanceof StampMoved) || tries > 5) throw error; }
    }
  };
  const all = () => shelf.children('handoffs').map(f => f.replace(/\.json$/, '')).filter(id => ID.test(id)).map(id => load(id).h).filter(Boolean) as Kept[];
  // `gone`: who has left. Someone added later under the same name is not them.
  const sees = (h: Kept | undefined, name: string): h is Kept => !!h && (h.from === name || h.to === name) && !h.gone.includes(name);
  const mine = (person: Party, id: string) => {
    const { h } = load(id);
    if (!sees(h, person.name)) throw new NotFound('no such handoff');  // the same answer as absent
    return h;
  };
  const only = (person: Party, h: Kept, who: 'from' | 'to', what: string) => { if (h[who] !== person.name) throw new Refused(`only ${h[who]} can ${what}`); };
  const when = () => now().toISOString();

  /** Every session may go to this person: each needs its repository. */
  const checkReader = (name: string, owned: Peek[]) => {
    const reader = people.get(name);
    const lacking = [...new Set(owned.filter(s => s.repo && !people.mayRead(reader, s.repo)).map(s => s.repo!))];
    if (lacking.length) throw new Refused(`${name} cannot read ${lacking.map(people.repoName).join(', ')}, which some of these sessions' code comes from`);
  };
  const summary = (h: Kept, name: string): HandoffSummary => ({ id: h.id, from: h.from, to: h.to, name: h.name, note: h.note, state: h.state, at: h.at, ...(h.project ? { project: { repo: h.project, name: people.repoName(h.project) } } : {}), sessions: h.items.length, yours: h.to === name ? 'to take' : 'given', gone: h.gone });
  /** A giver the new owner stopped sharing with sees only that the session was there, not what it became. */
  const shown = (s: Peek, name: string, taken: boolean) => {
    const canRead = sessions.canRead({ name }, s.owner, s.id);
    return taken && !canRead ? { owner: s.owner, id: s.id, name: null, recordedBy: s.recordedBy, canRead } : { ...s, canRead };
  };
  const view = (h: Kept, name: string): Handoff => {
    const taken = h.state === 'accepted', owner = taken ? h.to : h.from;
    const found = OPEN.has(h.state) || taken ? h.items.map(i => ({ i, s: sessions.peek(taken || !i.now ? owner : h.to, i.now ?? i.session)! })).filter(x => x.s) : [];
    return { ...summary(h, name), sections: h.sections, missing: OPEN.has(h.state) || taken ? h.items.length - found.length : 0,
      items: found.map(({ s }) => ({ ...shown(s, name, taken), section: h.sections.some(x => x.id === h.place[s.id]) ? h.place[s.id] : null }) as HandoffItem) };
  };

  const offeredBy = (name: string) => new Set(all().filter(h => h.from === name && !h.gone.includes(h.from) && OPEN.has(h.state)).flatMap(h => h.items.map(i => i.session)));
  /** What a person could offer now. `unseen`: neither shared with anyone nor pushed with a commit. */
  const ready = (person: Party): ReadySession[] => {
    const offered = offeredBy(person.name), known: Record<string, Set<string>> = {};
    return sessions.list(person).filter(s => !offered.has(s.id)).map(s => ({
      id: s.id, name: s.name, repo: s.repo, turns: s.recorded.turns ?? 0, at: s.latest.at,
      unseen: !s.sharedWith.length && !(s.repo && (known[s.repo] ??= behind(s.repo).pushed).has(s.recordedAs)),
    })).sort((a, b) => b.at.localeCompare(a.at));
  };

  return {
    ready,

    /** The person's handoffs, newest first: given and received. */
    list(person: Party): HandoffSummary[] {
      return all().filter(h => sees(h, person.name)).sort((a, b) => b.at.localeCompare(a.at)).map(h => summary(h, person.name));
    },

    /** How many are waiting for this person to answer. */
    waiting(name: string): number { return all().filter(h => h.to === name && sees(h, name) && OPEN.has(h.state)).length; },

    /** The two people in it who are still here. */
    parties(id: string): string[] { const { h } = load(id); return h ? [h.from, h.to].filter(n => !h.gone.includes(n)) : []; },

    get(person: Party, id: string): Handoff { return view(mine(person, id), person.name); },

    /**
     * `sessions`: these; or `project`: every session of theirs from that repository, where
     * the unseen ones are left out, and named in the answer, unless `unseen` says they go too.
     */
    offer(person: Party, { to, name, note, sessions: ids, project, unseen = false }: Offer = {} as Offer): OfferedHandoff {
      if (!people.get(to)) throw new Error(`nobody called ${to} on this server`);
      if (to === person.name) throw new Error('these sessions are already yours');
      let leftOut: { id: string; name: string }[] = [];
      if (project !== undefined) {
        if (ids !== undefined) throw new Error('say a project or which sessions, not both');
        const own = ready(person).filter(s => s.repo === project);
        leftOut = unseen === true ? [] : own.filter(s => s.unseen).map(s => ({ id: s.id, name: s.name }));
        ids = own.filter(s => !leftOut.some(x => x.id === s.id)).map(s => s.id);
        if (!ids.length) throw new Refused(`nothing of yours to hand over in ${people.repoName(String(project))}${leftOut.length ? `, besides ${leftOut.length} that nobody else has seen` : ''}`);
      }
      if (!Array.isArray(ids) || !ids.length) throw new Error('say which sessions');
      const picked = [...new Set(ids.map(String))];
      if (picked.length > MAX_SESSIONS) throw new Error(`at most ${MAX_SESSIONS} sessions in one handoff`);
      const owned = picked.map(id => sessions.peek(person.name, id) ?? (() => { throw new NotFound(`you own no session ${id}`); })());
      checkReader(to, owned);
      const busy = offeredBy(person.name), twice = picked.find(id => busy.has(id));
      if (twice) throw new Refused(`${twice} is already offered in another handoff: withdraw that one first`);
      const id = `h-${randomBytes(4).toString('hex')}`;
      change(id, () => ({ id, from: person.name, to, name: oneLine(name, 80) || (project ? people.repoName(project) : owned[0].name), ...(project ? { project } : {}), note: String(note ?? '').trim().slice(0, 1000), state: 'offered', at: when(), items: picked.map(session => ({ session })), sections: [], place: {}, gone: [] }));
      events?.add({ what: 'handoff-offer', by: person.name, handoff: id, to, sessions: picked.length, ...(project ? { project } : {}) });
      return { ...this.get(person, id), ...(project ? { leftOut } : {}) };
    },

    accept(person: Party, id: string): Handoff {
      const h = mine(person, id);
      only(person, h, 'to', 'accept it');
      if (!OPEN.has(h.state)) throw new Refused(`this handoff was ${h.state}`);
      checkReader(h.to, h.items.map(i => sessions.peek(h.from, i.session)).filter(Boolean) as Peek[]);
      change(id, was => ({ ...was, state: 'accepting' }));
      const items: Kept['items'] = [];
      for (const { session } of h.items) {
        // Moved before the server stopped, or still the giver's; deleted in between: it is not there.
        const now = sessions.movedIn(h.to, id, `${h.from}/${session}`, () => sessions.transfer(h.from, session, h.to, person.name, { handoff: id, keepReader: true }).id);
        if (now) items.push({ session, now });
        groups.forget(h.from, session);  // the giver's private groups never travel
      }
      change(id, was => ({ ...was, state: 'accepted', at: when(), items }));
      events?.add({ what: 'handoff-accept', by: person.name, handoff: id, from: h.from, sessions: items.length });
      return this.get(person, id);
    },

    /** The receiver declines, or the giver withdraws; nothing has moved. */
    close(person: Party, id: string, state: 'declined' | 'withdrawn'): Handoff {
      const h = mine(person, id);
      only(person, h, state === 'declined' ? 'to' : 'from', state === 'declined' ? 'decline it' : 'withdraw it');
      if (h.state !== 'offered') throw new Refused(h.state === 'accepting' ? 'it is being accepted' : `this handoff was ${h.state}`);
      change(id, was => ({ ...was, state, at: when() }));
      events?.add({ what: `handoff-${state}`, by: person.name, handoff: id });
      return this.get(person, id);
    },

    /** The new owner sorts the work: one of addSection, renameSection, removeSection, move. */
    organize(person: Party, id: string, { addSection, renameSection, removeSection, move }: Organize = {}): Handoff {
      const h = mine(person, id);
      only(person, h, 'to', 'sort it');
      if (h.state !== 'accepted') throw new Refused('accept it first');
      const named = (raw: unknown, except?: string) => {
        const name = String(raw ?? '').trim().replace(/\s+/g, ' ');
        if (!SECTION.test(name)) throw new Error(`not a section name: "${name.slice(0, 70)}" (up to 60 characters, starting with a letter or digit)`);
        if (h.sections.some(s => s.id !== except && s.name.toLowerCase() === name.toLowerCase())) throw new Error(`there is already a section called ${name}`);
        return name;
      };
      const section = (sid: string) => h.sections.find(s => s.id === sid) ?? (() => { throw new NotFound('no such section'); })();
      let { sections, place } = h;
      if (addSection !== undefined) {
        if (sections.length >= MAX_SECTIONS) throw new Error(`at most ${MAX_SECTIONS} sections`);
        sections = [...sections, { id: `x-${randomBytes(4).toString('hex')}`, name: named(addSection) }];
      } else if (renameSection) {
        const s = section(renameSection.id), name = named(renameSection.name, s.id);
        sections = sections.map(x => x.id === s.id ? { ...x, name } : x);
      } else if (removeSection) {
        section(removeSection);
        sections = sections.filter(s => s.id !== removeSection);
        place = Object.fromEntries(Object.entries(place).filter(([, s]) => s !== removeSection));
      } else if (move) {
        if (move.section) section(move.section);
        const wanted = ([] as string[]).concat(move.session);
        const absent = wanted.find(s => !h.items.some(i => i.now === s));
        if (absent) throw new NotFound(`no session ${absent} in this handoff`);
        place = { ...place };
        for (const s of wanted) if (move.section) place[s] = move.section; else delete place[s];
      } else throw new Error('say what to change');
      change(id, was => ({ ...was, sections, place }));
      return this.get(person, id);
    },

    /** The person is being removed: what they offered or were offered is withdrawn, and the name is no longer theirs. */
    leave(name: string): void {
      for (const h of all().filter(x => sees(x, name))) {
        const gone = [...h.gone, name];
        if (gone.includes(h.from) && gone.includes(h.to)) { shelf.delete(key(h.id)); continue; }
        // Stopped while being accepted: what moved stays moved; the rest goes where the removal sends it.
        const moved = h.state === 'accepting' ? h.items.map(i => ({ ...i, now: sessions.movedIn(h.to, h.id, `${h.from}/${i.session}`) })).filter(i => i.now) : h.items;
        change(h.id, was => ({ ...was, gone, items: moved, state: was.state === 'offered' ? 'withdrawn' : was.state === 'accepting' ? 'accepted' : was.state }));
      }
    },

    /** What a removal gave to one person, as a handoff they can sort. The same removal makes it once. */
    fromRemoval({ name, to, ids, since }: { name: string; to: string; ids: string[]; since: string | undefined }): void {
      const id = `h-${createHash('sha256').update(`${name}\n${to}\n${since}`).digest('hex').slice(0, 8)}`;
      if (load(id).h) return;
      change(id, () => ({ id, from: name, to, name: `${name}'s work`, note: '', state: 'accepted', at: when(), items: ids.map(now => ({ session: now, now })), sections: [], place: {}, gone: [name] }));
    },
  };
}
