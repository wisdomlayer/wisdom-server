// Who can read which repository, as the code host says. An Admin connects a
// repository; from then on the host is asked again about every 10 minutes who can read it, and
// leaving it there ends access here. Without a code host (`host` undefined) an Admin's list decides.
import type { ConnectedRepository, Connection, Person } from './api.d.ts';
import type { Events } from './events.ts';
import type { CodeHost, HostReaders } from './hosts/github.ts';
import { BadRequest, Refused } from './team-data.ts';
import { StampMoved, type Shelf } from './shelf/folder.ts';

const KEY = 'connections.json', MINUTE = 60_000;
const ASK_AHEAD = 8 * MINUTE, ASK_AGAIN = 10 * MINUTE;
const TRUSTED_FOR = 30 * MINUTE;  // the host cannot be reached: how long its last answer still counts
const RETRY = 30_000;

/** The connected repositories by their Wisdom id; `id` is the host's own number for one. */
interface Doc { repos: Record<string, { id: number; name: string; by: string; at: string }> }
export type RepositoryAccess = ReturnType<typeof repositoryAccess>;

export class HostSilent extends Error {}

export function repositoryAccess(shelf: Shelf, { host, events, now = () => Date.now() }: { host?: CodeHost; events?: Events; now?: () => number } = {}) {
  let answers: HostReaders = new Map(), answeredAt = -Infinity, askedAt = -Infinity, asking: Promise<void> | undefined;
  const load = (): { doc: Doc; stamp: string } => {
    const { bytes, stamp } = shelf.read(KEY);
    return { doc: bytes ? JSON.parse(bytes.toString('utf8')) : { repos: {} }, stamp };
  };
  const change = <T>(edit: (doc: Doc) => T): T => {
    for (let tries = 0; ; tries++) {
      const { doc, stamp } = load();
      const result = edit(doc);
      try { shelf.write(KEY, Buffer.from(JSON.stringify(doc, null, 1)), stamp); return result; }
      catch (error) { if (!(error instanceof StampMoved) || tries > 5) throw error; }
    }
  };
  const ask = () => asking ??= (async () => {
    askedAt = now();
    await null;  // so `asking` is set before `finally` clears it
    try {
      const ids = Object.values(load().doc.repos).map(r => r.id), started = now();
      answers = ids.length ? await host!.readers(ids) : new Map();
      answeredAt = started;
    } catch (error) {
      console.error(`asking ${host!.name} who can read what failed: ${(error as Error).message}`);
    } finally { asking = undefined; }
  })();
  const trusted = () => now() - answeredAt < TRUSTED_FOR;

  return {
    host,

    /** Our id of a repository the host calls `id`, if it is connected. */
    repoOf: (id: number | undefined): string | undefined => Object.entries(load().doc.repos).find(([, r]) => r.id === id)?.[0],

    /** Asks the host now: it said that who can read what may have changed. */
    async again() { if (asking) await asking; await ask(); },

    /** Before a request is answered: ask the host again if its last answer is old. */
    async fresh() {
      if (!host) return;
      const age = now() - answeredAt;
      if (age < ASK_AHEAD || (!asking && now() - askedAt < RETRY)) return;
      const asked = ask();
      if (age >= ASK_AGAIN) await asked;
    },

    /** Does the host let this person read the repository? */
    allows(person: Pick<Person, 'github'>, repo: string): boolean {
      if (!host) return true;
      const connected = load().doc.repos[repo];
      const answer = connected && person.github && trusted() ? answers.get(connected.id) : undefined;
      return !!answer && (answer.everyone || answer.readers.has(person.github!.id));
    },

    /** Why not, for whoever asked. Throws HostSilent when the host has not answered lately. */
    whyNot(person: Person, repo: string): string | undefined {
      if (!host) return undefined;
      if (!load().doc.repos[repo]) return `repository ${repo} is not connected to this server: an Admin connects it`;
      if (!person.github) return `connect your ${host.name} account first: sign in to the dashboard`;
      if (!trusted()) throw new HostSilent(`${host.name} cannot be reached to check who can read this; try again soon`);
      return undefined;
    },

    /**
     * Why this person may not open sessions here at all, their own included: the host no longer lets
     * them read any connected repository, or they have not said who they are there. Undefined: they may.
     * An old "no" holds while the host is silent; the team's own pages are not behind this.
     */
    shutOut(person: Person): string | undefined {
      const connected = host ? Object.values(load().doc.repos) : [];
      if (!connected.length) return undefined;
      if (!person.github) return `connect your ${host!.name} account first: sign in to the dashboard`;
      if (answeredAt === -Infinity) throw new HostSilent(`${host!.name} cannot be reached to check what you can read; try again soon`);
      const reads = connected.some(r => { const a = answers.get(r.id); return a && (a.everyone || a.readers.has(person.github!.id)); });
      return reads ? undefined : `${host!.name} does not let ${person.github.login} read any of this team's repositories, so sessions are closed to you. Ask for access there, or ask an Admin`;
    },

    /** A connected repository's name on the host as last heard, so a rename is followed. */
    nameNow(repo: string): string | undefined {
      const connected = load().doc.repos[repo];
      return connected && answers.get(connected.id)?.name;
    },

    /** A repository's name on the host, or its id here. */
    label: (repo: string): string => load().doc.repos[repo]?.name ?? repo,

    list: (): Connection[] => Object.entries(load().doc.repos).map(([repo, { name, by, at }]) => ({ repo, name, by, at })).sort((a, b) => a.name.localeCompare(b.name)),

    /** What an Admin could connect: names of repositories the host lets this server see. */
    async available(): Promise<string[]> {
      const taken = new Set(Object.values(load().doc.repos).map(r => r.id));
      return (await host!.repositories()).filter(r => !taken.has(r.id)).map(r => r.name).sort();
    },

    /**
     * Connects a repository. Its Wisdom id comes from its own team file on the host, never from the
     * request, so nobody can point a repository's sessions at one that more people can read.
     */
    async connect(name: string, by: string): Promise<ConnectedRepository> {
      if (!host) throw new Refused('no code host is set up on this server');
      const found = (await host.repositories()).find(r => r.name.toLowerCase() === String(name).toLowerCase());
      if (!found) throw new BadRequest(`${name} is not among the repositories the ${host.name} App is installed on`);
      const repo = await host.wisdomId(found.name);
      if (!repo) throw new BadRequest(`${found.name} has no wisdom-team.yaml with a repoId on its main branch: set up Wisdom team mode there first`);
      const at = new Date(now()).toISOString();
      change(doc => {
        const there = doc.repos[repo];
        if (there && there.id !== found.id) throw new Refused(`${there.name} is already connected with the same repoId (${repo}). If the repository moved, disconnect that one first`);
        doc.repos[repo] = { id: found.id, name: found.name, by, at };
      });
      events?.add({ what: 'connect', by, repo, name: found.name });
      if (asking) await asking;  // it may have begun before this one was connected
      await ask();
      return { repo, name: found.name };
    },

    /** Nobody reads the repository's sessions until it is connected again; nothing is deleted. */
    disconnect(repo: string, by: string): ConnectedRepository {
      const gone = change(doc => { const was = doc.repos[repo]; delete doc.repos[repo]; return was; });
      if (!gone) throw new BadRequest('that repository is not connected');
      events?.add({ what: 'disconnect', by, repo, name: gone.name });
      return { repo, name: gone.name };
    },
  };
}
