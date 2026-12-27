// A pull request's intent: what the whole PR was for and what happened, citing the sessions
// behind its commits by turn ranges. The same five sections as a session's intent (intent.ts);
// a citation names its session, since a PR has several: [t2–t8 74387cab], or [t5 74387cab].
//
// Kept on the server only: pr-intents/<repo>/<number>.json. Anyone may draft it; the PR's
// author or one of its reviewers sends it. It remembers the commit the PR was at, so the page
// can say how many came after.
import type { PullIntent, SessionBehind } from './api.d.ts';
import type { Events } from './events.ts';
import { BadIntent, checkSections, citedTurns } from './intent.ts';
import { StampMoved, type Shelf } from './shelf/folder.ts';

/** As the shelf keeps it; how many commits came after is worked out when someone looks. */
export type KeptPullIntent = Omit<PullIntent, 'after'>;

const CITE = /\[t(\d+)(?:\s*[–-]\s*t?(\d+))?\s+([A-Za-z0-9][\w.-]{3,})\]/g;
const REPO = /^[A-Za-z0-9._-]{8,}$/;

/** The session ranges a text cites: [{ from, to, id }], `id` as written (the start of one). */
export function citations(text: string): { from: number; to: number; id: string }[] {
  return [...String(text).matchAll(CITE)].map(m => ({ from: Number(m[1]), to: Number(m[2] ?? m[1]), id: m[3] }));
}

/**
 * Checks a PR intent against the format and against the sessions behind the PR, as the PR's page
 * gives them ({ recorder, id, lastPoint, here }). Every citation names one of them, by a start of its
 * id no other shares, and stays within t1 and its last point there. A turn written without
 * its session is refused: in a PR it could be any session's. Returns the text, tidied.
 */
export function checkPrIntent(raw: string, sessions: Pick<SessionBehind, 'id' | 'here' | 'lastPoint'>[]): string {
  if (!sessions.length) throw new BadIntent('Wisdom has no record of a session behind this pull request, so its intent has nothing to cite.');
  const example = sessions[0].id.slice(0, 8);
  const text = checkSections(raw, {
    cites: line => citations(line).length > 0, what: 'session range',
    example: `1. Added the key [t2–t3 ${example}].`,
    hint: `Add the session and the turns it rests on, e.g. [t3 ${example}] or [t2–t5 ${example}].`,
  });
  const loose = citedTurns(text.replace(CITE, ''));
  if (loose.length) throw new BadIntent(`The intent mentions t${loose[0]} without its session. Write it as [t${loose[0]} ${example}], naming the session.`);
  for (const c of citations(text)) {
    const ids = [...new Set(sessions.filter(s => s.id.startsWith(c.id)).map(s => s.id))];
    const named = `[t${c.from}${c.to !== c.from ? `–t${c.to}` : ''} ${c.id}]`;
    if (!ids.length) throw new BadIntent(`${named} names no session behind this pull request. They are: ${sessions.map(s => s.id).join(', ')}.`);
    if (ids.length > 1) throw new BadIntent(`${named}: more than one session starts with ${c.id} (${ids.join(', ')}). Write more of its id.`);
    const s = sessions.find(x => x.id === ids[0] && x.here) ?? sessions.find(x => x.id === ids[0])!;
    if (!s.here) throw new BadIntent(`${named}: session ${s.id} is not on the server (its recorder has not pushed it), so nobody could follow the citation.`);
    if (c.from < 1 || c.to < c.from) throw new BadIntent(`${named} is not a range of turns: write the first turn, then the last.`);
    if (s.lastPoint && c.to > s.lastPoint) throw new BadIntent(`${named} goes past t${s.lastPoint}, session ${s.id.slice(0, 8)}'s last point in this pull request: what came after is not part of it.`);
  }
  return text;
}

export function prIntents(shelf: Shelf, { events, now = () => new Date() }: { events?: Events; now?: () => Date } = {}) {
  const key = (repo: string, number: number) => {
    if (!REPO.test(repo) || !Number.isInteger(number) || number < 1) throw new Error('no such pull request');
    return `pr-intents/${repo}/${number}.json`;
  };
  const load = (repo: string, number: number): { intent: KeptPullIntent | null; stamp: string } => {
    const { bytes, stamp } = shelf.read(key(repo, number));
    return { intent: bytes ? JSON.parse(bytes.toString('utf8')) : null, stamp };
  };

  return {
    /** The PR's intent: { text, head, by, at }, or null. */
    get(repo: string, number: number): KeptPullIntent | null {
      return load(repo, number).intent;
    },

    /** Every one a repository has, by the pull request's number. */
    all(repo: string): Map<number, KeptPullIntent> {
      const out = new Map<number, KeptPullIntent>();
      if (!REPO.test(repo)) return out;
      for (const name of shelf.children(`pr-intents/${repo}`)) {
        const number = Number(/^([1-9]\d*)\.json$/.exec(name)?.[1]), intent = number ? load(repo, number).intent : null;
        if (intent) out.set(number, intent);
      }
      return out;
    },

    /**
     * Sets it (already checked) as accepted by `by` while the PR was at `head`; an empty text
     * removes it. Returns what it is now.
     */
    set(repo: string, number: number, { text, head, by }: { text: string; head?: string; by: string }): KeptPullIntent | null {
      for (let tries = 0; ; tries++) {
        const { stamp } = load(repo, number);
        const intent = text ? { text, head: head ?? null, by, at: now().toISOString() } : null;
        try {
          if (intent) shelf.write(key(repo, number), Buffer.from(JSON.stringify(intent, null, 1)), stamp);
          else if (stamp) shelf.delete(key(repo, number));
          events?.add({ what: intent ? 'pr-intent' : 'pr-intent-clear', by, repo, pull: number, ...(intent ? { head: intent.head } : {}) });
          return intent;
        } catch (error) { if (!(error instanceof StampMoved) || tries > 5) throw error; }
      }
    },
  };
}
