// Requests of signed-in people and CI tokens that were refused or failed (D-29), so that an Admin can
// tell "it never came" from "it was refused". What succeeds is in the log of events (events.ts),
// which stays; these lines go after 30 days, and no backup holds them.
//
// A line has no content: the address without its query (that holds what people search for), and
// what kind of failure it was, not the message, which can repeat what somebody typed.
import type { FailedRequest, FailedRequests } from './api.d.ts';
import type { Shelf } from './shelf/folder.ts';
import { BadRequest } from './team-data.ts';

const DAY = 24 * 60 * 60 * 1000, KEPT_DAYS = 30, SHOWN_DAYS = 7, SHOWN = 1000, LONGEST = 300;
const KIND: Record<number, string> = { 400: 'not understood', 401: 'signed out', 403: 'not allowed', 404: 'not found', 409: 'refused', 413: 'too large', 503: 'the code host did not answer' };

export const isFailureLog = (key: string): boolean => key.startsWith('failures/');
/** The code a laptop signs in with is a secret while it works. */
const withoutCodes = (path: string) => path.replace(/^(\/v1\/laptops\/)[^/]+/, '$1…');

export function failedRequests(shelf: Shelf, { now = () => Date.now() }: { now?: () => number } = {}) {
  const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
  const days = () => shelf.children('failures').map(name => name.replace(/\.jsonl$/, ''));
  return {
    /** Never throws: the person gets their answer, whatever becomes of the line. `path`: undefined where it is none the server knows. */
    add({ by, method, path, status }: { by: string; method: string; path?: string; status: number }): void {
      try {
        const line: FailedRequest = { at: new Date(now()).toISOString(), by, method, path: path === undefined ? 'an unknown address' : withoutCodes(path).slice(0, LONGEST), status, kind: KIND[status] ?? 'the server failed' };
        shelf.append(`failures/${line.at.slice(0, 10)}.jsonl`, JSON.stringify(line));
      } catch (error) { console.error('a failed request was not noted:', (error as Error).message); }
    },

    /** The newest first. `since`: a time, the last 7 days if not said. */
    list({ since, by }: { since?: string; by?: string } = {}): FailedRequests {
      const from = since === undefined ? now() - SHOWN_DAYS * DAY : Date.parse(since);
      if (Number.isNaN(from)) throw new BadRequest('since is a date, such as 2026-12-24');
      const oldest = Math.max(from, now() - KEPT_DAYS * DAY), found: FailedRequest[] = [];
      for (const day of days()) if (day >= dayOf(oldest)) {
        for (const line of shelf.get(`failures/${day}.jsonl`)?.toString('utf8').split('\n') ?? []) {
          let one: FailedRequest;
          try { one = JSON.parse(line); } catch { continue; }  // the end, or a line cut short by a crash
          if (Date.parse(one.at) >= oldest && (!by || one.by === by)) found.push(one);
        }
      }
      return { since: new Date(oldest).toISOString(), keptDays: KEPT_DAYS, total: found.length, failures: found.reverse().slice(0, SHOWN) };
    },

    /** Takes out the days whose every line is over 30 days old. */
    expire(): void {
      const oldest = dayOf(now() - KEPT_DAYS * DAY);
      for (const day of days()) if (day < oldest) shelf.delete(`failures/${day}.jsonl`);
    },
  };
}
