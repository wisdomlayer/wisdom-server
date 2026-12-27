// People, roles and tokens, kept on the shelf as one document.
// Without a code host, an Admin gives each person a token and the repositories they may read. With
// one (access.ts), a person signs in there, the host says what they can read, and the
// Admin's list can only narrow that.
import { createHash, randomBytes } from 'node:crypto';
import type { RepositoryAccess } from './access.ts';
import type { Account, NewToken, Person } from './api.d.ts';
import type { Events } from './events.ts';
import { StampMoved, type Shelf } from './shelf/folder.ts';

const KEY = 'people.json';
export const PERSON = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const REPO = /^[A-Za-z0-9._-]{8,}$/;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

/** A person as the shelf keeps them: tokens and sign-ins by their hash only. */
interface Kept {
  admin: boolean;
  repos: string[];
  since: string;
  github?: Account;
  leaving?: boolean;
  tokens: string[];
  web?: { hash: string; until: number }[];
  laptops?: { hash: string; name: string; since: string }[];
}
interface Doc { people: Record<string, Kept> }
export type People = ReturnType<typeof people>;

export class Forbidden extends Error {
  constructor(message: string) { super(message); this.name = 'Forbidden'; }
}

export function people(shelf: Shelf, { events, access, now = () => Date.now() }: { events?: Events; access?: RepositoryAccess; now?: () => number } = {}) {
  const load = (): { doc: Doc; stamp: string } => {
    const { bytes, stamp } = shelf.read(KEY);
    return { doc: bytes ? JSON.parse(bytes.toString('utf8')) : { people: {} }, stamp };
  };
  /** Read, change, write; again if someone else wrote in between. */
  const change = <T>(edit: (doc: Doc) => T): T => {
    for (let tries = 0; ; tries++) {
      const { doc, stamp } = load();
      const result = edit(doc);
      try { shelf.write(KEY, Buffer.from(JSON.stringify(doc, null, 1)), stamp); return result; }
      catch (error) { if (!(error instanceof StampMoved) || tries > 5) throw error; }
    }
  };
  const checkRepos = (repos: string[]) => {
    if (!Array.isArray(repos) || !repos.every(r => r === '*' || REPO.test(r))) throw new Error('repos must be a list of repository ids, or ["*"] for all');
    return [...new Set(repos)].sort();
  };
  const view = (name: string, p: Kept): Person => ({ name, admin: !!p.admin, repos: p.repos, since: p.since, ...(p.github ? { github: p.github } : {}), ...(p.leaving ? { leaving: true } : {}) });

  const keepAnAdmin = (doc: Doc, name: string) => {
    if (doc.people[name]?.admin && !Object.entries(doc.people).some(([n, p]) => n !== name && p.admin)) throw new Error(`${name} is the only Admin: make someone else an Admin first`);
  };

  /** One GitHub account is one person, by its number: a username can be renamed and taken by another. */
  const keepApart = (doc: Doc, name: string, github: Account) => {
    const other = Object.entries(doc.people).find(([n, p]) => n !== name && p.github?.id === github.id);
    if (other) throw new Error(`the account ${github.login} is already ${other[0]}`);
  };

  return {
    /** Add someone who signs in with their account on the code host: { id, login }. No token. */
    addFromHost(name: string, { admin = false, repos = ['*'], github }: { admin?: boolean; repos?: string[]; github: Account }, by: string): Person {
      if (!PERSON.test(name)) throw new Error('a name is 1–64 lower-case letters, digits, . _ -');
      const next = change(doc => {
        if (doc.people[name]) throw new Error(`${name} is already on the team`);
        keepApart(doc, name, github);
        doc.people[name] = { admin: !!admin, repos: checkRepos(repos), github, tokens: [], web: [], since: new Date().toISOString() };
        return view(name, doc.people[name]);
      });
      events?.add({ what: 'person', by, name, admin: !!admin, repos, github: github.login });
      return next;
    },

    /** A signed-in person connects their own account. Once: nobody, an Admin included, changes it. */
    connect(name: string, github: Account): void {
      change(doc => {
        if (!doc.people[name]) throw new Forbidden('no such person');
        if (doc.people[name].github) throw new Error(`${name} already signs in as ${doc.people[name].github!.login}`);
        keepApart(doc, name, github);
        doc.people[name].github = github;
      });
      events?.add({ what: 'person-account', by: name, name, github: github.login });
    },

    /** The person with this account on the code host, or undefined. Keeps their username current. */
    withAccount({ id, login }: Account): string | undefined {
      const found = Object.entries(load().doc.people).find(([, p]) => p.github?.id === id);
      if (found && found[1].github!.login !== login) change(doc => { if (doc.people[found[0]]?.github?.id === id) doc.people[found[0]].github!.login = login; });
      return found?.[0];
    },

    /** A token for one command line, made by the person's own sign-in. */
    addLaptop(name: string, laptop: string): NewToken {
      const token = `wse_${randomBytes(24).toString('base64url')}`;
      change(doc => {
        const p = doc.people[name];
        if (!p) throw new Forbidden('no such person');
        p.laptops = [...(p.laptops ?? []), { hash: digest(token), name: laptop, since: new Date(now()).toISOString() }].slice(-50);
      });
      events?.add({ what: 'sign-in', by: name, with: laptop });
      return { name, token };
    },

    /** Ends a command line's own sign-in. False for a token an Admin gave: that one is not its to end. */
    endLaptop(name: string, token: string): boolean {
      const hash = digest(token);
      const ended = change(doc => {
        const p = doc.people[name], left = (p?.laptops ?? []).filter(l => l.hash !== hash);
        if (!p || left.length === (p.laptops ?? []).length) return false;
        p.laptops = left;
        return true;
      });
      if (ended) events?.add({ what: 'sign-out', by: name, with: 'command line' });
      return ended;
    },

    /** Add a person (or change one) and give them a new token. The token is shown once. */
    add(name: string, { admin = false, repos = [] }: { admin?: boolean; repos?: string[] } = {}, by = 'setup'): NewToken {
      if (!PERSON.test(name)) throw new Error('a name is 1–64 lower-case letters, digits, . _ -');
      const token = `wse_${randomBytes(24).toString('base64url')}`;
      change(doc => {
        const was = doc.people[name];
        doc.people[name] = { ...was, admin: !!admin, repos: checkRepos(repos), tokens: [...(was?.tokens ?? []), digest(token)], web: was?.web ?? [], since: was?.since ?? new Date().toISOString() };
      });
      events?.add({ what: 'person', by, name, admin: !!admin, repos });
      return { name, token };
    },

    /** Changes a person's role, repositories, or whether they are leaving (only those given). */
    update(name: string, { admin, repos, leaving }: { admin?: boolean; repos?: string[]; leaving?: boolean } = {}, by: string): Person {
      const changed: { admin?: boolean; repos?: string[]; leaving?: boolean } = { ...(admin !== undefined ? { admin: !!admin } : {}), ...(repos !== undefined ? { repos: checkRepos(repos) } : {}), ...(leaving !== undefined ? { leaving: !!leaving } : {}) };
      const next = change(doc => {
        if (!doc.people[name]) throw new Error(`nobody called ${name} on this server`);
        if (changed.admin === false) keepAnAdmin(doc, name);
        Object.assign(doc.people[name], changed);
        return view(name, doc.people[name]);
      });
      events?.add({ what: 'person-change', by, name, ...changed });
      return next;
    },

    /** A new token in place of every one they had; signed out everywhere until they use it. */
    renew(name: string, by: string): NewToken {
      const token = `wse_${randomBytes(24).toString('base64url')}`;
      change(doc => {
        if (!doc.people[name]) throw new Error(`nobody called ${name} on this server`);
        Object.assign(doc.people[name], { tokens: [digest(token)], web: [], laptops: [] });
      });
      events?.add({ what: 'person-token', by, name });
      return { name, token };
    },

    /** Throws if nobody else could manage the team without this person. */
    needsAnotherAdmin(name: string): void { keepAnAdmin(load().doc, name); },

    /** Their tokens stop working at once; the first step of a removal (departure.ts). */
    close(name: string): void {
      change(doc => { if (doc.people[name]) Object.assign(doc.people[name], { tokens: [], web: [], laptops: [] }); });
    },

    /** Signs someone out everywhere; they can sign in again. */
    signOutEverywhere(name: string, by: string): void {
      if (!this.get(name)) throw new Error(`nobody called ${name} on this server`);
      this.close(name);
      events?.add({ what: 'person-signed-out', by, name });
    },

    /** After a restore: a sign-in ended since the backup must not work again. Tokens an Admin gave stay. */
    endSignIns(by: string): void {
      change(doc => { for (const p of Object.values(doc.people)) Object.assign(p, { web: [], laptops: [] }); });
      events?.add({ what: 'signed-out-all', by });
    },

    /** The last step of a removal. Only departure.ts calls it: their sessions need an owner first. */
    drop(name: string): void {
      change(doc => { delete doc.people[name]; });
    },

    /** Who this token belongs to, or undefined. */
    who(token: unknown): Person | undefined {
      if (typeof token !== 'string' || !token.startsWith('wse_')) return undefined;
      const hash = digest(token);
      for (const [name, p] of Object.entries(load().doc.people)) if (p.tokens?.includes(hash) || p.laptops?.some(l => l.hash === hash)) return view(name, p);
      return undefined;
    },

    /** Signs a browser in for `lasts` ms: a secret of its own, so signing out ends only that one. */
    signIn(name: string, lasts: number, how = 'token'): string {
      const secret = `wsw_${randomBytes(24).toString('base64url')}`;
      change(doc => {
        const p = doc.people[name];
        if (!p) throw new Forbidden('no such person');
        p.web = [...(p.web ?? []).filter(s => s.until > now()), { hash: digest(secret), until: now() + lasts }].slice(-20);
      });
      events?.add({ what: 'sign-in', by: name, with: 'dashboard', how });
      return secret;
    },

    /** Who this browser is signed in as, or undefined. */
    whoWeb(secret: unknown): Person | undefined {
      if (typeof secret !== 'string' || !secret.startsWith('wsw_')) return undefined;
      const hash = digest(secret);
      for (const [name, p] of Object.entries(load().doc.people)) if (p.web?.some(s => s.hash === hash && s.until > now())) return view(name, p);
      return undefined;
    },

    signOut(name: string, secret: string): void {
      const hash = digest(secret);
      change(doc => { const p = doc.people[name]; if (p) p.web = (p.web ?? []).filter(s => s.hash !== hash); });
      events?.add({ what: 'sign-out', by: name, with: 'dashboard' });
    },

    get(name: string): Person | undefined {
      const p = load().doc.people[name];
      return p ? view(name, p) : undefined;
    },

    list(): Person[] {
      return Object.entries(load().doc.people).map(([name, p]) => view(name, p)).sort((a, b) => a.name.localeCompare(b.name));
    },

    repoName: (repo: string): string => access?.label(repo) ?? repo,

    /** May this person read (and send) this repository's team data? */
    mayRead(person: Pick<Person, 'repos' | 'github'> | undefined, repo: string): boolean {
      return !!person && (person.repos.includes('*') || person.repos.includes(repo)) && (!access || access.allows(person, repo));
    },
  };
}
