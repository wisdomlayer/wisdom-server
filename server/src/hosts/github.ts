// GitHub, as a company's GitHub App sees it. Two separate questions:
//   who is this person?        they sign in on GitHub; the token that gives is used once, for their
//                              account number, and never kept
//   who can read a repository? the App asks, for the repositories it is installed on
// Another code host is another file with the same functions.
import { createHmac, timingSafeEqual, createSign } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { Account, BranchPull, BranchRef, ChangedFile, Check, CheckState, CommitRef, PullInList, PullState } from '../api.d.ts';

/** GitHub's own JSON, as its documentation describes it: read only in this file, which turns it into the types below. */
type FromGitHub = any;

export interface HostRepository { id: number; name: string; everyone: boolean }
/** Who can read each repository, by the host's number for it; `readers` are account numbers. */
export type HostReaders = Map<number, HostRepository & { readers: Set<number> }>;
export type HostCommit = CommitRef & { parents: number; message: string };
/** A pull request as the host tells it: what is recorded behind it is added in commits.ts. */
type HostPull = Omit<PullInList, 'checks' | 'recorded' | 'partly' | 'sessions'>;
/** The pull request a commit came in by. */
export interface PullBehind { number: number; title: string; state: PullState; landed?: string; commits: string[]; lastMessage?: string }
/** For search, held in memory only. `changedAt` differs once anything about it does. */
export interface CommitText { sha: string; message: string; author: string; at?: string }
export interface PullText extends HostPull { body: string; changedAt: string; commits: CommitText[] }
export interface Compared { ahead: number; behind: number; commits: string[] }
/** What the server asks of a code host: another one is another file that gives this. */
export type CodeHost = ReturnType<typeof githubHost>;
export interface GitHubSettings { clientId: string; clientSecret: string; privateKey: string; owner: string; webhookSecret?: string; web?: string; api?: string; graphql?: string }
interface Asking { method?: string; auth?: string; body?: unknown; accept?: string; pages?: boolean }

export class HostUnreachable extends Error {
  constructor(message: string) { super(message); this.name = 'HostUnreachable'; }
}

