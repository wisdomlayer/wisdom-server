// A person's sessions that decisions cite: their private ones and those that went with their
// commits, each with the decisions and open proposals that rest on it, in the projects they can read.
import type { CommitSession, DecisionSession, Person } from './api.d.ts';
import { turnsOf, type Decisions } from './decisions.ts';
import type { People } from './people.ts';
import type { Sessions } from './sessions.ts';

/** `committed`: those of theirs that went with commits (in-commits.ts). Newest first. */
export function sessionsInDecisions({ person, decisions, sessions, people, committed }: { person: Person; decisions: Decisions; sessions: Sessions; people: People; committed: CommitSession[] }): DecisionSession[] {
  const cited = new Map<string, DecisionSession['decisions']>();
  for (const { repo, d } of decisions.toFind(person)) {
    const texts = [...(d.state === 'current' ? [{ text: d.versions.at(-1)!, proposal: undefined }] : []), ...d.proposals.filter(p => p.state === 'open').map(p => ({ text: p.drafts.at(-1)!, proposal: p.number }))];
    for (const { text, proposal } of texts) for (const [session, turns] of Map.groupBy(turnsOf(text.points), s => s.session)) {
      // A change to a decision that rests on it already is there too: it may be why the session is open as far as it is.
      const there = cited.get(session) ?? [];
      there.push({ repo, repoName: people.repoName(repo), number: d.number, ...(proposal ? { proposal } : {}), title: text.title, turns: turns.map(t => t.turn).sort((a, b) => a - b) });
      cited.set(session, there);
    }
  }
  const out: DecisionSession[] = [], seen = new Set<string>();
  // One can be there twice, private and with commits: the private one has all of it, and leads to the other.
  for (const s of sessions.list(person)) if (cited.has(s.recordedAs) && !seen.has(s.recordedAs)) {
    seen.add(s.recordedAs);
    out.push({ id: s.id, name: s.name, ...(s.repo ? { repo: s.repo, repoName: people.repoName(s.repo) } : {}), recorded: s.recorded, at: s.latest.at, ...(s.opened ? { opened: s.opened } : {}), open: { owner: s.owner, id: s.id }, decisions: cited.get(s.recordedAs)! });
  }
  for (const s of committed) if (cited.has(s.id) && !seen.has(s.id)) {
    seen.add(s.id);
    out.push({ id: s.id, name: s.name, repo: s.repo, repoName: s.repoName, recorded: s.recorded, at: s.pushedAt, open: { repo: s.repo, recorder: s.recorder, id: s.id }, decisions: cited.get(s.id)! });
  }
  return out.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
}
