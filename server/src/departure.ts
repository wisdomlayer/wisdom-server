// When a person leaves: the sessions they own get a new owner; none is deleted, and none is
// left without one. The removal is refused until an Admin says who owns them now: one person, or a
// person per repository, since a session goes only to someone who can read its repository.
//
// Order matters, so that stopping anywhere loses nothing: check everything, take away the person's
// tokens, move the sessions one by one, then remove the person. Asking again carries on from there.
import type { Departure, Owned, Removal, Removed } from './api.d.ts';
import type { CiTokens } from './ci.ts';
import type { Decisions } from './decisions.ts';
import type { Events } from './events.ts';
import type { Groups } from './groups.ts';
import type { Handoffs } from './handoffs.ts';
import type { People } from './people.ts';
import type { OwnedSession, Sessions } from './sessions.ts';
import { Refused } from './team-data.ts';

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** ["priya", "repo-1234:diego"]: priya owns the sessions, diego those of that repository. */
export function newOwners(list: string[] = []): { all: string | undefined; repos: Map<string | undefined, string> } {
  const out: ReturnType<typeof newOwners> = { all: undefined, repos: new Map() };
  for (const item of list.map(s => String(s).trim()).filter(Boolean)) {
    const at = item.indexOf(':'), repo = at < 0 ? undefined : item.slice(0, at), name = item.slice(at + 1);
    if (!name || repo === '') throw new Error(`not a new owner: ${item} (use <name> or <repository id>:<name>)`);
    if (repo === undefined ? out.all : out.repos.has(repo)) throw new Error(`two new owners given for ${repo ?? 'the same sessions'}`);
    if (repo === undefined) out.all = name; else out.repos.set(repo, name);
  }
  return out;
}

export function departures({ people, sessions, groups, handoffs, ci, decisions, events }: { people: People; sessions: Sessions; groups: Groups; handoffs: Handoffs; ci?: CiTokens; decisions: Decisions; events: Events }) {
  const all = () => events.days().flatMap(day => events.day(day));
  /** What went to whom, from the log, so a removal that was stopped and asked again counts all of it. */
  const movedFrom = (name: string) => {
    const log = all(), since = log.findLastIndex(e => e.what === 'person-removed' && e.name === name);
    const owners: Record<string, Owned> = {}, ids: Record<string, string[]> = {};
    let count = 0, first: string | undefined;
    for (const e of log.slice(since + 1)) {
      if (e.what !== 'session-owner' || e.handoff || !e.from!.startsWith(`${name}/`)) continue;
      const [owner, id] = e.session!.split('/'), to = (owners[owner] ??= { sessions: 0, unshared: 0 });
      (ids[owner] ??= []).push(id);
      first ??= e.at;
      count++; to.sessions++;
      if (e.unshared) to.unshared++;
    }
    return { record: { sessions: count, owners }, ids, since: first };
  };

  return {
    /** What an Admin needs to choose new owners: counts per repository and who could own them. Never what they say. */
    preview(name: string): Departure {
      if (!people.get(name)) throw new Error(`nobody called ${name} on this server`);
      const by = Object.groupBy(sessions.ownedBy(name), s => s.repo ?? '');
      const others = people.list().filter(p => p.name !== name), theirs = decisions.leaving(name);
      return { name, ciTokens: (ci?.list() ?? []).filter(t => t.by === name).map(t => t.repoName), groups: (Object.entries(by) as [string, OwnedSession[]][]).map(([repo, list]) => ({
        repo: repo || null, sessions: list.length, unshared: list.filter(s => !s.sharedWith.length).length,
        canOwn: others.filter(p => !repo || people.mayRead(p, repo)).map(p => p.name),
      })), ...(theirs.proposals || theirs.unowned.length ? { decisions: theirs } : {}) };
    },

    /** Remove a person. `to`: who owns their sessions now (see newOwners). */
    remove(name: string, { to = [], by }: { to?: string[]; by: string }): Removed {
      const owned = sessions.ownedBy(name);
      if (!people.get(name) && !owned.length) return { removed: false, sessions: 0, owners: {} };

      people.needsAnotherAdmin(name);
      const owners = newOwners(to);
      const ownerOf = (s: OwnedSession) => owners.repos.get(s.repo) ?? owners.all;
      // Only counts and repositories: an Admin does not see what private sessions are about.
      const without = owned.filter(s => !ownerOf(s));
      if (without.length) {
        const repos = [...new Set(without.map(s => s.repo ?? 'no repository'))].sort();
        const unshared = without.filter(s => !s.sharedWith.length).length;
        throw new Refused(`${name} owns ${plural(without.length, 'session')} (${unshared} not shared with anyone; from ${repos.join(', ')}). Say who owns them now.`);
      }
      for (const next of new Set([owners.all, ...owners.repos.values()].filter(Boolean) as string[])) {
        if (next === name) throw new Error(`${name} is leaving: choose someone else as the new owner`);
        if (!people.get(next)) throw new Error(`nobody called ${next} on this server`);
      }
      for (const s of owned) {
        const next = ownerOf(s)!;
        if (s.repo && !people.mayRead(people.get(next), s.repo)) throw new Refused(`${next} cannot read repository ${people.repoName(s.repo)}, which some of these sessions' code comes from. Choose a new owner for it: ${s.repo}:<name>`);
      }

      const { unowned } = decisions.leaving(name);  // before anything changes: it refuses what a newer server made

      people.close(name);
      ci?.endOf(name, by);
      handoffs.leave(name);
      decisions.leave(name, by);
      for (const s of owned) sessions.transfer(name, s.id, ownerOf(s)!, by);
      sessions.unshareEverywhere(name, by);
      groups.clear(name);  // their private groups never travel
      const { record, ids, since } = movedFrom(name);
      for (const [owner, list] of Object.entries(ids)) handoffs.fromRemoval({ name, to: owner, ids: list, since });
      events.add({ what: 'person-removed', by, name, ...record });  // before the last step: never removed without a record
      people.drop(name);
      return { removed: true, ...record, ...(unowned.length ? { unowned } : {}) };
    },

    /** Every removal, newest first: who, by whom, and who owns the work now. For everyone signed in. */
    removed(): Removal[] {
      return all().filter(e => e.what === 'person-removed')
        .map(({ at, by, name, sessions: n = 0, owners = {} }) => ({ at, by: by!, name: name!, sessions: n, owners })).reverse();
    },
  };
}
