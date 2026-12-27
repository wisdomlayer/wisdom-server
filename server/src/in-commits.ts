// A person's sessions that went with commits: the team's read-only copies, listed for whoever
// sent them. Whose a session is comes from this server's own log of who was signed in when it first
// arrived, never from the git name inside it, which nobody verifies. The person's private push of the
// same session is another copy under the same id: each names the other.
import type { CommitSession, Person, Recorded } from './api.d.ts';
import type { AuditEvent, Events } from './events.ts';
import type { People } from './people.ts';
import type { SessionCommits } from './session-commits.ts';
import type { Sessions } from './sessions.ts';
import { oneLine, readShareFile } from './share-file.ts';
import type { TeamData } from './team-data.ts';
import type { SessionMeta } from './wisdom-formats.d.ts';

const ITEM = /^session:([^/=]+)\/([^/=]+)=/;
interface Sent { repo: string; recorder: string; id: string; by: string; at: string }
export type InCommits = ReturnType<typeof sessionsInCommits>;

export function sessionsInCommits({ team, behind, sessions, people, events, now = () => new Date() }: { team: TeamData; behind: SessionCommits; sessions: Sessions; people: People; events: Events; now?: () => Date }) {
  let sent: Map<string, Sent> | undefined;      // each session's first sending; read from the log once, then kept up
  const facts = new Map<string, Recorded>();    // by the file's name, which is its content: it never changes
  const note = (into: Map<string, Sent>, e: AuditEvent, at: string) => {
    if (e.what !== 'send' || !e.repo || !e.by || !Array.isArray(e.put)) return;
    for (const item of e.put) {
      const m = ITEM.exec(String(item)), key = m && `${e.repo} ${m[1]}/${m[2]}`;
      if (m && !into.has(key!)) into.set(key!, { repo: e.repo, recorder: m[1], id: m[2], by: e.by, at });
    }
  };
  events.on(e => { if (sent) note(sent, e, now().toISOString()); });
  const all = () => {
    if (!sent) {
      const read = new Map<string, Sent>();
      for (const day of events.days()) for (const e of events.day(day)) note(read, e, e.at);
      sent = read;
    }
    return sent;
  };

  /** Theirs, where they may still read the repository. Someone given a removed person's name later starts with none. */
  const theirs = (person: Person): Sent[] => {
    const reads = new Map<string, boolean>();
    return [...all().values()].filter(s => {
      if (s.by !== person.name || (person.since && s.at < person.since)) return false;
      if (!reads.has(s.repo)) reads.set(s.repo, people.mayRead(person, s.repo));
      return reads.get(s.repo)!;
    });
  };

  return {
    /** Newest first. */
    async list(person: Person): Promise<CommitSession[]> {
      const out: CommitSession[] = [], own = new Map(sessions.list(person).filter(s => !s.copied).map(s => [`${s.repo} ${s.recordedAs}`, s.id]));
      for (const [repo, items] of Map.groupBy(theirs(person), s => s.repo)) {
        const here = team.view(repo), { ends } = behind(repo);
        for (const { recorder, id } of items) {
          const key = `${recorder}/${id}`, file = here.fileName('session', key, 'session.wisdom-share');
          if (!file) continue;  // deleted for the team since
          if (!facts.has(file)) {
            await new Promise(resolve => setImmediate(resolve));  // a long file takes a moment to read: others are answered in between
            const bytes = here.file('session', key, 'session.wisdom-share');
            if (!bytes) continue;
            try { facts.set(file, readShareFile(bytes, id).recorded); } catch { facts.set(file, { turns: 0 }); }
          }
          let meta: SessionMeta = {};
          try { meta = JSON.parse(here.file('session', key, 'meta.json')!.toString('utf8')); } catch {}
          const recorded = facts.get(file)!, yours = own.get(`${repo} ${id}`);
          out.push({ repo, repoName: people.repoName(repo), recorder, id, name: recorded.firstRequest ? oneLine(recorded.firstRequest) : id,
            recorded: { ...recorded, harness: recorded.harness ?? meta.harness }, pushedAt: meta.pushedAt,
            commits: [...ends(id)].sort(([a], [b]) => b - a).flatMap(([turn, at]) => at.map(e => ({ ...e, turn }))), ...(yours ? { yours } : {}) });
        }
      }
      return out.sort((a, b) => String(b.pushedAt ?? '').localeCompare(String(a.pushedAt ?? '')));
    },

    /** Where the same session went with commits, for its owner's private copy; undefined: nowhere they can read. */
    of(person: Person, repo: string | undefined, id: string): { repo: string; recorder: string; id: string } | undefined {
      const found = theirs(person).find(s => s.repo === repo && s.id === id && team.view(s.repo).has('session', `${s.recorder}/${s.id}`));
      return found && { repo: found.repo, recorder: found.recorder, id };
    },

    /** The id of the person's own private copy of a session that went with commits. */
    yours(person: Person, repo: string, id: string): string | undefined {
      return sessions.list(person).find(s => s.repo === repo && s.recordedAs === id && !s.copied)?.id;
    },
  };
}
