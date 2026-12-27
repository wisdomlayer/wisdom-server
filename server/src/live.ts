// Live updates: an open dashboard keeps one connection here and is told that something
// changed, never what: it asks for that again as usual, so every access check stays in one place.
// Changes come from this server's own log, and from the code host, which calls us (a webhook) or,
// where it cannot reach this server or a call was lost, is asked while someone has a project open.
import type { ServerResponse } from 'node:http';
import type { RepositoryAccess } from './access.ts';
import type { Person } from './api.d.ts';
import type { ProjectCommits } from './commits.ts';
import type { Decisions } from './decisions.ts';
import type { Events } from './events.ts';
import type { Handoffs } from './handoffs.ts';
import type { People } from './people.ts';
import type { Sessions } from './sessions.ts';

/** One open connection: whose, and the project on their screen. */
interface Listener { name: string; project: string | undefined; res: ServerResponse }
interface Watch { last: string | undefined; asked: number; timer: NodeJS.Timeout | undefined; stop: boolean; said?: boolean }
/** How soon and how often: the tests make these short. */
export interface Pace { soon?: number; askEvery?: number; askRarely?: number }

const SOON = 1000;            // several changes at once are told once
const BEAT = 25_000;          // keeps the connection through proxies; also when we look whether they are still signed in
const ASK_EVERY = 10_000, ASK_RARELY = 2 * 60_000, AFTER_SILENCE = 60_000;
const MOST_EACH = 30;         // open connections per person; the oldest goes

export function liveUpdates({ people, sessions, handoffs, decisions, access, commits, events, now = () => Date.now(), moved, soon = SOON, askEvery = ASK_EVERY, askRarely = ASK_RARELY }: { people: People; sessions: Sessions; handoffs: Handoffs; decisions: Decisions; access: RepositoryAccess; commits?: ProjectCommits; events: Events; now?: () => number; /** The code host says that something in this project moved. */ moved?: (repo: string) => unknown } & Pace) {
  const open = new Set<Listener>(), due = new Map<string, NodeJS.Timeout>(), projects = new Map<string, Watch>();
  let calledAt = -Infinity;   // the code host last called us
  let closed = false;

  const write = (l: Listener, text: string) => { if (l.res.writableLength > 100_000) l.res.destroy(); else l.res.write(text); };
  const tell = (who: (l: Listener) => boolean, message: { project?: true; yours?: true; team?: true }) => { for (const l of open) if (who(l)) write(l, `data: ${JSON.stringify(message)}\n\n`); };
  const reads = (l: Listener, repo: string) => { try { return people.mayRead(people.get(l.name), repo); } catch { return false; } };
  /** Told once, a moment from now, however often it is asked for until then. */
  const later = (key: string, work: () => void) => {
    if (due.has(key) || closed) return;
    due.set(key, setTimeout(() => { due.delete(key); work(); }, soon).unref());
  };
  const project = (repo: string, fromHost?: boolean) => later(`${repo} ${!!fromHost}`, () => {
    if (fromHost) { commits?.forget(repo); moved?.(repo); }
    tell(l => l.project === repo && reads(l, repo), { project: true });
  });
  const person = (names: (string | undefined)[]) => { for (const name of new Set(names.filter(Boolean))) later(`person ${name}`, () => tell(l => l.name === name, { yours: true })); };

  events.on(e => {
    if (e.what === 'send') { project(e.repo!); person([e.by]); }  // it may be on their Sessions page
    else if (/^session-(push|attributes|share|unshare|owner|copy|delete|open)$/.test(e.what)) {
      const [owner, id] = e.session!.split('/');
      if (e.repo) project(e.repo);  // what a decision cites opened to it, or closed
      person([owner, e.by, e.from?.split('/')[0], ...e.with ?? [], ...sessions.readers(owner, id)]);
    } else if (e.what.startsWith('handoff-')) person([e.by, ...handoffs.parties(e.handoff!)]);
    else if (e.what.startsWith('decision-') && e.what !== 'decision-close') {  // that one was refused: nothing changed
      project(e.repo!);
      person([e.by, ...e.with ?? [], ...e.decision ? decisions.parties(e.repo!, e.decision as number) : []]);
    } else if (e.what.startsWith('group-') || e.what === 'session-file') person([e.by]);
    else if (/^(person|ci-token|connect$|disconnect$)/.test(e.what)) later('team', () => tell(() => true, { team: true }));
  });

  /** Asks the host, while anyone has the project open, whether anything in it moved. */
  async function watch(repo: string) {
    const w: Watch = { last: undefined, asked: 0, timer: undefined, stop: false };
    projects.set(repo, w);
    let wait: number;
    const ask = async () => {
      // From 10 projects open on, each less often, so that all of them together stay within the host's hourly limit.
      wait = calledAt > -Infinity ? askRarely : askEvery * Math.max(1, projects.size / 10);
      try {
        const began = now(), seen = await commits!.pulse(repo);
        if (w.stop) return;
        const changed = w.last === undefined ? commits!.forget(repo, began - 3000) : seen !== w.last;
        // Something moved since we last asked, and no call came: its calls do not arrive, so ask often again.
        if (w.last !== undefined && changed && calledAt < w.asked) { calledAt = -Infinity; wait = askEvery; }
        w.last = seen; w.asked = began;
        if (changed) project(repo, true);
      } catch (error) { w.said ??= console.error(`asking about changes failed: ${(error as Error).message}`) ?? true; wait = AFTER_SILENCE; }
      if (!w.stop) w.timer = setTimeout(ask, wait).unref();
    };
    await ask();
  }
  const settle = () => {
    const wanted = new Set([...open].map(l => l.project).filter(Boolean) as string[]);
    for (const [repo, w] of projects) if (!wanted.has(repo)) { w.stop = true; clearTimeout(w.timer); projects.delete(repo); }
    if (commits && !closed) for (const repo of wanted) if (!projects.has(repo)) watch(repo);
  };

  return {
    /** Keeps `res` open for this person; `project`: the one on their screen, if they can read it. */
    listen(who: Person, repo: string | undefined, res: ServerResponse, stillSignedIn: () => unknown): void {
      const l: Listener = { name: who.name, project: repo && people.mayRead(who, repo) ? repo : undefined, res };
      const own = [...open].filter(x => x.name === l.name);
      if (own.length >= MOST_EACH) own[0].res.end();
      open.add(l);
      const beat = setInterval(() => { if (stillSignedIn()) write(l, ':\n\n'); else res.end(); }, BEAT).unref();
      res.on('close', () => { clearInterval(beat); open.delete(l); settle(); });
      write(l, 'retry: 3000\n\n');
      settle();
    },

    /** The code host called: { id: the repository there, access: who may read what may have changed }. */
    called({ id, access: who }: { id?: number; access: boolean }): void {
      calledAt = now();
      const repo = access.repoOf(id);
      if (who) access.again().then(() => later('team', () => tell(() => true, { team: true })));
      if (repo) project(repo, true);
    },

    close(): void {
      closed = true;
      for (const timer of due.values()) clearTimeout(timer);
      for (const l of open) l.res.end();
    },
  };
}
