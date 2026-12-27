// A project's commits: the code host says what they are, and Wisdom's records, kept here as
// team data, say which recorded turns made each change. Commits are asked for when
// someone looks and held in memory a few minutes; the code is never stored here. Whoever may read
// the repository may read all of this: app.ts checks that before any call.
import type { RepositoryAccess } from './access.ts';
import type { Branch, BranchPage, BranchPull, CameFrom, ChangedFile, Commit, CommitInList, CommitPage, CommitRef, Counted, End, ExplainedFile, Peek, Pull, PullPage, PullState, SessionBehind, SessionBehindBy, SortedSessions, Together, Turn } from './api.d.ts';
import { HostUnreachable, type CodeHost, type HostCommit, type PullBehind } from './hosts/github.ts';
import { hostText } from './host-text.ts';
import { json, linkOf, list, recordOf, recordsOf, type Told } from './commit-records.ts';
import { lastPoint } from './last-point.ts';
import type { SessionCommits } from './session-commits.ts';
import { NotFound } from './sessions.ts';
import type { TeamData, TeamView } from './team-data.ts';
import type { turnReader } from './turns.ts';
import type { SessionMeta } from './wisdom-formats.d.ts';

const MINUTE = 60_000, LISTS_FOR = 2 * MINUTE, COMMIT_FOR = 60 * MINUTE, MOST_HELD = 300;

interface Explained { turns: Map<string, ExplainedFile['turns'][number]>; pieces: number; unexplained: number }
export type ProjectCommits = ReturnType<typeof projectCommits>;
/** Sessions as a handoff has them: what `sorted` needs of each. */
export type Sortable = Pick<Peek, 'id' | 'repo' | 'recordedAs' | 'startedAt' | 'pushedAt'>;
export interface CommittedSession {
  about: { recorder: string; id: string; harness?: string; by?: string; startedAt?: string; pushedAt?: string };
  turns: Turn[];
  ends: Map<number, End[]>;
}

/** Answers of the code host, held a while; the oldest go first. Asked for twice at once: asked once. */
function holder(now: () => number) {
  const held = new Map<string, { at: number; until: number; answer: Promise<unknown> }>();
  const hold = async <T>(key: string, lasts: number, ask: () => Promise<T>): Promise<T> => {
    const kept = held.get(key);
    if (kept && kept.until > now()) return kept.answer as Promise<T>;
    const one = { at: now(), until: Infinity, answer: ask() };
    held.delete(key);
    held.set(key, one);
    if (held.size > MOST_HELD) held.delete(held.keys().next().value!);
    try { return await one.answer; }
    catch (error) { if (held.get(key) === one) held.delete(key); throw error; }
    finally { one.until = now() + lasts; }
  };
  /** Forgets those `matches` names, asked for before then; one still on its way is not kept either. */
  hold.forget = (matches: (key: string) => boolean, before: number) => {
    let any = false;
    for (const [key, { at }] of held) if (at <= before && matches(key)) { held.delete(key); any = true; }
    return any;
  };
  return hold;
}