const TIMEOUT = 15_000, PAGE = 100, AT_ONCE = 8;
const REPO_ID = /^repoId:[ \t]*["']?([A-Za-z0-9._-]{8,})["']?[ \t]*(?:#.*)?$/m;
// Pull requests come from GraphQL: only there are merged ones a list of their own, with a count.
// They name their commits, so a token for them needs contents as well as pull_requests: with pull_requests
// alone, GitHub answers each commit and the merge commit as null, with "Resource not accessible by integration".
const WHO = 'login ... on User { databaseId }';
const PULL = `number title state isDraft url createdAt mergedAt closedAt baseRefName headRefName author { login } mergeCommit { oid }`;
const PULLS = `query Pulls($owner: String!, $name: String!, $states: [PullRequestState!], $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    open: pullRequests(states: OPEN) { totalCount } merged: pullRequests(states: MERGED) { totalCount } closed: pullRequests(states: CLOSED) { totalCount }
    pullRequests(states: $states, first: $first, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) {
      pageInfo { endCursor hasNextPage } nodes { ${PULL} commits(last: 100) { totalCount nodes { commit { oid } } } } } } }`;
const PULL_CURSOR = `query PullCursor($owner: String!, $name: String!, $states: [PullRequestState!], $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequests(states: $states, first: $first, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) { pageInfo { endCursor hasNextPage } } } }`;
const ONE_PULL = `query Pull($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${PULL} body additions deletions changedFiles
    reviewRequests(first: 50) { nodes { requestedReviewer { ... on User { login } } } } latestReviews(first: 50) { nodes { author { login } } }
    commits(first: 100, after: $after) { totalCount pageInfo { endCursor hasNextPage } nodes { commit { oid messageHeadline committedDate author { name } } } } } } }`;
const PULL_ENDED = `query PullEnded($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { state mergedAt closedAt author { ${WHO} } mergedBy { ${WHO} }
    latestOpinionatedReviews(first: 100) { nodes { state submittedAt author { ${WHO} } } } } } }`;
const WORDS = `oid message committedDate author { name }`;
const PULL_TEXTS = `query PullTexts($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequests(first: 50, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
    pageInfo { endCursor hasNextPage } nodes { ${PULL} body updatedAt commits(last: 100) { totalCount nodes { commit { ${WORDS} } } } } } } }`;
const COMMIT_TEXTS = `query CommitTexts($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) { defaultBranchRef { target { ... on Commit { history(first: 100, after: $after) {
    pageInfo { endCursor hasNextPage } nodes { ${WORDS} } } } } } } }`;
const textOf = (c: FromGitHub): CommitText => ({ sha: c.oid, message: c.message, author: c.author?.name ?? '', at: c.committedDate });
const pullsOfQuery = (shas: string[]) => `query PullsOf($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  ${shas.map((sha, i) => `c${i}: object(oid: "${sha}") { ...Landed }`).join('\n  ')} } }
fragment Landed on Commit { associatedPullRequests(first: 3) { nodes { number title state mergeCommit { oid }
  commits(last: 100) { nodes { commit { oid } } } newest: commits(last: 1) { nodes { commit { message } } } } } }`;
// Branches with their last commit: GitHub cannot list them by date, so all are read and sorted here.
const BRANCHES = `query Branches($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) {
  defaultBranchRef { name } refs(refPrefix: "refs/heads/", first: 100, after: $after) { pageInfo { endCursor hasNextPage }
    nodes { name target { ... on Commit { oid messageHeadline committedDate author { name } } } } } } }`;
// Branch names go as variables: a name may hold any character but a few.
const namesQuery = (title: string, count: number, body: string) => `query ${title}($owner: String!, $name: String!${Array.from({ length: count }, (_, i) => `, $b${i}: String!`).join('')}) { repository(owner: $owner, name: $name) { ${body} } }`;
const manyOf = (count: number, one: (i: number) => string) => Array.from({ length: count }, (_, i) => one(i)).join('\n  ');
const comparedQuery = (count: number) => namesQuery('Compared', count, `main: defaultBranchRef {
  ${manyOf(count, i => `c${i}: compare(headRef: $b${i}) { aheadBy behindBy commits(last: 100) { nodes { oid } } }`)} }`);
const branchPullsQuery = (count: number) => namesQuery('BranchPulls', count, manyOf(count, i => `c${i}: ref(qualifiedName: $b${i}) { associatedPullRequests(first: 1, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { number title state isDraft } } }`));
// What the checks on a commit say together, and one by one: GitHub's own and those other tools report.
const checksQuery = (shas: string[]) => `query Checks($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  ${shas.map((sha, i) => `c${i}: object(oid: "${sha}") { ... on Commit { statusCheckRollup { state } } }`).join('\n  ')} } }`;
const CHECKS_OF = `query ChecksOf($owner: String!, $name: String!, $sha: GitObjectID!) { repository(owner: $owner, name: $name) { object(oid: $sha) { ... on Commit {
  statusCheckRollup { contexts(first: 100) { nodes { __typename
    ... on CheckRun { name status conclusion detailsUrl } ... on StatusContext { context state targetUrl } } } } } } } }`;
// One cheap question that answers differently once anything moved: a push, a branch, a pull request, a check.
const PULSE = `query Pulse($owner: String!, $name: String!, $pulls: Boolean!, $checks: Boolean!) { repository(owner: $owner, name: $name) {
  pushedAt defaultBranchRef { name target { oid } } refs(refPrefix: "refs/heads/") { totalCount }
  pullRequests(first: 20, orderBy: { field: UPDATED_AT, direction: DESC }) @include(if: $pulls) { totalCount nodes { number updatedAt state } }
  running: pullRequests(first: 20, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) @include(if: $checks) { nodes { number commits(last: 1) { nodes { commit { statusCheckRollup { state contexts { totalCount } } } } } } } } }`;
const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const sumOf = (state: string): CheckState => state === 'SUCCESS' ? 'passed' : ['PENDING', 'EXPECTED'].includes(state) ? 'running' : 'failed';
// Events after which who may read what can be different.
const ACCESS = new Set(['repository', 'public', 'member', 'membership', 'team', 'team_add', 'organization', 'installation', 'installation_repositories']);
const COMPARE_AT_ONCE = 25, MOST_BRANCHES = 10_000;
const MOST_COMMITS = 1000, MOST_FILES = 300;
const base64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

// Without Members, GitHub leaves out, saying nothing, whoever reads a repository through the organization.
const READERS = ['members+metadata', 'metadata'];

/** Runs `work` over `items`, a few at a time. */
async function each<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, left.length) }, async () => { while (left.length) await work(left.shift()!); }));
}

