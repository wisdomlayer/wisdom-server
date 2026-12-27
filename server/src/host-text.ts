// What the code host says in words of a repository's pull requests and commits, for search. Held in
// memory only: never on the shelf, in a log or in a backup. It is read once, then only what
// changed, and all of it again now and then, so that what is gone there goes here too.
import type { RepositoryAccess } from './access.ts';
import { HostUnreachable, type CodeHost, type CommitText, type PullText } from './hosts/github.ts';

const MINUTE = 60_000, FRESH_FOR = 2 * MINUTE, ALL_AGAIN = 6 * 60 * MINUTE, RETRY = MINUTE / 3;
const MOST_PULLS = 3000, MOST_COMMITS = 10_000;

/** `silent`: why it may not be all there is. */
export interface Said { pulls: Map<number, PullText>; commits: Map<string, CommitText>; pullOf: Map<string, number>; silent?: string }
interface Kept extends Said { at: number; allAt: number; reading?: Promise<void> }

export function hostText({ access, host, now = () => Date.now(), wait = 8000 }: { access: RepositoryAccess; host: CodeHost; now?: () => number; wait?: number }) {
  const held = new Map<string, Kept>();
  const nothing = (): Kept => ({ pulls: new Map(), commits: new Map(), pullOf: new Map(), at: -Infinity, allAt: -Infinity });

  async function read(repo: string, name: string, kept: Kept): Promise<void> {
    const started = now(), all = started - kept.allAt > ALL_AGAIN;
    const pulls = all ? new Map<number, PullText>() : new Map(kept.pulls), commits = all ? new Map<string, CommitText>() : new Map(kept.commits);

    for (let after: string | undefined, read = 0; read < MOST_PULLS;) {
      const page = await host.pullTexts(name, after);
      const news = page.pulls.filter(p => pulls.get(p.number)?.changedAt !== p.changedAt);
      for (const p of news) { pulls.set(p.number, p); for (const c of p.commits) commits.set(c.sha, c) }
      read += page.pulls.length;
      after = page.next;
      if (!after || news.length < page.pulls.length) break;  // newest change first: the rest is known
    }
    for (let after: string | undefined, read = 0; read < MOST_COMMITS;) {
      const page = await host.commitTexts(name, after);
      const news = page.commits.filter(c => !commits.has(c.sha));
      for (const c of news) { commits.set(c.sha, c) }
      read += page.commits.length;
      after = page.next;
      // In a first reading, commits of pull requests are known already, and older ones may still follow.
      if (!after || (!all && news.length < page.commits.length)) break;
    }
    if (held.get(repo) !== kept) return;  // forgotten meanwhile
    const pullOf = new Map<string, number>();
    for (const p of pulls.values()) for (const sha of [...p.commits.map(c => c.sha), ...(p.landed ? [p.landed] : [])]) if (!pullOf.has(sha) || p.state === 'merged') pullOf.set(sha, p.number);
    Object.assign(kept, { pulls, commits, pullOf, at: started, ...(all ? { allAt: started } : {}), silent: undefined });
  }

  return {
    /** What it says of this repository now, or as much as came in the time there is. */
    async of(repo: string): Promise<Said> {
      const name = access.nameNow(repo);
      if (!name) { held.delete(repo); return nothing(); }
      let kept = held.get(repo);
      if (!kept) held.set(repo, kept = nothing());
      if (now() - kept.at > FRESH_FOR) {
        const one = kept;
        one.reading ??= read(repo, name, one).catch(error => {
          if (!(error instanceof HostUnreachable)) console.error(`search cannot read ${name} from the code host: ${(error as Error).message}`);
          one.silent = (error as Error).message;
          one.at = now() - FRESH_FOR + RETRY;  // not asked again by every search
        }).finally(() => { one.reading = undefined; });
        let timer: NodeJS.Timeout | undefined;
        const late = await Promise.race([one.reading, new Promise<true>(resolve => { timer = setTimeout(() => resolve(true), wait); })]);
        clearTimeout(timer);
        if (late) return { ...one, silent: one.silent ?? 'its pull requests and commit messages are still being read' };
      }
      return kept;
    },

    /** Something changed there: ask again next time. */
    stale(repo: string): void { const kept = held.get(repo); if (kept) kept.at = -Infinity; },
    /** It is no longer connected. */
    drop(repo: string): void { held.delete(repo); },
  };
}
