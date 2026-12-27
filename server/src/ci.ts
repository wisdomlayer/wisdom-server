// Tokens for CI jobs. After a merge, a job runs `wisdom team relink`, which reads a repository's
// team data and adds links to it. So that is all a token does: one repository, reading its team
// data and adding links. No person's sessions, no handoffs, no team.
//
// It reads only while the Admin who made it can read the repository: they have seen the token, so
// it may not outlast their own access, nor give an Admin a repository GitHub does not.
import { createHash, randomBytes } from 'node:crypto';
import type { CiToken, NewCiToken, Person } from './api.d.ts';
import type { Events } from './events.ts';
import { BadRequest, type TeamItem } from './team-data.ts';
import { Forbidden, type People } from './people.ts';
import { StampMoved, type Shelf } from './shelf/folder.ts';

const KEY = 'ci.json';
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

interface Kept { name: string; repo: string; by: string; at: string; hash: string }
interface Doc { tokens: Record<string, Kept> }
export type CiTokens = ReturnType<typeof ciTokens>;
/** The calls Wisdom's store interface makes; `send` is looked at further (mayOnlyLink). */
const CALLS = /^\/v1\/repos\/[^/]+\/(index|objects|objects\/missing|fetch|send)$/;

export const isCiToken = (token: unknown): token is string => typeof token === 'string' && token.startsWith('wsc_');
export const ciMayCall = (pathname: string): boolean => CALLS.test(pathname);

/** Throws unless a send only adds links: a job has no business changing or removing anything else. */
export function mayOnlyLink({ put = [], remove = [] }: { put?: TeamItem[]; remove?: TeamItem[] }): void {
  if (remove.length || !put.every(item => item?.kind === 'link')) throw new Forbidden('a CI token adds links to commits, and changes nothing else');
}

export function ciTokens(shelf: Shelf, { people, events, now = () => Date.now() }: { people: People; events?: Events; now?: () => number }) {
  const load = (): { doc: Doc; stamp: string } => {
    const { bytes, stamp } = shelf.read(KEY);
    return { doc: bytes ? JSON.parse(bytes.toString('utf8')) : { tokens: {} }, stamp };
  };
  const change = <T>(edit: (doc: Doc) => T): T => {
    for (let tries = 0; ; tries++) {
      const { doc, stamp } = load();
      const result = edit(doc);
      try { shelf.write(KEY, Buffer.from(JSON.stringify(doc, null, 1)), stamp); return result; }
      catch (error) { if (!(error instanceof StampMoved) || tries > 5) throw error; }
    }
  };
  const works = (t: Kept) => { const maker = people.get(t.by); return !!maker && people.mayRead(maker, t.repo); };
  const view = ([id, t]: [id: string, t: Kept]): CiToken => ({ id, name: t.name, repo: t.repo, repoName: people.repoName(t.repo), by: t.by, at: t.at, works: works(t) });

  return {
    list: (): CiToken[] => Object.entries(load().doc.tokens).map(view).sort((a, b) => b.at.localeCompare(a.at)),

    /** A new token, shown once. Whoever calls this checks that `by` can read the repository. */
    add({ repo, name = 'CI' }: { repo: string; name?: string }, by: string): NewCiToken {
      const label = String(name).trim().replace(/\s+/g, ' ');
      if (!/^[\p{L}\p{N}][\p{L}\p{N} ._\/-]{0,39}$/u.test(label)) throw new BadRequest('a name is up to 40 letters, digits, spaces, . _ / -');
      const token = `wsc_${randomBytes(24).toString('base64url')}`, id = randomBytes(4).toString('hex');
      const made = change(doc => {
        doc.tokens[id] = { name: label, repo, by, at: new Date(now()).toISOString(), hash: digest(token) };
        return view([id, doc.tokens[id]]);
      });
      events?.add({ what: 'ci-token', by, repo, id, name: label });
      return { ...made, token };
    },

    end(id: string, by: string): { ended: string } {
      const gone = change(doc => { const t = Object.hasOwn(doc.tokens, id) && doc.tokens[id]; delete doc.tokens[id]; return t; });
      if (!gone) throw new BadRequest('no such CI token');
      events?.add({ what: 'ci-token-ended', by, repo: gone.repo, id, name: gone.name });
      return { ended: id };
    },

    /** The removed person's tokens go too, so that nobody later given their name brings them back. */
    endOf(maker: string, by: string): void {
      for (const [id, t] of Object.entries(load().doc.tokens)) if (t.by === maker) this.end(id, by);
    },

    /** Who a token acts as: its one repository, as far as its maker can read it. No name a person can have. */
    who(token: unknown): Person | undefined {
      if (!isCiToken(token)) return undefined;
      const hash = digest(token), t = Object.values(load().doc.tokens).find(x => x.hash === hash), maker = t && people.get(t.by);
      if (!maker) return undefined;
      return { name: `ci:${t.name}`, ci: true, admin: false, repos: maker.repos.some(r => r === '*' || r === t.repo) ? [t.repo] : [], github: maker.github };
    },
  };
}