export function githubHost({ clientId, clientSecret, privateKey, owner, webhookSecret, web = 'https://github.com', api = 'https://api.github.com', graphql = `${api}/graphql` }: GitHubSettings) {
  let installation: number | undefined;
  const pullPages = new Map<string, string>();  // where a page of pull requests begins: a cursor, from the page before
  const tokens = new Map<string, { token: string; until: number }>();  // permission → { token, until }

  async function call(url: string, { method = 'GET', auth, body, accept = 'application/vnd.github+json', pages = false }: Asking = {}): Promise<FromGitHub> {
    let res;
    try {
      res = await fetch(url, { method, signal: AbortSignal.timeout(TIMEOUT), body: (body && JSON.stringify(body)) as string | undefined,
        headers: { accept, 'user-agent': 'wisdom-server', ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) } });
      const text = await res.text();
      if (res.ok) {
        const answer = accept.includes('raw') ? text : text ? JSON.parse(text) : {};
        return pages ? { answer, last: Number(/[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(res.headers.get('link') ?? '')?.[1]) || undefined } : answer;
      }
      // Not there; or, of a read, an empty repository (409) or no such commit (422).
      if (res.status === 404 || (method === 'GET' && (res.status === 409 || res.status === 422))) return undefined;
      let message = '';
      try { message = JSON.parse(text).message ?? ''; } catch {}
      throw new HostUnreachable(`GitHub answered ${res.status}${message ? `: ${message}` : ''} (${method} ${new URL(url).pathname})`);
    } catch (error) {
      if (error instanceof HostUnreachable) throw error;
      throw new HostUnreachable(`GitHub cannot be reached (${(error as Error & { cause?: NodeJS.ErrnoException }).cause?.code ?? (error as Error).name})`);
    }
  }

  /** The App's own signature, good for a few minutes. */
  function appToken() {
    const now = Math.floor(Date.now() / 1000);
    const text = `${base64({ alg: 'RS256', typ: 'JWT' })}.${base64({ iat: now - 60, exp: now + 540, iss: clientId })}`;
    return `${text}.${createSign('RSA-SHA256').update(text).sign(privateKey, 'base64url')}`;
  }

  /** A token for the company's installation, holding only these read permissions (`a`, or `a+b`). */
  async function installed(permission: string): Promise<string> {
    const kept = tokens.get(permission);
    if (kept && kept.until > Date.now() + 60_000) return kept.token;
    for (let page = 1; !installation; page++) {
      const found = await call(`${api}/app/installations?per_page=${PAGE}&page=${page}`, { auth: appToken() }) ?? [];
      installation = found.find((i: FromGitHub) => i.account?.login?.toLowerCase() === owner.toLowerCase())?.id;
      if (!installation && found.length < PAGE) throw new HostUnreachable(`the GitHub App is not installed on ${owner}`);
    }
    const made = await call(`${api}/app/installations/${installation}/access_tokens`, { method: 'POST', auth: appToken(), body: { permissions: Object.fromEntries(permission.split('+').map(p => [p, 'read'])) } })
      .catch(error => { throw /permissions requested/i.test(error.message) ? new HostUnreachable(`the GitHub App lacks a permission: ${permission.split('+').join(', ').replaceAll('_', ' ')}. Give it read access (server/GITHUB.md)`) : error; });
    if (!made) { installation = undefined; throw new HostUnreachable(`the GitHub App is no longer installed on ${owner}`); }
    tokens.set(permission, { token: made.token, until: Date.parse(made.expires_at) });
    return made.token;
  }

  /** The first of these sets of permissions the App was given, the fullest first; what it lacks is asked again in 10 minutes. */
  const lacking = new Map<string, number>();
  async function granted(...sets: string[]): Promise<string | undefined> {
    for (const set of sets) {
      if (set !== sets.at(-1) && lacking.get(set)! > Date.now()) continue;
      try { await installed(set); return set; }
      catch (error) { if (set === sets.at(-1) || !/lacks a permission/.test((error as Error).message)) throw error; lacking.set(set, Date.now() + 10 * 60_000); }
    }
  }

  /** Asks GraphQL about one repository: its data, or undefined when there is no such thing. */
  async function ask(query: string, full: string, more: Record<string, unknown>, permission = 'pull_requests'): Promise<FromGitHub> {
    const [owner, name] = full.split('/');
    const got = await call(graphql, { method: 'POST', auth: await installed(permission), body: { query, variables: { owner, name, ...more } } });
    const problem = got?.errors?.find((e: FromGitHub) => e.type !== 'NOT_FOUND');
    if (problem && !got.data?.repository) throw new HostUnreachable(`GitHub answered: ${problem.message}`);
    return got?.data?.repository ?? undefined;
  }
  const pullOf = (p: FromGitHub): HostPull => ({ number: p.number, title: p.title, state: p.state.toLowerCase(), draft: p.isDraft, url: p.url, author: p.author?.login ?? '', into: p.baseRefName, from: p.headRefName, at: p.mergedAt ?? p.closedAt ?? p.createdAt, landed: p.mergeCommit?.oid, count: p.commits.totalCount });

  async function pages(path: string, permission: string, pick: (answer: FromGitHub) => FromGitHub[] = x => x): Promise<FromGitHub[] | undefined> {
    const all: FromGitHub[] = [];
    for (let page = 1; ; page++) {
      const answer = await call(`${api}${path}${path.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`, { auth: await installed(permission) });
      if (!answer) return undefined;
      const part = pick(answer);
      all.push(...part);
      if (part.length < PAGE) return all;
    }
  }

  const repositories = async (): Promise<HostRepository[]> => (await pages('/installation/repositories', 'metadata', a => a.repositories) ?? [])
    .map(r => ({ id: r.id, name: r.full_name, everyone: r.private === false }));

  const commitOf = (c: FromGitHub): HostCommit => ({ sha: c.sha, parents: c.parents?.length ?? 0, subject: c.commit.message.split('\n')[0], message: c.commit.message, author: c.commit.author?.name ?? '', login: c.author?.login, at: c.commit.committer?.date, url: c.html_url });

  const fileOf = (f: FromGitHub): ChangedFile => ({ path: f.filename, ...(f.previous_filename ? { previous: f.previous_filename } : {}), status: f.status, added: f.additions, removed: f.deletions, patch: f.patch });

  return {
    name: 'GitHub',

    /** May the App see people who read a repository through the organization, such as its owners? */
    async seesMembers(): Promise<boolean> { return await granted(...READERS) === READERS[0]; },

    /** A repository changed: where its pages of pull requests began no longer holds. */
    forget(full: string): void { for (const key of pullPages.keys()) if (key.startsWith(`${full} `)) pullPages.delete(key); },

    /** Can GitHub call this server? Only with a secret to sign its calls with. */
    calls: !!webhookSecret,

    /** A call from GitHub (a webhook): { id, access }, or undefined when GitHub did not sign it. */
    heard(headers: IncomingHttpHeaders, bytes: Buffer): { id: number | undefined; access: boolean } | undefined {
      const signed = Buffer.from(String(headers['x-hub-signature-256'] ?? ''));
      const ours = webhookSecret ? Buffer.from(`sha256=${createHmac('sha256', webhookSecret).update(bytes).digest('hex')}`) : undefined;
      if (!ours || signed.length !== ours.length || !timingSafeEqual(signed, ours)) return undefined;
      return { id: JSON.parse(bytes.toString('utf8')).repository?.id, access: ACCESS.has(headers['x-github-event'] as string) };
    },

    async pulse(full: string): Promise<string> {
      const base = 'contents+pull_requests', set = await granted(`checks+${base}+statuses`, `checks+${base}`, base, 'contents');
      const r = await ask(PULSE, full, { pulls: set !== 'contents', checks: set!.startsWith('checks') }, set);
      return JSON.stringify(r ?? null);
    },

    /** What the checks on these commits say: Map of sha → passed, running or failed; none where there are no checks. */
    async checks(full: string, shas: string[]): Promise<Map<string, CheckState>> {
      const out = new Map<string, CheckState>(), r = await ask(checksQuery(shas), full, {}, await granted('checks+contents+statuses', 'checks+contents'));
      shas.forEach((sha, i) => { const state = r?.[`c${i}`]?.statusCheckRollup?.state; if (state) out.set(sha, sumOf(state)); });
      return out;
    },

    /** Each check on a commit: [{ name, state, url }]. */
    async checksOf(full: string, sha: string): Promise<Check[]> {
      const r = await ask(CHECKS_OF, full, { sha }, await granted('checks+contents+statuses', 'checks+contents'));
      return (r?.object?.statusCheckRollup?.contexts.nodes ?? []).filter(Boolean).map((c: FromGitHub) => c.__typename === 'CheckRun'
        ? { name: c.name, state: c.status !== 'COMPLETED' ? 'running' : PASSED.has(c.conclusion) ? 'passed' : 'failed', url: c.detailsUrl }
        : { name: c.context, state: sumOf(c.state), url: c.targetUrl });
    },

    /** { main, branches: [{ name, sha, subject, author, at }] }: `main` is undefined in an empty repository. */
    async branches(full: string): Promise<{ main: string | undefined; branches: BranchRef[] } | undefined> {
      const branches: BranchRef[] = [];
      for (let after: string | null = null, main: string | undefined; ;) {
        const r: FromGitHub = await ask(BRANCHES, full, { after }, 'contents');
        if (!r) return undefined;
        main ??= r.defaultBranchRef?.name;
        branches.push(...r.refs.nodes.map(({ name, target: t }: FromGitHub) => ({ name, sha: t?.oid, subject: t?.messageHeadline ?? '', author: t?.author?.name ?? '', at: t?.committedDate })));
        if (!r.refs.pageInfo.hasNextPage || branches.length >= MOST_BRANCHES) return { main, branches };
        after = r.refs.pageInfo.endCursor;
      }
    },

    /** How these branches differ from the main one: Map of name → { ahead, behind, commits: its last 100 shas }. */
    async compared(full: string, names: string[]): Promise<Map<string, Compared>> {
      const out = new Map<string, Compared>(), parts: string[][] = [];
      for (let i = 0; i < names.length; i += COMPARE_AT_ONCE) parts.push(names.slice(i, i + COMPARE_AT_ONCE));
      await each(parts, async part => {
        const r = await ask(comparedQuery(part.length), full, Object.fromEntries(part.map((name, i) => [`b${i}`, name])), 'contents');
        part.forEach((name, i) => { const c = r?.main?.[`c${i}`]; if (c) out.set(name, { ahead: c.aheadBy, behind: c.behindBy, commits: c.commits.nodes.map((n: FromGitHub) => n.oid) }); });
      });
      return out;
    },

    /** The newest pull request from each of these branches: Map of name → { number, title, state, draft }. */
    async branchPulls(full: string, names: string[]): Promise<Map<string, BranchPull>> {
      const out = new Map<string, BranchPull>();
      if (!names.length) return out;
      const r = await ask(branchPullsQuery(names.length), full, Object.fromEntries(names.map((name, i) => [`b${i}`, `refs/heads/${name}`])), 'contents+pull_requests');
      names.forEach((name, i) => { const p = r?.[`c${i}`]?.associatedPullRequests.nodes[0]; if (p) out.set(name, { number: p.number, title: p.title, state: p.state.toLowerCase(), draft: p.isDraft }); });
      return out;
    },

    /** What `head` has that `base` does not (two shas): its commits, oldest first, and its files' changes. */
    async compare(full: string, base: string, head: string): Promise<{ ahead: number; behind: number; commits: HostCommit[]; files: ChangedFile[]; moreFiles: boolean } | undefined> {
      let first: FromGitHub;
      const commits: HostCommit[] = [];
      for (let page = 1; ; page++) {
        const c = await call(`${api}/repos/${full}/compare/${base}...${head}?per_page=${PAGE}&page=${page}`, { auth: await installed('contents') });
        if (!c) return undefined;
        first ??= c;
        commits.push(...c.commits.map(commitOf));
        if (c.commits.length < PAGE || commits.length >= MOST_COMMITS) break;
      }
      const files = (first.files ?? []).map(fileOf);
      return { ahead: first.ahead_by, behind: first.behind_by, commits, files, moreFiles: files.length >= MOST_FILES };
    },

    /** One page of a branch's commits: { commits, pages }, or undefined for no such branch. */
    async commits(name: string, { branch, page, per }: { branch?: string; page: number; per: number }): Promise<{ commits: HostCommit[]; pages: number } | undefined> {
      const found = await call(`${api}/repos/${name}/commits?${new URLSearchParams({ ...(branch ? { sha: branch } : {}), per_page: per as unknown as string, page: page as unknown as string })}`, { auth: await installed('contents'), pages: true });
      return found && { commits: found.answer.map(commitOf), pages: found.last ?? page };
    },

    /** One commit with its files' changes. GitHub gives at most 300 files at a time. */
    async commit(name: string, sha: string): Promise<(HostCommit & { moreFiles: boolean; files: ChangedFile[] }) | undefined> {
      const c = await call(`${api}/repos/${name}/commits/${sha}`, { auth: await installed('contents') });
      return c && { ...commitOf(c), moreFiles: (c.files ?? []).length >= 300,
        files: (c.files ?? []).map(fileOf) };
    },

    /** Where a person signs in. */
    signInUrl: ({ state, challenge, redirect }: { state: string; challenge: string; redirect: string }): string => `${web}/login/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect, state, code_challenge: challenge, code_challenge_method: 'S256', allow_signup: 'false' })}`,

    /** Who came back with this code: { id, login }, or undefined when GitHub does not accept it. */
    async whoSignedIn({ code, verifier, redirect }: { code: string; verifier: string; redirect: string }): Promise<Account | undefined> {
      const got = await call(`${web}/login/oauth/access_token`, { method: 'POST', accept: 'application/json', body: { client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirect, code_verifier: verifier } });
      if (!got?.access_token) return undefined;
      const user = await call(`${api}/user`, { auth: got.access_token });
      return user && { id: user.id, login: user.login };
    },

    /** The account with this username now: { id, login }, or undefined. */
    async account(login: string): Promise<Account | undefined> {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(login)) return undefined;
      const user = await call(`${api}/users/${login}`, { auth: await installed('metadata') });
      return user && { id: user.id, login: user.login };
    },

    /** One page of pull requests, newest first: { counts, pages, pulls, with their commits' shas }. */
    async pulls(full: string, { state, page, per }: { state: PullState; page: number; per: number }): Promise<{ counts: Record<PullState, number>; pages: number; pulls: (HostPull & { commits: string[] })[] } | undefined> {
      const states = [state.toUpperCase()], key = (n: number) => `${full} ${state} ${per} ${n}`;
      let after: string | null = pullPages.get(key(page)) ?? null;
      for (let skip = after ? 0 : (page - 1) * per; skip > 0;) {
        const first = Math.min(skip, PAGE), at = (await ask(PULL_CURSOR, full, { states, first, after }))?.pullRequests.pageInfo;
        if (!at) return undefined;
        after = at.endCursor; skip -= first;
        if (skip > 0 && !at.hasNextPage) break;
      }
      const r = await ask(PULLS, full, { states, first: per, after }, 'contents+pull_requests');
      if (!r) return undefined;
      if (pullPages.size > 5000) pullPages.clear();
      if (r.pullRequests.pageInfo.hasNextPage) pullPages.set(key(page + 1), r.pullRequests.pageInfo.endCursor);
      const counts = { open: r.open.totalCount, merged: r.merged.totalCount, closed: r.closed.totalCount };
      return { counts, pages: Math.max(1, Math.ceil(counts[state] / per)), pulls: r.pullRequests.nodes.map((p: FromGitHub) => ({ ...pullOf(p), commits: p.commits.nodes.map((n: FromGitHub) => n.commit.oid) })) };
    },

    /** One pull request, its commits oldest first, and its files' changes. */
    async pull(full: string, number: number): Promise<(HostPull & { reviewers: string[]; body: string; added: number; removed: number; commits: CommitRef[]; files: ChangedFile[]; moreFiles: boolean }) | undefined> {
      let found: FromGitHub, after: string | null | undefined = null;
      const commits: CommitRef[] = [];
      do {
        const p: FromGitHub = (await ask(ONE_PULL, full, { number, after }, 'contents+pull_requests'))?.pullRequest;
        if (!p) return undefined;
        found ??= p;
        commits.push(...p.commits.nodes.map(({ commit: c }: FromGitHub) => ({ sha: c.oid, subject: c.messageHeadline, author: c.author?.name ?? '', at: c.committedDate })));
        after = p.commits.pageInfo.hasNextPage ? p.commits.pageInfo.endCursor : undefined;
      } while (after && commits.length < MOST_COMMITS);
      const files: ChangedFile[] = [];
      for (let page = 1; files.length < MOST_FILES; page++) {
        const part = await call(`${api}/repos/${full}/pulls/${number}/files?per_page=${PAGE}&page=${page}`, { auth: await installed('pull_requests') }) ?? [];
        files.push(...part.map(fileOf));
        if (part.length < PAGE) break;
      }
      // Its reviewers: those asked, and those who have reviewed (GitHub takes a name off the first list once they do).
      const reviewers = [...new Set([...(found.reviewRequests?.nodes ?? []).map((n: FromGitHub) => n.requestedReviewer?.login), ...(found.latestReviews?.nodes ?? []).map((n: FromGitHub) => n.author?.login)].filter(Boolean))].sort();
      return { ...pullOf(found), reviewers, body: found.body ?? '', added: found.additions, removed: found.deletions, commits, files, moreFiles: found.changedFiles > files.length };
    },

    /** How a pull request ended: who made it, who merged it, and whose review approves it. Undefined: it is open, or not there. */
    async pullEnded(full: string, number: number): Promise<{ state: 'merged' | 'closed'; at: string; author?: Account; mergedBy?: Account; approvals: (Account & { at: string })[] } | undefined> {
      const p: FromGitHub = (await ask(PULL_ENDED, full, { number }))?.pullRequest;
      if (!p || p.state === 'OPEN') return undefined;
      const who = (a: FromGitHub): Account | undefined => a?.databaseId ? { id: a.databaseId, login: a.login } : undefined;  // a bot or an account that is gone has none
      // Someone's latest review that says yes or no: a later "changes requested" or a dismissal takes an approval's place.
      const approvals = p.latestOpinionatedReviews.nodes.flatMap((r: FromGitHub) => { const by = who(r.author); return r.state === 'APPROVED' && by ? [{ ...by, at: r.submittedAt }] : []; });
      return { state: p.state.toLowerCase(), at: p.mergedAt ?? p.closedAt, author: who(p.author), mergedBy: who(p.mergedBy), approvals };
    },

    /** The pull request behind each of these commits, where there is one: Map of sha → { number, title, state, landed, commits, lastMessage }. */
    async pullsOf(full: string, shas: string[]): Promise<Map<string, PullBehind>> {
      const out = new Map<string, PullBehind>();
      if (!shas.length) return out;
      const r = await ask(pullsOfQuery(shas), full, {}, 'contents+pull_requests');
      shas.forEach((sha, i) => {
        const near: FromGitHub[] = r?.[`c${i}`]?.associatedPullRequests?.nodes ?? [];
        const p = near.find(x => x.mergeCommit?.oid === sha) ?? near.find(x => x.state === 'MERGED') ?? near[0];
        if (p) out.set(sha, { number: p.number, title: p.title, state: p.state.toLowerCase(), landed: p.mergeCommit?.oid, commits: p.commits.nodes.map((n: FromGitHub) => n.commit.oid), lastMessage: p.newest.nodes[0]?.commit.message });
      });
      return out;
    },

    /** Pull requests with their descriptions and commit messages, the one changed last first; `next`: where the rest starts. */
    async pullTexts(full: string, after?: string): Promise<{ pulls: PullText[]; next?: string }> {
      const found = (await ask(PULL_TEXTS, full, { after: after ?? null }, 'contents+pull_requests'))?.pullRequests;
      if (!found) return { pulls: [] };
      return { next: found.pageInfo.hasNextPage ? found.pageInfo.endCursor : undefined,
        pulls: found.nodes.map((p: FromGitHub) => ({ ...pullOf(p), body: p.body ?? '', changedAt: p.updatedAt, commits: p.commits.nodes.map((n: FromGitHub) => textOf(n.commit)) })) };
    },

    /** The main branch's commits with their whole messages, newest first. */
    async commitTexts(full: string, after?: string): Promise<{ commits: CommitText[]; next?: string }> {
      const found = (await ask(COMMIT_TEXTS, full, { after: after ?? null }, 'contents'))?.defaultBranchRef?.target?.history;
      return found ? { commits: found.nodes.map(textOf), next: found.pageInfo.hasNextPage ? found.pageInfo.endCursor : undefined } : { commits: [] };
    },

    /** Every repository the App is installed on: [{ id, name, everyone }]. */
    repositories,

    /** The Wisdom repository id in a repository's own team file, on its main branch. */
    async wisdomId(name: string): Promise<string | undefined> {
      const text = await call(`${api}/repos/${name}/contents/wisdom-team.yaml`, { auth: await installed('contents'), accept: 'application/vnd.github.raw+json' });
      return text && REPO_ID.exec(text.replaceAll('\r', ''))?.[1];
    },

    /**
     * Who can read these repositories (by GitHub's number, which a rename does not change):
     * Map of id → { name, everyone, readers: Set of account numbers }. One that is gone, or that the
     * App may no longer see, is left out: nobody reads it.
     */
    async readers(ids: number[]): Promise<HostReaders> {
      const wanted = new Set(ids), out: HostReaders = new Map();
      await each((await repositories()).filter(r => wanted.has(r.id)), async r => {
        const people = r.everyone ? [] : await pages(`/repos/${r.name}/collaborators`, (await granted(...READERS))!);
        if (people) out.set(r.id, { ...r, readers: new Set(people.filter(p => p.permissions?.pull).map(p => p.id)) });
      });
      return out;
    },
  };
}