export function projectCommits({ team, behind, access, host, turns, now = () => Date.now() }: { team: TeamData; behind: SessionCommits; access: RepositoryAccess; host: CodeHost; turns: ReturnType<typeof turnReader>; now?: () => number }) {
  const hold = holder(now), text = hostText({ access, host, now });

  const sessionId = (recorder: string, id: string) => `${recorder}/${id}`;
  const turnOf = (position: string | undefined) => Number(/^t(\d+)/.exec(position!)?.[1]) || undefined;

  /**
   * The sessions behind these records, each with its last point (see last-point.ts). Of several
   * commits (a squash, a pull request, a branch), each session's latest last point.
   */
  function sessionsIn(here: TeamView, records: Told[]): SessionBehind[] {
    const found = new Map<string, SessionBehind>();
    for (const { record } of records) {
      for (const s of list(record.sessions)) {
        const recorder = s.recorder ?? record.recorder, key = sessionId(recorder, s.id), point = lastPoint(s);
        if (!found.has(key)) found.set(key, { recorder, id: s.id, harness: s.harness, here: here.has('session', key) });
        const at = found.get(key)!;
        if (point && !(at.lastPoint! >= point)) at.lastPoint = point;
      }
    }
    return [...found.values()];
  }
  /** The same, with who recorded each and when. */
  function sessionsOf(here: TeamView, records: Told[]): SessionBehindBy[] {
    return sessionsIn(here, records).map(s => {
      const meta = s.here ? json<SessionMeta>(here.file('session', sessionId(s.recorder, s.id), 'meta.json')) : undefined;
      // The name git has for them, never the address: this page does not need it.
      return { ...s, by: meta?.identity?.name, startedAt: meta?.startedAt };
    });
  }

  /** For each file: the turns that changed it, and how many of its pieces no recorded step made. */
  function workOn(records: Told[]): Map<string | undefined, Explained> {
    const files = new Map<string | undefined, Explained>();
    for (const { record } of records) {
      const steps = list(record.steps);
      const recorderOf = (id: string) => list(record.sessions).find(s => s.id === id)?.recorder ?? record.recorder;
      for (const f of list(record.files)) {
        const at: Explained = files.get(f.path) ?? { turns: new Map(), pieces: 0, unexplained: 0 };
        files.set(f.path, at);
        const pieces = list(f.pieces), cited = new Set(pieces.length ? pieces.flatMap(p => list(p.steps)) : list(f.chain));
        at.pieces += pieces.length || 1;
        at.unexplained += pieces.length ? pieces.filter(p => p.unexplained || !list(p.steps).length).length : cited.size ? 0 : 1;
        for (const i of cited) {
          const turn = turnOf(steps[i]?.position);
          if (turn) at.turns.set(`${steps[i].session}:${turn}`, { recorder: recorderOf(steps[i].session), session: steps[i].session, turn });
        }
      }
    }
    return files;
  }

  /**
   * The pull requests these commits came in by. What GitHub does not say, or the App may not ask, is
   * left out: a commit is shown without it.
   */
  const pullsOf = (name: string, shas: string[]) => orNone(askPullsOf(name, shas));
  async function askPullsOf(name: string, shas: string[]): Promise<Map<string, PullBehind>> {
    const wanted = [...new Set(shas)].sort(), parts: string[][] = [], out = new Map<string, PullBehind>();
    for (let i = 0; i < wanted.length; i += 100) parts.push(wanted.slice(i, i + 100));
    const next = async () => { for (let part: string[] | undefined; (part = parts.shift());) for (const [sha, p] of await hold(`${name} pulls of ${part.join()}`, 10 * MINUTE, () => host.pullsOf(name, part!))) out.set(sha, p); };
    await Promise.all([next(), next(), next(), next()]);
    return out;
  }
  const orNone = async <T>(asked: Promise<T>, otherwise: T = new Map() as T): Promise<T> => {
    try { return await asked; }
    catch (error) { if (!(error instanceof HostUnreachable)) throw error; console.error(error.message); return otherwise; }
  };
  async function allBranches(name: string) {
    const found = await hold(`${name} branches`, LISTS_FOR, () => host.branches(name));
    if (!found) throw new NotFound('no such project');
    return found;
  }
  /**
   * A commit a merge made on the host, as a link to the commits it was made from; undefined for any
   * other. A rebase merge keeps each message, so there the last commit stands for the last one only.
   */
  function landedFrom(c: HostCommit, pull: PullBehind | undefined): CameFrom | undefined {
    if (!pull?.commits.length || pull.landed !== c.sha) return undefined;
    const rebased = c.parents < 2 && pull.commits.length > 1 && pull.lastMessage?.trim() === c.message.trim();
    return { from: rebased ? pull.commits.slice(-1) : pull.commits, how: c.parents > 1 ? 'merge' : rebased ? 'rebase-merge' : 'squash-merge', pr: pull.number };
  }

  const brief = (here: TeamView, sha: string, landed?: CameFrom): Omit<CommitInList, keyof CommitRef> => {
    const { records, link, newer } = recordsOf(here, sha, landed);
    const behind = sessionsIn(here, records);
    return { recorded: records.length > 0, sessions: new Set(behind.map(s => s.id)).size, behind, partly: partly(records), ...(link ? { how: link.how, pr: link.pr, from: link.from.slice(0, 8), weak: link.weak } : {}), ...(newer ? { newer } : {}) };
  };
  /** Is there a change here that no recorded step made? */
  const partly = (records: Told[]) => [...workOn(records).values()].some(f => f.unexplained > 0);
  const withWork = (files: ChangedFile[], records: Told[]): ExplainedFile[] => {
    const work = workOn(records);
    return files.map(f => {
      const w = work.get(f.path) ?? work.get(f.previous);
      return { ...f, turns: w ? [...w.turns.values()] : [], pieces: w?.pieces ?? 0, unexplained: w?.unexplained ?? 0 };
    });
  };
  /** How many of these commits have a record, and how many sessions are behind them. */
  const counted = (here: TeamView, shas: string[]): Counted => {
    const behind = shas.map(sha => recordsOf(here, sha).records);
    return { recorded: behind.filter(r => r.length).length, partly: behind.some(partly), sessions: new Set(behind.flatMap(r => r.flatMap(({ record }) => list(record.sessions).map(s => s.id)))).size };
  };
  /** Several commits as one piece of work: the turns and sessions behind all of them together. */
  const together = (here: TeamView, commits: CommitRef[], files: ChangedFile[]): Together => {
    const all = new Map<string, Told>();
    const shown = commits.map(c => {
      for (const r of recordsOf(here, c.sha).records) all.set(r.sha, r);
      return { ...c, ...brief(here, c.sha) };
    });
    const records = [...all.values()];
    return { commits: shown, recorded: records.length > 0, newer: shown.some(c => c.newer), files: withWork(files, records), sessions: sessionsOf(here, records) };
  };
  const need = (name: string | undefined): string => { if (!name) throw new NotFound('that project is not connected'); return name; };

  return {
    /** Something changed there: forget what may be different now. A commit by its sha never is. */
    forget(repo: string, before = now()): boolean {
      const name = access.nameNow(repo);
      if (!name) return false;
      host.forget(name);
      text.stale(repo);
      return hold.forget(key => key.startsWith(`${name} `) && !/^(commit|compare) /.test(key.slice(name.length + 1)), before);
    },

    /** Its pull requests' and commits' titles and descriptions, for search. */
    text,

    /** A line that differs once anything in the project has moved. */
    pulse: (repo: string): Promise<string> => host.pulse(need(access.nameNow(repo))),

    /** { main, names }: to pick one from, the main one first. */
    async branchNames(repo: string): Promise<{ main?: string; names: string[] }> {
      const { main, branches } = await allBranches(need(access.nameNow(repo)));
      return { main, names: [...new Set([...main ? [main] : [], ...branches.map(b => b.name)])] };
    },

    /** One page of the branches other than the main one, last worked on first, compared with it. */
    async branches(repo: string, { page, per, search = '' }: { page: number; per: number; search?: string }): Promise<BranchPage> {
      const name = need(access.nameNow(repo)), { main, branches } = await allBranches(name), wanted = search.trim().toLowerCase();
      const all = branches.filter(b => b.name !== main && b.name.toLowerCase().includes(wanted)).sort((a, b) => (Date.parse(b.at!) || 0) - (Date.parse(a.at!) || 0));
      const shown = all.slice((page - 1) * per, page * per), names = shown.map(b => b.name), key = shown.map(b => `${b.name} ${b.sha}`).join('\n');
      const [compared, pulls] = await Promise.all([
        hold(`${name} compared ${key}`, LISTS_FOR, () => host.compared(name, names)),
        orNone(hold(`${name} pulls from ${key}`, LISTS_FOR, () => host.branchPulls(name, names))),
      ]);
      const here = team.view(repo);
      return { main, page, per, pages: Math.max(1, Math.ceil(all.length / per)), total: all.length, branches: shown.map(b => {
        const { ahead, behind, commits = [] }: { ahead?: number; behind?: number; commits?: string[] } = compared.get(b.name) ?? {};
        return { ...b, ahead, behind, ...counted(here, commits), ...(pulls.has(b.name) ? { pull: pulls.get(b.name) } : {}) };
      }) };
    },

    /** One branch: what it has that the main one does not, and the turns and sessions behind that. */
    async branch(repo: string, wanted: string): Promise<Branch> {
      const name = need(access.nameNow(repo)), { main, branches } = await allBranches(name);
      const b = branches.find(x => x.name === wanted), base = branches.find(x => x.name === main);
      if (!b || !base) throw new NotFound(`no branch called ${wanted}`);
      const [diff, pulls] = await Promise.all([
        hold(`${name} compare ${base.sha} ${b.sha}`, COMMIT_FOR, () => host.compare(name, base.sha, b.sha)),
        orNone(hold(`${name} pulls from ${b.name} ${b.sha}`, LISTS_FOR, () => host.branchPulls(name, [b.name]))),
      ]);
      if (!diff) throw new NotFound(`${b.name} cannot be compared with ${main}`);
      return { ...b, main: main!, ahead: diff.ahead, behind: diff.behind, moreFiles: diff.moreFiles, ...(pulls.has(b.name) ? { pull: pulls.get(b.name) } : {}), ...together(team.view(repo), diff.commits, diff.files) };
    },

    /** One page of a branch's commits, newest first, each with what is recorded behind it. */
    async page(repo: string, { branch, page = 1, per = 25 }: { branch?: string; page?: number; per?: number }): Promise<CommitPage> {
      const name = need(access.nameNow(repo));
      const found = await hold(`${name} commits ${branch ?? ''}\n${page} ${per}`, LISTS_FOR, () => host.commits(name, { branch, page, per }));
      if (!found) throw new NotFound(`no branch called ${branch}`);
      const here = team.view(repo);
      const bare = found.commits.filter(c => !recordOf(here, c.sha) && !linkOf(here, c.sha)).map(c => c.sha);
      const pulls = bare.length ? await pullsOf(name, bare) : new Map<string, PullBehind>();
      return { page, per, pages: found.pages, commits: found.commits.map(c => ({ ...c, ...brief(here, c.sha, landedFrom(c, pulls.get(c.sha))) })) };
    },

    async get(repo: string, sha: string): Promise<Commit> {
      const name = need(access.nameNow(repo));
      const commit = await hold(`${name} commit ${sha}`, COMMIT_FOR, () => host.commit(name, sha));
      if (!commit) throw new NotFound('no such commit');
      const pull = (await pullsOf(name, [commit.sha])).get(commit.sha);
      const here = team.view(repo), { records, link, newer } = recordsOf(here, commit.sha, landedFrom(commit, pull)), became = behind(repo).became(commit.sha);
      return {
        // Wisdom's own line in a message is a machine's way back to the record, which is shown here anyway.
        ...commit, message: commit.message.replace(/^Wisdom-Record: .*\n?/gm, '').trim(), recorded: records.length > 0, newer,
        ...(link ? { cameFrom: link } : {}), ...(became.length ? { became } : {}),
        ...(pull ? { pull: { number: pull.number, title: pull.title, state: pull.state } } : {}),
        files: withWork(commit.files, records),
        sessions: sessionsOf(here, records),
        guides: records.filter(({ record }) => record.guide?.text).map(({ sha: of, record }) => ({ of, subject: String(record.commit.subject ?? ''), text: String(record.guide!.text), writer: String(record.guide!.writer ?? ''), problems: list(record.guide!.problems).map(String) })),
      };
    },

    /** One page of pull requests (`state`: open, merged or closed), each with what is recorded behind it. */
    async pulls(repo: string, { state, page, per }: { state: PullState; page: number; per: number }): Promise<PullPage> {
      const name = need(access.nameNow(repo));
      const found = await hold(`${name} pulls ${state} ${page} ${per}`, LISTS_FOR, () => host.pulls(name, { state, page, per }));
      if (!found) throw new NotFound('no such project');
      const here = team.view(repo), heads = state === 'open' ? found.pulls.map(p => p.commits.at(-1)).filter(Boolean) as string[] : [];
      const checks = heads.length ? await orNone(hold(`${name} checks ${heads.join()}`, LISTS_FOR, () => host.checks(name, heads))) : new Map();
      return { state, page, per, pages: found.pages, counts: found.counts, pulls: found.pulls.map(({ commits, ...p }) => ({ ...p, ...counted(here, commits), ...(checks.has(commits.at(-1)!) ? { checks: checks.get(commits.at(-1)!) } : {}) })) };
    },

    /** One pull request: its commits, and the turns and sessions behind all of them together. */
    async pull(repo: string, number: number): Promise<Pull> {
      const name = need(access.nameNow(repo));
      const pull = await hold(`${name} pull ${number}`, LISTS_FOR, () => host.pull(name, number));
      if (!pull) throw new NotFound('no such pull request');
      const head = pull.commits.at(-1)?.sha;
      const checks = head ? await orNone(hold(`${name} checks of ${head}`, LISTS_FOR, () => host.checksOf(name, head)), undefined) : undefined;
      return { ...pull, ...(checks?.length ? { checks } : {}), ...together(team.view(repo), pull.commits, pull.files) };
    },

    /** How it ended, asked now: nothing of it is held. */
    pullEnded(repo: string, number: number) { return host.pullEnded(need(access.nameNow(repo)), number); },

    /** Each of these commits → the pull request it came in by; `silent`: why the host did not say. */
    async pullsFor(repo: string, shas: string[]): Promise<{ pulls: Map<string, PullBehind>; silent?: string }> {
      const name = access.nameNow(repo);
      if (!name || !shas.length) return { pulls: new Map() };
      try { return { pulls: await askPullsOf(name, shas) }; }
      catch (error) { if (!(error instanceof HostUnreachable)) throw error; return { pulls: new Map(), silent: error.message }; }
    },

    /**
     * Sessions by what became of them: { groups: [{ state, sessions }], pulls: session → its pull
     * requests }. Each session once, under the furthest from done: open, merged, closed, then
     * `commits` (in commits, no pull request) and `none`. `silent`: why the host did not say.
     */
    async sorted(items: Sortable[]): Promise<SortedSessions> {
      const rank = { open: 0, merged: 1, closed: 2 }, pulls: SortedSessions['pulls'] = {}, state = new Map<string, SortedSessions['groups'][number]['state']>();
      let silent: string | null = null;
      await Promise.all((Object.entries(Object.groupBy(items, s => s.repo ?? '')) as [string, Sortable[]][]).map(async ([repo, own]) => {
        const name = repo && access.nameNow(repo), index = repo && behind(repo);
        const commits = new Map(own.map(s => [s.id, index ? index.commits(s.recordedAs) : []]));
        let found = new Map<string, PullBehind>();
        try { if (name) found = await askPullsOf(name, [...commits.values()].flat()); }
        catch (error) { if (!(error instanceof HostUnreachable)) throw error; silent = error.message; }
        for (const s of own) {
          const its = new Map(commits.get(s.id)!.filter(sha => found.has(sha)).map(sha => [found.get(sha)!.number, found.get(sha)!]));
          pulls[s.id] = [...its.values()].sort((a, b) => rank[a.state] - rank[b.state] || b.number - a.number).map(({ number, title, state: at }) => ({ repo, number, title, state: at }));
          state.set(s.id, pulls[s.id][0]?.state ?? (commits.get(s.id)!.length ? 'commits' : 'none'));
        }
      }));
      const first = (s: Sortable) => pulls[s.id][0]?.number ?? 0, at = (s: Sortable) => String(s.startedAt ?? s.pushedAt);
      return { silent, pulls, groups: (['open', 'merged', 'closed', 'commits', 'none'] as const).map(x => ({ state: x, sessions: items.filter(s => state.get(s.id) === x)
        .sort((a, b) => (pulls[a.id][0]?.repo ?? '').localeCompare(pulls[b.id][0]?.repo ?? '') || first(b) - first(a) || at(a).localeCompare(at(b))).map(s => s.id) })).filter(g => g.sessions.length) };
    },

    /** A session pushed with a commit: the recording as it was then, every turn. */
    session(repo: string, recorder: string, id: string): CommittedSession {
      const here = team.view(repo), key = sessionId(recorder, id), found = here.fileName('session', key, 'session.wisdom-share');
      if (!found) throw new NotFound('that session is not here: its recorder has not pushed it, or it was deleted');
      const bytes = () => here.file('session', key, 'session.wisdom-share')!;
      const meta: SessionMeta = json<SessionMeta>(here.file('session', key, 'meta.json')) ?? {};
      return { about: { recorder, id, harness: meta.harness, by: meta.identity?.name, startedAt: meta.startedAt, pushedAt: meta.pushedAt }, turns: turns(found, bytes), ends: behind(repo).ends(id) };
    },
  };
}
