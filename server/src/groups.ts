// A person's groups: their own way to organize their own sessions, mostly those commits do
// not organize yet (in progress, on a branch, attached to no work). Private: one file per person,
// groups/<person>.json, holding the groups and which session sits in which. Nothing about groups
// is written into a session, so a teammate the session is shared with never sees it. A session
// sits under at most one group; groups do not nest. Deleting a group leaves its sessions as they
// are, ungrouped.
import { randomBytes } from 'node:crypto';
import type { Group } from './api.d.ts';
import type { Events } from './events.ts';
import { oneLine } from './share-file.ts';
import { StampMoved, type Shelf } from './shelf/folder.ts';
import { PERSON } from './people.ts';

const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._\/&()'-]{0,59}$/u;
const MAX_GROUPS = 200, MAX_ABOUT = 200;

type Kept = Omit<Group, 'sessions'>;
/** `filed`: session id → group id. */
interface Doc { groups: Kept[]; filed: Record<string, string> }
export type Groups = ReturnType<typeof personGroups>;

export class NoSuchGroup extends Error {}

export function personGroups(shelf: Shelf, { events, now = () => new Date() }: { events?: Events; now?: () => Date } = {}) {
  const key = (person: string) => {
    if (!PERSON.test(person)) throw new NoSuchGroup('no such group');
    return `groups/${person}.json`;
  };
  const load = (person: string): { data: Doc; stamp: string } => {
    const { bytes, stamp } = shelf.read(key(person));
    return { data: bytes ? JSON.parse(bytes.toString('utf8')) : { groups: [], filed: {} }, stamp };
  };
  const change = <T>(person: string, edit: (data: Doc) => { data: Doc; result: T }): T => {
    for (let tries = 0; ; tries++) {
      const { data, stamp } = load(person);
      const out = edit(data);
      try { shelf.write(key(person), Buffer.from(JSON.stringify(out.data, null, 1)), stamp); return out.result; }
      catch (error) { if (!(error instanceof StampMoved) || tries > 5) throw error; }
    }
  };
  const cleanName = (raw: unknown, groups: Kept[], except?: string) => {
    const name = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!NAME.test(name)) throw new Error(`not a group name: "${name.slice(0, 70)}" (up to 60 characters, starting with a letter or digit)`);
    if (groups.some(g => g.id !== except && g.name.toLowerCase() === name.toLowerCase())) throw new Error(`you already have a group called ${name}`);
    return name;
  };
  const cleanAbout = (raw: unknown) => raw === undefined ? undefined : oneLine(String(raw ?? ''), MAX_ABOUT);
  const find = (data: Doc, id: string) => {
    const g = data.groups.find(x => x.id === id);
    if (!g) throw new NoSuchGroup('no such group');
    return g;
  };
  const view = (data: Doc, g: Kept): Group => ({ ...g, sessions: Object.values(data.filed).filter(id => id === g.id).length });

  return {
    /** The person's groups, each with how many of their sessions it holds. */
    list(person: string): Group[] {
      const { data } = load(person);
      return data.groups.map(g => view(data, g));
    },

    /** Which group each of the person's sessions sits in: session id → group id. */
    filed(person: string): Record<string, string> {
      return { ...load(person).data.filed };
    },

    create(person: string, { name, about }: { name?: string; about?: string } = {}): Group {
      return change(person, data => {
        if (data.groups.length >= MAX_GROUPS) throw new Error(`at most ${MAX_GROUPS} groups`);
        const g = { id: `g-${randomBytes(4).toString('hex')}`, name: cleanName(name, data.groups), about: cleanAbout(about) ?? '', created: now().toISOString() };
        events?.add({ what: 'group-create', by: person, group: g.id, name: g.name });
        return { data: { ...data, groups: [...data.groups, g] }, result: view(data, g) };
      });
    },

    update(person: string, id: string, { name, about }: { name?: string; about?: string } = {}): Group {
      return change(person, data => {
        const was = find(data, id);
        const g: Kept = { ...was, ...(name !== undefined ? { name: cleanName(name, data.groups, id) } : {}), ...(about !== undefined ? { about: cleanAbout(about)! } : {}) };
        events?.add({ what: 'group-update', by: person, group: id, ...(name !== undefined ? { name: g.name } : {}), ...(about !== undefined ? { about: g.about } : {}) });
        const next = { ...data, groups: data.groups.map(x => x.id === id ? g : x) };
        return { data: next, result: view(next, g) };
      });
    },

    /** The group goes; its sessions stay, ungrouped. */
    remove(person: string, id: string): { deleted: string } {
      return change(person, data => {
        find(data, id);
        const filed = Object.fromEntries(Object.entries(data.filed).filter(([, g]) => g !== id));
        events?.add({ what: 'group-delete', by: person, group: id });
        return { data: { groups: data.groups.filter(g => g.id !== id), filed }, result: { deleted: id } };
      });
    },

    /** Puts one of the person's sessions under a group, or under none (group null). */
    file(person: string, sessionId: string, group: string | null): string | null {
      return change(person, data => {
        if (group !== null) find(data, group);
        const filed = { ...data.filed };
        if (group === null) delete filed[sessionId]; else filed[sessionId] = group;
        events?.add({ what: 'session-file', by: person, session: `${person}/${sessionId}`, group });
        return { data: { ...data, filed }, result: group };
      });
    },

    /** The person has left: their groups go with them. */
    clear(person: string): void {
      shelf.delete(key(person));
    },

    /** A deleted session leaves no trace in its owner's groups. */
    forget(person: string, sessionId: string): void {
      if (!(sessionId in load(person).data.filed)) return;
      change(person, data => {
        const filed = { ...data.filed };
        delete filed[sessionId];
        return { data: { ...data, filed }, result: undefined };
      });
    },
  };
}