/** The App's settings from the environment; undefined when GitHub is not set up. */
export function githubFromEnv(env: NodeJS.ProcessEnv, readFile: (file: string, encoding: 'utf8') => string): CodeHost | undefined {
  const needs = { clientId: 'WISDOM_GITHUB_CLIENT_ID', clientSecret: 'WISDOM_GITHUB_CLIENT_SECRET', privateKey: 'WISDOM_GITHUB_PRIVATE_KEY', owner: 'WISDOM_GITHUB_OWNER' };
  const value = (name: string) => env[name] ?? (env[`${name}_FILE`] ? readFile(env[`${name}_FILE`]!, 'utf8').trim() : undefined);
  const settings = Object.fromEntries(Object.entries(needs).map(([key, name]) => [key, value(name)])) as Record<keyof typeof needs, string>;
  const missing = Object.entries(needs).filter(([key]) => !settings[key as keyof typeof needs]).map(([, name]) => name);
  if (missing.length === Object.keys(needs).length) return undefined;
  if (!env.WISDOM_PUBLIC_URL) missing.push('WISDOM_PUBLIC_URL');
  if (missing.length) throw new Error(`GitHub is only partly set up. Also needed: ${missing.join(', ')} (a secret can be a file: add _FILE to its name)`);
  // A company's own GitHub (Enterprise Server) has its API under /api/v3.
  const web = env.WISDOM_GITHUB_URL?.replace(/\/+$/, '');
  return githubHost({ ...settings, webhookSecret: value('WISDOM_GITHUB_WEBHOOK_SECRET'), ...(web ? { web, api: `${web}/api/v3`, graphql: `${web}/api/graphql` } : {}) });
}
