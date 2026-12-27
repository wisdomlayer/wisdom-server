// Everything that changes who may do what, or what the team holds, as one line per event,
// only ever added to: the audit log now, and what the catalogue is rebuilt from later.
import type { Owned } from './api.d.ts';
import type { Shelf } from './shelf/folder.ts';

/** `what` happened, and whatever says more about it; the named fields are those read again here. */
export interface AuditEvent {
  what: string;
  by?: string;
  name?: string | null;
  repo?: string;
  /** `<owner>/<id>` */
  session?: string;
  from?: string;
  with?: string | string[];
  handoff?: string;
  unshared?: boolean;
  sessions?: number;
  owners?: Record<string, Owned>;
  [detail: string]: unknown;
}
export type LoggedEvent = AuditEvent & { at: string };
export type Events = ReturnType<typeof eventLog>;

export function eventLog(shelf: Shelf, now: () => Date = () => new Date()) {
  const listeners: ((event: AuditEvent) => void)[] = [];
  const keyOf = (day: string) => `events/${day}.jsonl`;
  return {
    add(event: AuditEvent): void {
      const at = now();
      shelf.append(keyOf(at.toISOString().slice(0, 10)), JSON.stringify({ at: at.toISOString(), ...event }));
      for (const hear of listeners) try { hear(event); } catch (error) { console.error(error); }  // what happened has happened
    },
    /** Calls `hear` with every event from now on. */
    on(hear: (event: AuditEvent) => void): void { listeners.push(hear); },
    /** One day's events, oldest first. */
    day(day: string): LoggedEvent[] {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
      const bytes = shelf.get(keyOf(day));
      return bytes ? bytes.toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    },
    days(): string[] {
      return shelf.children('events').map(name => name.replace(/\.jsonl$/, '')).sort();
    },
  };
}
