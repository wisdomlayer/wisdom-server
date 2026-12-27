// Approving the code approves its decision: asks the code host how the pull requests ended that
// open proposals go with, and tells decisions.ts, which says who approved what. Asked when the host calls
// us, when it says that something in a project moved, when somebody opens the decisions of a project, and
// every few minutes, since a call can be lost and nobody may be looking.
import type { ProjectCommits } from './commits.ts';
import type { Decisions } from './decisions.ts';
import type { Account } from './api.d.ts';
import type { People } from './people.ts';

const EVERY = 10 * 60_000, NOT_AGAIN_FOR = 30_000;

export function mergedDecisions({ decisions, commits, people, repos, every = EVERY, now = () => Date.now() }: { decisions: Decisions; commits: ProjectCommits; people: People; repos: () => string[]; every?: number; now?: () => number }) {
  const asking = new Map<string, Promise<void>>(), again = new Set<string>(), asked = new Map<string, number>();
  const nameOf = (account: Account | undefined) => account && people.withAccount(account);

  async function ask(repo: string): Promise<void> {
    asked.set(repo, now());
    try {
      for (const number of decisions.pullsAwaited(repo)) {
        const pull = await commits.pullEnded(repo, number);
        if (!pull) continue;
        const approvals = pull.approvals.flatMap(({ at, ...account }) => { const by = nameOf(account); return by ? [{ by, at }] : []; });
        decisions.pullEnded(repo, { number, state: pull.state, at: pull.at, author: nameOf(pull.author), mergedBy: nameOf(pull.mergedBy), approvals });
      }
    } catch (error) { console.error(`asking how the pull requests of ${repo} ended failed: ${(error as Error).message}`); }  // asked again soon
  }
  /** Asks now; while that is on its way, once more after it, since the answer may be from before. */
  function check(repo: string): Promise<void> {
    const there = asking.get(repo);
    if (there) { again.add(repo); return there; }
    const one = ask(repo).then(() => { asking.delete(repo); return again.delete(repo) ? check(repo) : undefined; });
    asking.set(repo, one);
    return one;
  }
  const all = async () => { for (const repo of repos()) await check(repo); };
  const timer = setInterval(all, every).unref();

  return {
    check,
    /** Somebody looks at them: asked, unless that was just done. They are not kept waiting for it. */
    looked(repo: string): void { if (repos().includes(repo) && !(now() - asked.get(repo)! < NOT_AGAIN_FOR)) check(repo); },
    close(): void { clearInterval(timer); },
  };
}
