// A small GitHub for the tests: the calls hosts/github.ts makes, answered as GitHub's documentation
// describes them, refusing what GitHub refuses (a bad App signature, a missing permission, a code
// used twice, the wrong PKCE verifier).
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { createHash, createHmac, createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';
import { githubHost } from '../../server/src/hosts/github.ts';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' /* as GitHub hands it out */ } });

/** What `head` has that `base` does not, oldest first, and how many the other way round. */
const differ = (base, head) => {
  const has = new Set(base.map(c => c.sha)), theirs = new Set(head.map(c => c.sha));
  return { ahead: head.filter(c => !has.has(c.sha)).reverse(), behind: base.filter(c => !theirs.has(c.sha)).length };
};

export async function fakeGitHub(t: TestContext) {
  const gh: any = {
    users: {}, repos: [], who: undefined, down: false, calls: [], queries: [], lacks: [], clientId: 'Iv1.test', clientSecret: 'the-secret', webhookSecret: 'hook-secret', privateKey,
    /** What GitHub sends when something happens: [headers, body], signed. */
    call(event, body, secret = gh.webhookSecret) { const bytes = JSON.stringify(body); return [{ 'content-type': 'application/json', 'x-github-event': event, 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(bytes).digest('hex')}` }, bytes]; },
    user(login, id) { gh.users[login.toLowerCase()] = { id, login }; },
    /** `pulls`: newest first: { number, title, state: OPEN | MERGED | CLOSED, commits (oldest first), landed, files, author, asked and reviewed (reviewers' logins), reviews: [{ by, state, at }], mergedBy, mergedAt }.
     * `branches`: name → commits, newest first: { sha, message, author, files }. `readers`: logins; `through`: those who read it through the organization. `repoId`: what its wisdom-team.yaml says. */
    repo(full_name, id, { readers = [], through = [], repoId, open = false, branches = {}, main = 'main', pulls = [], checks = {} }: any = {}) { const r = { id, full_name, private: !open, readers, through, repoId, branches, main, pulls, checks, pushedAt: '2026-12-01T10:00:00Z' }; gh.repos.push(r); return r; },
  };
  const codes = new Map(), tokens = new Map();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!.replace(/^\/api\/v3/, ''), 'http://gh'), send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    gh.calls.push(`${req.method} ${url.pathname}`);
    if (gh.down) return send(502, {});
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const page = list => { const size = Number(url.searchParams.get('per_page') ?? 30), n = Number(url.searchParams.get('page') ?? 1); return list.slice((n - 1) * size, n * size); };
    const can = permission => !!tokens.get(bearer)?.permissions?.includes(permission);

    if (url.pathname === '/login/oauth/authorize') {
      const q = url.searchParams;
      if (!gh.who) { res.writeHead(302, { location: `${q.get('redirect_uri')}?${new URLSearchParams({ error: 'access_denied', state: q.get('state')! })}` }); return res.end(); }
      const code = randomBytes(8).toString('hex');
      codes.set(code, { login: gh.who, challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
      res.writeHead(302, { location: `${q.get('redirect_uri')}?${new URLSearchParams({ code, state: q.get('state')! })}` });
      return res.end();
    }
    if (url.pathname === '/login/oauth/access_token') {
      const c = codes.get(body.code); codes.delete(body.code);
      const fine = c && body.client_id === gh.clientId && body.client_secret === gh.clientSecret && body.redirect_uri === c.redirect && createHash('sha256').update(body.code_verifier ?? '').digest('base64url') === c.challenge;
      if (!fine) return send(200, { error: 'bad_verification_code' });  // GitHub says so with a 200
      const token = `ghu_${randomBytes(8).toString('hex')}`; tokens.set(token, { login: c.login });
      return send(200, { access_token: token, token_type: 'bearer', scope: '' });
    }
    if (url.pathname === '/user') { const who = tokens.get(bearer)?.login; return who ? send(200, gh.users[who.toLowerCase()]) : send(401, { message: 'Bad credentials' }); }
    if (url.pathname.startsWith('/app/')) {
      const [head, claims, signature] = (bearer ?? '..').split('.');
      const good = createVerify('RSA-SHA256').update(`${head}.${claims}`).verify(publicKey, signature ?? '', 'base64url');
      const c = good ? JSON.parse(Buffer.from(claims, 'base64url').toString()) : {};
      if (c.iss !== gh.clientId || c.exp - c.iat > 600 || c.exp < Date.now() / 1000) return send(401, { message: 'A JSON web token could not be decoded' });
      if (url.pathname === '/app/installations') return send(200, page([{ id: 1, account: { login: 'someone-else' } }, { id: 7, account: { login: 'Acme' } }]));
      if (req.method === 'POST' && url.pathname === '/app/installations/7/access_tokens') {
        if (Object.keys(body.permissions).some(p => gh.lacks.includes(p))) return send(422, { message: 'The permissions requested are not granted to this installation.' });
        const token = `ghs_${randomBytes(8).toString('hex')}`; tokens.set(token, { permissions: Object.keys(body.permissions) });
        return send(201, { token, expires_at: new Date(Date.now() + 3600e3).toISOString() });
      }
      return send(404, {});
    }
    if (/\/graphql$/.test(url.pathname)) {
      const needs = { PullTexts: ['contents', 'pull_requests'], CommitTexts: ['contents'], Pulls: ['contents', 'pull_requests'], Pull: ['contents', 'pull_requests'], Branches: ['contents'], Compared: ['contents'], PullsOf: ['contents', 'pull_requests'], BranchPulls: ['contents', 'pull_requests'], Checks: ['contents', 'checks'], ChecksOf: ['contents', 'checks'], Pulse: ['contents', ...body.variables.pulls ? ['pull_requests'] : [], ...body.variables.checks ? ['checks'] : []] }[/^\s*query (\w+)/.exec(body.query)![1]] ?? ['pull_requests'];
      if (!needs.every(can)) return send(200, { data: { repository: null }, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] });
      const v = body.variables, name = /^\s*query (\w+)/.exec(body.query)![1], r = gh.repos.find(x => x.full_name === `${v.owner}/${v.name}`);
      gh.queries.push(body.query);
      if (!r) return send(200, { data: { repository: null }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a Repository' }] });
      const oids = p => p.commits.map(c => ({ commit: { oid: c.sha, messageHeadline: c.message.split('\n')[0], message: c.message, committedDate: c.at ?? '2026-12-01T10:00:00Z', author: { name: c.author ?? 'Ravi K' } } }));
      const shown = p => ({ number: p.number, title: p.title, state: p.state, isDraft: !!p.draft, url: `https://github.example/${r.full_name}/pull/${p.number}`, createdAt: '2026-12-01T10:00:00Z', mergedAt: p.state === 'MERGED' ? p.mergedAt ?? '2026-12-02T10:00:00Z' : null, closedAt: null, baseRefName: 'main', headRefName: p.branch ?? 'work', author: { login: p.author ?? 'ravi' }, mergeCommit: p.landed ? { oid: p.landed } : null });
      // A cursor is where the last page ended, as on GitHub: opaque to whoever asks.
      const slice = (all, first, after) => { const from = after ? Number(after.slice(1)) : 0, nodes = all.slice(from, from + first); return { totalCount: all.length, nodes, pageInfo: { endCursor: nodes.length ? `c${from + nodes.length}` : null, hasNextPage: from + first < all.length } }; };
      const count = state => ({ totalCount: r.pulls.filter(p => p.state === state).length });
      if (name === 'Pulls' || name === 'PullCursor') {
        if (v.first > 100 || v.first < 1) return send(200, { errors: [{ type: 'EXCESSIVE_PAGINATION', message: 'too many' }] });
        const { nodes, pageInfo } = slice(r.pulls.filter(p => v.states.includes(p.state)), v.first, v.after);
        return send(200, { data: { repository: { open: count('OPEN'), merged: count('MERGED'), closed: count('CLOSED'), pullRequests: { pageInfo, nodes: nodes.map(p => ({ ...shown(p), commits: { totalCount: p.commits.length, nodes: oids(p).slice(-100) } })) } } } });
      }
      if (name === 'PullTexts') {
        const { nodes, pageInfo } = slice([...r.pulls].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')), 50, v.after);
        return send(200, { data: { repository: { pullRequests: { pageInfo, nodes: nodes.map(p => ({ ...shown(p), body: p.body ?? '', updatedAt: p.updatedAt ?? '2026-12-01T10:00:00Z', commits: { totalCount: p.commits.length, nodes: oids(p).slice(-100) } })) } } } });
      }
      if (name === 'CommitTexts') {
        const { nodes, pageInfo } = slice(oids({ commits: r.branches[r.main] ?? [] }).map(n => n.commit), 100, v.after);
        return send(200, { data: { repository: { defaultBranchRef: r.branches[r.main] ? { target: { history: { pageInfo, nodes } } } : null } } });
      }
      if (name === 'PullEnded') {
        const p = r.pulls.find(x => x.number === v.number), who = login => login ? { login, ...(gh.users[login.toLowerCase()] ? { databaseId: gh.users[login.toLowerCase()].id } : {}) } : null;
        if (!p) return send(200, { data: { repository: { pullRequest: null } }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a PullRequest' }] });
        return send(200, { data: { repository: { pullRequest: { state: p.state, mergedAt: shown(p).mergedAt, closedAt: p.state === 'OPEN' ? null : p.mergedAt ?? '2026-12-02T10:00:00Z', author: who(p.author ?? 'ravi'), mergedBy: who(p.mergedBy), latestOpinionatedReviews: { nodes: (p.reviews ?? []).map(x => ({ state: x.state ?? 'APPROVED', submittedAt: x.at, author: who(x.by) })) } } } } });
      }
      if (name === 'Pull') {
        const p = r.pulls.find(x => x.number === v.number);
        if (!p) return send(200, { data: { repository: { pullRequest: null } }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a PullRequest' }] });
        return send(200, { data: { repository: { pullRequest: { ...shown(p), body: p.body ?? '', additions: 1, deletions: 0, changedFiles: p.files?.length ?? 0, reviewRequests: { nodes: (p.asked ?? []).map(login => ({ requestedReviewer: { login } })) }, latestReviews: { nodes: (p.reviewed ?? []).map(login => ({ author: { login } })) }, commits: slice(oids(p), 100, v.after) } } } });
      }
      // `checks`: sha → [{ name, state: SUCCESS | FAILURE | PENDING }]; the last kind is still running.
      const rollup = sha => { const of = r.checks[sha]; return of ? { state: of.some(c => c.state === 'FAILURE') ? 'FAILURE' : of.some(c => c.state === 'PENDING') ? 'PENDING' : 'SUCCESS', contexts: { totalCount: of.length, nodes: of.map(c => c.status ? { __typename: 'StatusContext', context: c.name, state: c.state, targetUrl: null } : { __typename: 'CheckRun', name: c.name, status: c.state === 'PENDING' ? 'IN_PROGRESS' : 'COMPLETED', conclusion: c.state === 'PENDING' ? null : c.state, detailsUrl: 'https://github.example/run/1' }) } } : null; };
      if (name === 'Pulse') return send(200, { data: { repository: { pushedAt: r.pushedAt, refs: { totalCount: Object.keys(r.branches).length }, ...(v.pulls ? { pullRequests: { totalCount: r.pulls.length, nodes: r.pulls.slice(0, 20).map(p => ({ number: p.number, state: p.state, updatedAt: p.updatedAt ?? null })) } } : {}), ...(v.checks ? { running: { nodes: r.pulls.filter(p => p.state === 'OPEN').map(p => ({ number: p.number, commits: { nodes: [{ commit: { statusCheckRollup: rollup(p.commits.at(-1)?.sha) } }] } })) } } : {}) } } });
      if (name === 'Checks') return send(200, { data: { repository: Object.fromEntries([...body.query.matchAll(/(c\d+): object\(oid: "(\w+)"\)/g)].map(([, key, oid]) => [key, { statusCheckRollup: rollup(oid) }])) } });
      if (name === 'ChecksOf') return send(200, { data: { repository: { object: { statusCheckRollup: rollup(v.sha) } } } });
      if (name === 'Branches') {
        const refs = slice(Object.keys(r.branches).sort().map(b => { const { commit } = oids({ commits: r.branches[b].slice(0, 1) })[0]; return { name: b, target: commit }; }), 100, v.after);
        return send(200, { data: { repository: { defaultBranchRef: r.branches[r.main] ? { name: r.main } : null, refs } } });
      }
      const named = Object.entries<any>(v).filter(([k]) => /^b\d+$/.test(k)).map(([k, b]) => [k.replace('b', 'c'), b]);
      if (name === 'Compared') return send(200, { data: { repository: { main: Object.fromEntries(named.map(([k, b]) => { const d = r.branches[b] && differ(r.branches[r.main], r.branches[b]); return [k, d ? { aheadBy: d.ahead.length, behindBy: d.behind, commits: { nodes: d.ahead.slice(-100).map(c => ({ oid: c.sha })) } } : null]; })) } } });
      if (name === 'BranchPulls') return send(200, { data: { repository: Object.fromEntries(named.map(([k, ref]) => [k, { associatedPullRequests: { nodes: r.pulls.filter(p => `refs/heads/${p.branch}` === ref).slice(0, 1).map(shown) } }])) } });
      const asked = [...body.query.matchAll(/(c\d+): object\(oid: "(\w+)"\)/g)];
      return send(200, { data: { repository: Object.fromEntries(asked.map(([, key, oid]) => [key, { associatedPullRequests: { nodes: r.pulls.filter(p => p.landed === oid || p.commits.some(c => c.sha === oid)).map(p => ({ ...shown(p), commits: { nodes: oids(p) }, newest: { nodes: oids(p).slice(-1) } })) } }])) } });
    }
    const pullFiles = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/files$/.exec(url.pathname);
    if (pullFiles) return can('pull_requests') ? send(200, page(gh.repos.find(r => r.full_name === pullFiles[1])?.pulls.find(p => p.number === Number(pullFiles[2]))?.files ?? [])) : send(403, {});
    const comparing = /^\/repos\/([^/]+\/[^/]+)\/compare\/(\w+)\.\.\.(\w+)$/.exec(url.pathname);
    if (comparing) {
      if (!can('contents')) return send(403, {});
      const r = gh.repos.find(x => x.full_name === comparing[1]), from = sha => Object.values<any>(r.branches).find(b => b[0].sha === sha), d = differ(from(comparing[2]), from(comparing[3]));
      // The files come with the first page only.
      return send(200, { ahead_by: d.ahead.length, behind_by: d.behind, commits: page(d.ahead).map(c => ({ sha: c.sha, parents: [{}], commit: { message: c.message, author: { name: c.author ?? 'Ravi K' }, committer: { date: c.at ?? '2026-12-01T10:00:00Z' } } })), ...(Number(url.searchParams.get('page')) === 1 ? { files: d.ahead.flatMap(c => c.files ?? []) } : {}) });
    }
    const user = /^\/users\/([^/]+)$/.exec(url.pathname);
    if (user) return gh.users[user[1].toLowerCase()] ? send(200, gh.users[user[1].toLowerCase()]) : send(404, {});
    if (url.pathname === '/installation/repositories') return can('metadata') ? send(200, { total_count: gh.repos.length, repositories: page(gh.repos.map(({ id, full_name, private: p }) => ({ id, full_name, private: p }))) }) : send(403, {});
    const of = /^\/repos\/([^/]+\/[^/]+)\/(collaborators|contents\/wisdom-team\.yaml)$/.exec(url.pathname), repo = of && gh.repos.find(r => r.full_name === of[1]);
    const code = /^\/repos\/([^/]+\/[^/]+?)(?:\/(branches|commits)(?:\/(\w+))?)?$/.exec(url.pathname), project = code && gh.repos.find(r => r.full_name === code[1]);
    if (project) {
      const shown = c => ({ sha: c.sha, html_url: `https://github.example/${project.full_name}/commit/${c.sha}`, parents: Array(c.parents ?? 1).fill({}), author: c.login ? { login: c.login } : null, commit: { message: c.message, author: { name: c.author ?? 'Ravi K', email: 'private@example.com' }, committer: { date: c.at ?? '2026-12-01T10:00:00Z' } } });
      if (!code[2]) return can('metadata') ? send(200, { id: project.id, default_branch: project.main }) : send(403, {});
      if (!can('contents')) return send(403, { message: 'Resource not accessible by integration' });
      if (code[2] === 'branches') return send(200, page(Object.keys(project.branches).sort().map(name => ({ name }))));
      if (code[3]) {
        const c = Object.values<any>(project.branches).flat().find(x => x.sha.startsWith(code[3]));
        return c ? send(200, { ...shown(c), files: c.files ?? [] }) : send(422, { message: `No commit found for SHA: ${code[3]}` });
      }
      const all = project.branches[url.searchParams.get('sha') ?? project.main];
      if (!all) return Object.keys(project.branches).length ? send(404, { message: 'Not Found' }) : send(409, { message: 'Git Repository is empty.' });
      const per = Number(url.searchParams.get('per_page')), at = Number(url.searchParams.get('page')), last = Math.ceil(all.length / per);
      if (at < last) res.setHeader('link', `<http://gh/x?per_page=${per}&page=${at + 1}>; rel="next", <http://gh/x?per_page=${per}&page=${last}>; rel="last"`);
      return send(200, page(all).map(shown));
    }
    if (!repo) return send(404, { message: 'Not Found' });
    if (of[2] === 'collaborators') return can('metadata') ? send(200, page([...repo.readers, ...(can('members') ? repo.through : [])].map(l => ({ ...gh.users[l.toLowerCase()], permissions: { pull: true, push: false } })))) : send(403, {});
    if (!can('contents')) return send(403, { message: 'Resource not accessible by integration' });
    return repo.repoId ? send(200, `version: 1\r\nrepoId: ${repo.repoId}  # the team\r\n`) : send(404, {});
  });
  server.keepAliveTimeout = 120_000;  // see git.ts
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t?.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  gh.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  gh.host = (more = {}) => githubHost({ webhookSecret: gh.webhookSecret, clientId: gh.clientId, clientSecret: gh.clientSecret, privateKey, owner: 'acme', web: gh.url, api: gh.url, ...more });
  return gh;
}
