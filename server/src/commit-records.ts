// Reading Wisdom's records and links out of the team's data: how a commit came to be.
import type { CameFrom } from './api.d.ts';
import type { TeamView } from './team-data.ts';
import type { CommitLink, CommitRecord } from './wisdom-formats.d.ts';

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const MOST_LINKS = 200;  // how many commits one link can lead back through
export const list = <T>(value: T[] | undefined): T[] => Array.isArray(value) ? value : [];
export const json = <T>(bytes: Buffer | undefined): T | undefined => { try { return JSON.parse(bytes?.toString('utf8')!); } catch { return undefined; } };

/** A commit's record, or that there is one in a format this server cannot read. */
export type FoundRecord = (CommitRecord & { newer?: undefined }) | { newer: true };
/** A record, with the commit it was made for. */
export interface Told { sha: string; record: CommitRecord }

/** Wisdom's record of a commit: the record, { newer: true } for a format this server cannot read, or undefined. */
export const recordOf = (here: TeamView, sha: string): FoundRecord | undefined => {
  const r = json<CommitRecord>(here.file('record', sha, 'record.json'));
  if (r?.kind !== 'wisdom-commit-record' || r.commit?.sha !== sha) return undefined;
  return r.version === 1 ? r : { newer: true };
};
export const linkOf = (here: TeamView, sha: string): CameFrom | undefined => {
  const l = json<CommitLink>(here.file('link', sha, 'link.json'));
  return l?.kind === 'wisdom-commit-link' && l.version === 1 ? { from: list(l.from).filter(s => SHA.test(s)), how: String(l.how), weak: l.basis === 'order' || l.basis === 'patch-id', pr: Number(l.pr) || undefined } : undefined;
};
const HOW = ['amend', 'rebase', 'squash-merge', 'rebase-merge', 'filter-repo', 'rewrite'], BASIS = ['git', 'github', 'commit-map', 'patch-id', 'order'];

/**
 * What Wisdom's own reader needs to say how a commit came to be: the stored records and
 * links of the commit and of all its links lead back to. One it could not read is left out, not an error:
 * `newer` says so. `landed`: the link to use where none is stored, known from the code host.
 */
export function givenFor(here: TeamView, sha: string, landed?: CameFrom) {
  const records: Record<string, object> = {}, links: Record<string, object> = {}, sessions = new Set<string>();
  let newer = false;
  const seen = new Set<string>(), todo = [sha];
  while (todo.length && seen.size < MOST_LINKS) {
    const at = todo.shift()!;
    if (seen.has(at)) continue;
    seen.add(at);
    const record = recordOf(here, at);
    if (record && !record.newer && [record.steps, record.files, record.sessions].every(Array.isArray)) {
      records[at] = record;
      for (const s of record.sessions!) sessions.add(`${s.recorder ?? record.recorder}/${s.id}`);
    } else if (record) newer = true;
    let link = json<CommitLink>(here.file('link', at, 'link.json'));
    if (!link && at === sha && landed) link = { kind: 'wisdom-commit-link', version: 1, commit: sha, from: landed.from, how: landed.how, basis: 'github', pr: landed.pr };
    if (!link) continue;
    if (link.kind === 'wisdom-commit-link' && link.version === 1 && link.commit === at && Array.isArray(link.from) && link.from.every(s => SHA.test(s)) && HOW.includes(link.how!) && BASIS.includes(link.basis!)) {
      links[at] = link;
      todo.push(...link.from);
    } else newer = true;
  }
  return { records, links, sessions: [...sessions], newer };
}
const explains = (r: CommitRecord) => list(r.files).every(f => f.complete !== false && list(f.pieces).every(p => !p.unexplained));

/**
 * The records that tell how a commit came to be: its own, and, where that one leaves something out
 * or is not there, those of the commits git or GitHub made it from (an amend, a rebase, a squash).
 */
export function recordsOf(here: TeamView, sha: string, landed?: CameFrom): { records: Told[]; link: CameFrom | undefined; newer: boolean } {
  const own = recordOf(here, sha), records: Told[] = [];
  const link = linkOf(here, sha) ?? (own && !own.newer && explains(own) ? undefined : landed);
  let newer = !!own?.newer;
  if (own && !own.newer) records.push({ sha, record: own });
  if (link && !(records.length && explains(own as CommitRecord))) {
    const seen = new Set([sha]), todo = [...link.from];
    while (todo.length && seen.size < MOST_LINKS) {
      const at = todo.shift()!;
      if (seen.has(at)) continue;
      seen.add(at);
      const record = recordOf(here, at);
      if (record?.newer) newer = true;
      else if (record) records.push({ sha: at, record });
      if (!record || record.newer || !explains(record)) todo.push(...linkOf(here, at)?.from ?? []);
    }
  }
  return { records, link, newer };
}
