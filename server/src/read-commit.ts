// A commit as `wisdom glance --commit` prints it, from the records and links the team keeps here, with
// Wisdom's own reader. Beside the text goes what only the code host knows. Whoever
// may read the repository may read all of this; app.ts checks that before any call.
import type { Commit, ReadCommit } from './api.d.ts';
import { givenFor } from './commit-records.ts';
import type { ProjectCommits } from './commits.ts';
import { HostUnreachable } from './hosts/github.ts';
import type { SessionReader } from './reader.ts';
import type { SessionCommits } from './session-commits.ts';
import { NotFound } from './sessions.ts';
import { Refused, type TeamData } from './team-data.ts';

export function commitReader({ team, commits, behind, reader }: { team: TeamData; commits?: ProjectCommits; behind: SessionCommits; reader: SessionReader }) {
  /** The commit whose record or link is here, by how its hash begins. */
  function kept(repo: string, typed: string): string | undefined {
    const found = [...new Set(Object.keys(team.index(repo)).flatMap(key => /^(?:record|link):([0-9a-f]+)$/.exec(key)?.[1] ?? []))].filter(sha => sha.startsWith(typed));
    if (found.length > 1) throw new Refused(`more than one commit starts with ${typed}. Type more of it:\n${found.slice(0, 10).map(sha => `  ${sha}`).join('\n')}`);
    return found[0];
  }

  return async (repo: string, typed: string, from?: number): Promise<ReadCommit> => {
    let commit: Commit | undefined, silent: string | undefined;
    // Gone from the code host, or the host does not answer: what is kept here can still be read.
    try { commit = await commits?.get(repo, typed); }
    catch (error) { if (error instanceof HostUnreachable) silent = error.message; else if (!(error instanceof NotFound)) throw error; }
    const sha = commit?.sha ?? kept(repo, typed);
    if (!sha) throw silent ? new HostUnreachable(silent) : new NotFound('no such commit');

    // A true merge changes nothing by itself: Wisdom has no link for it.
    const landed = commit?.cameFrom, merge = landed?.how === 'merge';
    const here = team.view(repo), { records, links, sessions, newer } = givenFor(here, sha, merge ? undefined : landed);
    const files = Object.fromEntries(sessions.flatMap(name => { const file = here.fileName('session', name, 'session.wisdom-share'); return file ? [[name, file]] : []; }));
    const { text, unread } = await reader.readCommit({ request: { glance: true, commit: sha, ...(from ? { from } : {}) }, records, links, files, bytes: name => here.file('session', name, 'session.wisdom-share')! });
    const became = behind(repo).became(sha);
    return {
      text, sha, newer, unread, ...(silent ? { silent } : {}), ...(became.length ? { became } : {}),
      ...(commit ? { author: commit.author, at: commit.at, message: commit.message, pull: commit.pull } : {}),
      ...(merge ? { merged: landed.from } : {}),
      // With nothing recorded for the commit itself the text names no files.
      ...(commit && !records[sha] && !links[sha] ? { files: commit.files.map(({ patch, ...f }) => f), moreFiles: commit.moreFiles } : {}),
    };
  };
}
