// The server's HTTP API, version 1.
// Every call but /v1/health carries "Authorization: Bearer <token>".
import http from 'node:http';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { AddedPerson, CiToken, Connections, Decision, DecisionImport, End, HandoffItem, Me, Peek, Person, Pull, PullIntent, PullState, PullWithIntent, ProposedDecision, ReadSession, SentObject, Session, TeamItems, TeamMember, TurnBrief } from './api.d.ts';
import type { BackupState } from './backup.ts';
import { eventLog } from './events.ts';
import { failedRequests } from './failures.ts';
import { folderShelf, type Shelf } from './shelf/folder.ts';
import { people as peopleOf, Forbidden } from './people.ts';
import { ownSessions, NotFound } from './sessions.ts';
import { NoSuchGroup, personGroups } from './groups.ts';
import { citedSessions } from './cited-sessions.ts';
import { closeDecisions } from './close-decisions.ts';
import { projectDecisions, turnsIn, turnsOf, type Opens } from './decisions.ts';
import { departures } from './departure.ts';
import { personHandoffs } from './handoffs.ts';
import { sessionCommits } from './session-commits.ts';
import { sessionsInCommits } from './in-commits.ts';
import { sessionsInDecisions } from './in-decisions.ts';
import { liveUpdates, type Pace } from './live.ts';
import { BadIntent } from './intent.ts';
import { mergedDecisions } from './merged-decisions.ts';
import { checkPrIntent, prIntents, type KeptPullIntent } from './pr-intent.ts';
import { NotAShareFile } from './share-file.ts';
import { cookieOf, SAFE_HEADERS, setCookie, SIGNED_IN_FOR, webFile } from './web.ts';
import { teamData, BadRequest, Refused } from './team-data.ts';
import { HostSilent, repositoryAccess } from './access.ts';
import { HostUnreachable, type CodeHost } from './hosts/github.ts';
import { projectCommits } from './commits.ts';
import { searchLevels } from './search.ts';
import { turnBrief, turnReader } from './turns.ts';
import { sessionFinder } from './find-session.ts';
import { ReaderStopped, sessionReader } from './reader.ts';
import { commitReader } from './read-commit.ts';
import { laptopSignIns } from './laptops.ts';
import { hostSignIn } from './host-sign-in.ts';
import { ciMayCall, ciTokens, isCiToken, mayOnlyLink } from './ci.ts';

const MAX_BODY = 256 * 1024 * 1024, MAX_OPEN_BODY = 4096;  // the second: from someone not signed in
const MAX_HOST_CALL = 25 * 1024 * 1024;  // the most the code host sends in one call
const KEPT_OPEN = Symbol('the answer goes on');

/** What a route is given of a request. */
interface Asked {
  req: IncomingMessage;
  res: ServerResponse;
  stillSignedIn: () => Person | undefined;
  /** Who asks: only where the route needs a person. */
  person: Person;
  /** What its pattern matched. */
  m: RegExpExecArray;
  url: URL;
  raw: (most?: number) => Promise<Buffer>;
  /** The body: anything at all, so whatever a route hands it to checks what it is. */
  json: () => Promise<any>;
}
type Route = [method: string, pattern: RegExp, needsPerson: boolean, handle: (asked: Asked) => unknown];
/** A route answers with the JSON to send, or, for anything more, with one of these. */
interface Special { redirect?: string; cookies?: string[]; raw?: Buffer; body?: unknown; headers?: OutgoingHttpHeaders }
export interface ServerParts { shelf: Shelf; now?: () => number; host?: CodeHost }
export interface AppSettings { reader?: Parameters<typeof sessionReader>[0]; host?: CodeHost; publicUrl?: string; now?: () => number; live?: Pace; backupState?: () => BackupState }

class Unauthorized extends Error {}
class TooLarge extends Error {}

/** Everything the server is, over one shelf: usable without HTTP (tests, the admin command). */
export function wisdomServer({ shelf, now, host }: ServerParts) {
  const events = eventLog(shelf, now && (() => new Date(now())));
  const access = repositoryAccess(shelf, { host, events, now });
  const people = peopleOf(shelf, { events, access, now });
  const team = teamData(shelf, { events });
  const sessions = ownSessions(shelf, { people, events });
  const groups = personGroups(shelf, { events });
  const behind = sessionCommits(team);
  const inCommits = sessionsInCommits({ team, behind, sessions, people, events, now: now && (() => new Date(now())) });
  const handoffs = personHandoffs(shelf, { people, sessions, groups, behind, events });
  const ci = ciTokens(shelf, { people, events, now });
  const pullIntents = prIntents(shelf, { events, now: now && (() => new Date(now())) });
  const decisions = projectDecisions(shelf, { people, events, now: now && (() => new Date(now())), closeTo: closeDecisions() });
  const departure = departures({ people, sessions, groups, handoffs, ci, decisions, events });
  return { shelf, events, access, people, team, sessions, groups, behind, inCommits, handoffs, ci, decisions, departure, pullIntents };
}

/**
 * `host`: the code host people sign in with (hosts/), reached back at `publicUrl`; without one, tokens.
 * `backupState`: how the backups are going (backup.ts), for Admins.
 */
export function createApp(dataDir: string, { host, publicUrl, now, live: pace, backupState, reader: limits }: AppSettings = {}) {
  const server = wisdomServer({ shelf: folderShelf(dataDir), host, now });
  const laptops = laptopSignIns({ people: server.people, now });
  const door = host && hostSignIn({ host, publicUrl: publicUrl!, people: server.people, now });
  const commits = host && projectCommits({ team: server.team, behind: server.behind, access: server.access, host, turns: turnReader(), now });
  const { access, people, team, sessions, events, groups, inCommits, handoffs, ci, decisions, departure, pullIntents } = server;
  const search = searchLevels({ team, sessions, people, events, commits, pullIntents, decisions, connected: () => host ? access.list().map(r => r.repo) : [] });
  const merged = commits && mergedDecisions({ decisions, commits, people, repos: () => access.list().map(r => r.repo), now });
  const findSession = sessionFinder({ sessions, team, people, behind: server.behind }), reader = sessionReader(limits);
  const readCommit = commitReader({ team, commits, behind: server.behind, reader });
  const failures = failedRequests(server.shelf, { now });
  const live = liveUpdates({ people, sessions, handoffs, decisions, access, commits, events, now, moved: repo => merged?.check(repo), ...pace });
  // A session's group is its owner's alone: added to what the owner sees, never to what a reader sees.
  const withGroup = <T extends Session | Session[]>(person: Person, list: T) => {
    const filed = groups.filed(person.name);
    const one = (s: Session): Session => s.owner === person.name ? { ...s, group: filed[s.id] ?? null } : s;
    return (Array.isArray(list) ? list.map(one) : one(list)) as T;
  };
  // Each turn that is the last point of a commit says which: only to those who may read the
  // repository, as the commits themselves.
  const withEnds = (turns: TurnBrief[], ends: Map<number, End[]> | undefined): TurnBrief[] => turns.map(t => ends?.has(t.n) ? { ...t, ends: ends.get(t.n) } : t);
  const endsFor = (person: Person, s: Session) => s.repo && people.mayRead(person, s.repo) && team.repos().includes(s.repo) ? server.behind(s.repo).ends(s.recordedAs) : undefined;

  /** With the turns it cites, as far as this person can open them. */
  const withTurns = async (person: Person, repo: string, d: Decision): Promise<Decision> => ({ ...d, turns: await search.cited(person, repo, turnsIn(d)) });
  /** Tells the proposer which owners cannot open what is new here. It is kept already, so failing here is not failing to propose. */
  const withUnseen = async (person: Person, repo: string, d: ProposedDecision): Promise<ProposedDecision> => {
    try {
      const { drafts, difference } = d.proposals.find(p => p.number === d.proposal)!, fresh = [...difference.added, ...difference.changed];
      const turns = turnsOf(drafts.at(-1)!.points.filter(p => fresh.includes(p.id))), ownersCannotOpen: ProposedDecision['ownersCannotOpen'] = [];
      for (const owner of decisions.approvers(repo, d.folder)) if (owner.name !== person.name && turns.length) {
        const opens = await search.opener(owner, repo), unseen = turns.filter(s => !opens(s));
        if (unseen.length) ownersCannotOpen.push({ owner: owner.name, turns: unseen });
      }
      return { ...d, ...(ownersCannotOpen.length ? { ownersCannotOpen } : {}) };
    } catch (error) { console.error(error); return d; }
  };

  /** Sends a proposal or an import with the sessions it cites: they are opened once it is in, and not when it is refused. */
  const withSessions = async <T>({ person, m, json }: Asked, send: (body: any, opens: Opens) => T): Promise<T> => {
    const body = await json(), cited = citedSessions({ person, repo: m[1], found: await search.opener(person, m[1]), agreed: body?.open, sessions });
    const sent = send(body, cited.opens);
    cited.open();
    return sent;
  };

  const routes: Route[] = [
    ['GET', /^\/v1\/health$/, false, () => ({ ok: true, server: 'wisdom-server', api: 1 })],
    ['GET', /^\/v1\/me$/, true, ({ person }) => ({ ...person, handoffsWaiting: handoffs.waiting(person.name), decisionsWaiting: decisions.waiting(person).reduce((n, w) => n + w.proposals.length + w.imports.length, 0), ...(host ? { host: host.name, shutOut: shutOut(person) } : {}) }) satisfies Me],
    // Live updates: says that something changed; the page asks again for what.
    ['GET', /^\/v1\/live$/, true, ({ person, url, res, stillSignedIn }) => {
      res.writeHead(200, { ...SAFE_HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      live.listen(person, url.searchParams.get('project') || undefined, res, stillSignedIn);
      return KEPT_OPEN;
    }],
    ...(host?.calls ? [['POST', /^\/v1\/host\/events$/, false, async ({ req, raw }: Asked) => {
      if (!req.headers['x-hub-signature-256']) throw new Unauthorized();  // before reading what it sends
      const bytes = await raw(MAX_HOST_CALL);
      let heard;
      try { heard = host.heard(req.headers, bytes); } catch { throw new BadRequest('not JSON: set the webhook\'s content type to application/json'); }
      if (!heard) throw new Unauthorized();
      live.called(heard);
      return { ok: true };
    }]] satisfies Route[] : []),
    // The dashboard signs in with the person's token and keeps a cookie instead (web.ts).
    ['GET', /^\/v1\/sign-in$/, false, () => ({ host: host?.name ?? null })],
    ...(door ? [
      ['GET', /^\/v1\/sign-in\/host$/, false, ({ req }) => door.start(req)],
      ['GET', /^\/v1\/sign-in\/host\/back$/, false, ({ req, url }) => door.back(req, url)],
    ] satisfies Route[] : []),
    // A command line signs in through the browser: it shows a code, the person types it in the dashboard.
    ['POST', /^\/v1\/sign-in\/laptop$/, false, async ({ json }) => laptops.ask((await json()).laptop)],
    ['POST', /^\/v1\/sign-in\/laptop\/collect$/, false, async ({ json }) => laptops.collect((await json()).secret)],
    ['GET', /^\/v1\/laptops\/([A-Za-z-]+)$/, true, ({ m }) => laptops.look(m[1])],
    ['POST', /^\/v1\/laptops\/([A-Za-z-]+)$/, true, ({ req, person, m }) => {
      if (req.headers.authorization) throw new Forbidden('a person does this in the dashboard');
      return laptops.approve(m[1], person.name);
    }],
    ['POST', /^\/v1\/sign-in$/, false, async ({ req, json }) => {
      const person = people.who((await json()).token);
      if (!person) throw new Unauthorized();
      return { body: person, headers: { 'set-cookie': setCookie(req, people.signIn(person.name, SIGNED_IN_FOR)) } };
    }],
    ['POST', /^\/v1\/sign-out$/, true, ({ req, person }) => {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      if (token) return { ended: people.endLaptop(person.name, token) };
      people.signOut(person.name, cookieOf(req)!);
      return { body: { signedOut: true }, headers: { 'set-cookie': setCookie(req) } };
    }],
    // Who a session can be shared with: names only, of those who can read its repository.
    ['GET', /^\/v1\/teammates$/, true, ({ person, url }) => {
      const repo = url.searchParams.get('repo');
      return { teammates: people.list().filter(p => p.name !== person.name && (!repo || people.mayRead(p, repo))).map(p => p.name) };
    }],
    ['GET', /^\/v1\/repos$/, true, ({ person }) => ({ repos: team.repos().filter(repo => people.mayRead(person, repo)) })],
    // The names of the repositories a person can read; an Admin sees every connected one.
    ['GET', /^\/v1\/connections$/, true, ({ person }) => ({ host: host?.name ?? null, connected: access.list().map(r => ({ ...r, reads: people.mayRead(person, r.repo) })).filter(r => person.admin || r.reads) }) satisfies Connections],
    ['GET', /^\/v1\/connections\/available$/, true, async ({ person }) => (admin(person), needHost(), { available: await access.available() })],
    ['POST', /^\/v1\/connections$/, true, async ({ person, json }) => (admin(person), needHost(), access.connect((await json()).name, person.name))],
    ['DELETE', /^\/v1\/connections\/([^/]+)$/, true, ({ person, m }) => (admin(person), access.disconnect(m[1], person.name))],

    // Team data: what Wisdom's store interface moves.
    ['GET', /^\/v1\/repos\/([^/]+)\/index$/, true, ({ person, m }) => ({ items: team.index(repoFor(person, m[1])) }) satisfies TeamItems],
    ['POST', /^\/v1\/repos\/([^/]+)\/objects\/missing$/, true, async ({ person, m, json }) => ({ missing: team.missing(repoFor(person, m[1]), (await json()).names) })],
    ['POST', /^\/v1\/repos\/([^/]+)\/objects$/, true, async ({ person, m, json }) => {
      const body = await json();
      const objects = (body.objects ?? []).map((o: SentObject) => ({ name: o.name, type: o.type, bytes: Buffer.from(String(o.bytes ?? ''), 'base64') }));
      return { added: team.receive(repoFor(person, m[1]), objects, person.name) };
    }],
    ['POST', /^\/v1\/repos\/([^/]+)\/fetch$/, true, async ({ person, m, json }) => {
      const body = await json();
      return { objects: team.fetch(repoFor(person, m[1]), body.versions ?? [], body.have ?? []).map(o => ({ name: o.name, type: o.type, bytes: o.bytes.toString('base64') })) satisfies SentObject[] };
    }],
    ['POST', /^\/v1\/repos\/([^/]+)\/send$/, true, async ({ person, m, json }) => {
      const body = await json();
      if (person.ci) mayOnlyLink(body);
      return team.send(repoFor(person, m[1]), body.put ?? [], body.remove ?? [], person.name);
    }],

    // Decisions: a project's own, to everyone who can read it. An owner approves and turns down
    // here or through the CLI alike.
    ['GET', /^\/v1\/repos\/([^/]+)\/decisions$/, true, ({ person, m, url }) => {
      const q = (name: string) => url.searchParams.get(name) ?? undefined;
      if (people.mayRead(person, m[1])) merged?.looked(m[1]);
      return decisions.list(person, m[1], { state: q('state'), folder: q('folder'), mark: q('mark') });
    }],
    ['GET', /^\/v1\/decisions-waiting$/, true, ({ person }) => ({ waiting: decisions.waiting(person) })],
    ['GET', /^\/v1\/repos\/([^/]+)\/decisions-export$/, true, ({ person, m }) => decisions.export(person, m[1])],
    ['GET', /^\/v1\/repos\/([^/]+)\/decisions\/([1-9]\d{0,8})$/, true, ({ person, m }) => withTurns(person, m[1], decisions.get(person, m[1], Number(m[2])))],
    ['DELETE', /^\/v1\/repos\/([^/]+)\/decisions\/([1-9]\d{0,8})$/, true, ({ person, m }) => decisions.delete(person, m[1], Number(m[2]))],
    ['POST', /^\/v1\/repos\/([^/]+)\/decisions\/([1-9]\d{0,8})\/move$/, true, async ({ person, m, json }) => decisions.move(person, m[1], Number(m[2]), (await json())?.folder)],
    ['GET', /^\/v1\/repos\/([^/]+)\/decision-folders$/, true, ({ person, m }) => ({ folders: decisions.folders(person, m[1]) })],
    ['PUT', /^\/v1\/repos\/([^/]+)\/decision-folders$/, true, async ({ person, m, json }) => ({ folders: decisions.setFolders(person, m[1], (await json())?.folders) })],
    ['POST', /^\/v1\/repos\/([^/]+)\/proposals$/, true, async asked => { const { person, m } = asked; return withUnseen(person, m[1], await withSessions(asked, (body, opens) => decisions.propose(person, m[1], body, opens))); }],
    ['POST', /^\/v1\/repos\/([^/]+)\/proposals\/check$/, true, async ({ person, m, json }) => { const body = await json(); return decisions.check(person, m[1], body, citedSessions({ person, repo: m[1], found: await search.opener(person, m[1]), agreed: body?.open, sessions }).opens); }],
    ['POST', /^\/v1\/repos\/([^/]+)\/proposals\/approve$/, true, async ({ person, m, json }) => ({ proposals: decisions.approveAll(person, m[1], (await json())?.proposals) })],
    ['GET', /^\/v1\/repos\/([^/]+)\/proposals\/([1-9]\d{0,8})$/, true, ({ person, m }) => withTurns(person, m[1], decisions.ofProposal(person, m[1], Number(m[2])))],
    ['PUT', /^\/v1\/repos\/([^/]+)\/proposals\/([1-9]\d{0,8})$/, true, async asked => { const { person, m } = asked; return withUnseen(person, m[1], await withSessions(asked, (body, opens) => decisions.redraft(person, m[1], Number(m[2]), body, opens))); }],
    ['POST', /^\/v1\/repos\/([^/]+)\/proposals\/([1-9]\d{0,8})\/questions$/, true, async ({ person, m, json }) => decisions.ask(person, m[1], Number(m[2]), (await json())?.text)],
    ['PUT', /^\/v1\/repos\/([^/]+)\/proposals\/([1-9]\d{0,8})\/questions\/(q\d{1,4})$/, true, async ({ person, m, json }) => decisions.answer(person, m[1], Number(m[2]), m[3], (await json())?.answer)],
    ['POST', /^\/v1\/repos\/([^/]+)\/proposals\/([1-9]\d{0,8})\/approve$/, true, async ({ person, m, json }) => decisions.approve(person, m[1], Number(m[2]), (await json())?.draft)],
    ['POST', /^\/v1\/repos\/([^/]+)\/proposals\/([1-9]\d{0,8})\/turn-down$/, true, async ({ person, m, json }) => decisions.turnDown(person, m[1], Number(m[2]), (await json())?.reason)],
    ['POST', /^\/v1\/repos\/([^/]+)\/proposals\/([1-9]\d{0,8})\/take-back$/, true, ({ person, m }) => decisions.takeBack(person, m[1], Number(m[2]))],

    // Rules a team has already, brought in at once: sent by an Admin, approved by whoever owns every folder in it.
    ['GET', /^\/v1\/repos\/([^/]+)\/decision-imports$/, true, ({ person, m }) => ({ imports: decisions.imports.list(person, m[1]) })],
    ['POST', /^\/v1\/repos\/([^/]+)\/decision-imports$/, true, asked => withSessions(asked, (body, opens) => decisions.imports.send(asked.person, asked.m[1], body, opens))],
    ['GET', /^\/v1\/repos\/([^/]+)\/decision-imports\/([\w-]+)$/, true, async ({ person, m }) => { const i = decisions.imports.get(person, m[1], m[2]); return { ...i, turns: await search.cited(person, m[1], turnsOf(i.decisions.flatMap(d => d.points))) } satisfies DecisionImport; }],
    ['PUT', /^\/v1\/repos\/([^/]+)\/decision-imports\/([\w-]+)$/, true, asked => withSessions(asked, (body, opens) => decisions.imports.change(asked.person, asked.m[1], asked.m[2], body, opens))],
    ['DELETE', /^\/v1\/repos\/([^/]+)\/decision-imports\/([\w-]+)$/, true, ({ person, m }) => decisions.imports.drop(person, m[1], m[2])],
    ['POST', /^\/v1\/repos\/([^/]+)\/decision-imports\/([\w-]+)\/approve$/, true, async ({ person, m, json }) => decisions.imports.approve(person, m[1], m[2], (await json())?.draft)],

    // Projects: a repository's commits, and the recorded work behind them.
    ...(commits ? [
      ['GET', /^\/v1\/repos\/([^/]+)\/branch-names$/, true, ({ person, m }) => commits.branchNames(repoFor(person, m[1]))],
      ['GET', /^\/v1\/repos\/([^/]+)\/branches$/, true, ({ person, m, url }) => commits.branches(repoFor(person, m[1]), { search: url.searchParams.get('search') ?? '', ...pageOf(url) })],
      ['GET', /^\/v1\/repos\/([^/]+)\/branches\/([^/]+)$/, true, ({ person, m }) => commits.branch(repoFor(person, m[1]), decodeURIComponent(m[2]))],
      ['GET', /^\/v1\/repos\/([^/]+)\/commits$/, true, ({ person, m, url }) => commits.page(repoFor(person, m[1]), { branch: url.searchParams.get('branch') || undefined, ...pageOf(url) })],
      ['GET', /^\/v1\/repos\/([^/]+)\/pulls$/, true, ({ person, m, url }) => {
        const state = url.searchParams.get('state') ?? 'open';
        if (!['open', 'merged', 'closed'].includes(state)) throw new BadRequest('state is open, merged or closed');
        return commits.pulls(repoFor(person, m[1]), { state: state as PullState, ...pageOf(url) });
      }],
      ['GET', /^\/v1\/repos\/([^/]+)\/pulls\/([1-9]\d{0,8})$/, true, async ({ person, m }) => {
        const repo = repoFor(person, m[1]), number = Number(m[2]), pull = await commits.pull(repo, number);
        return { ...pull, intent: intentOf(pull, pullIntents.get(repo, number)), mayAcceptIntent: mayAccept(person, pull) } satisfies PullWithIntent;
      }],
      // Its intent: drafted by anyone, sent by its author or a reviewer; an empty text removes it.
      ['PUT', /^\/v1\/repos\/([^/]+)\/pulls\/([1-9]\d{0,8})\/intent$/, true, async ({ person, m, json }) => {
        const repo = repoFor(person, m[1]), number = Number(m[2]), pull = await commits.pull(repo, number), body = await json();
        if (!mayAccept(person, pull)) throw new Forbidden(`only the pull request's author (${pull.author || 'unknown'})${pull.reviewers?.length ? ` or a reviewer (${pull.reviewers.join(', ')})` : ' or one of its reviewers'} accepts its intent`);
        const raw = String(body.text ?? '').trim();
        const text = raw ? checkPrIntent(raw, pull.sessions) : '';
        return { intent: intentOf(pull, pullIntents.set(repo, number, { text, head: pull.commits.at(-1)?.sha, by: person.name })) };
      }],
      ['GET', /^\/v1\/repos\/([^/]+)\/commits\/([0-9a-f]{7,64})$/, true, ({ person, m }) => commits.get(repoFor(person, m[1]), m[2])],
      ['GET', /^\/v1\/repos\/([^/]+)\/sessions\/([\w.-]+)\/([\w.-]+)$/, true, ({ person, m }) => {
        const { about, turns, ends } = commits.session(repoFor(person, m[1]), m[2], m[3]);
        events.add({ what: 'session-read', by: person.name, repo: m[1], session: `${m[2]}/${m[3]}` });
        const yours = inCommits.yours(person, m[1], m[3]);
        return { ...about, ...(yours ? { yours } : {}), turns: withEnds(turns.map(turnBrief), ends) };
      }],
      ['GET', /^\/v1\/repos\/([^/]+)\/sessions\/([\w.-]+)\/([\w.-]+)\/turns\/(\d+)$/, true, ({ person, m }) => {
        const turn = commits.session(repoFor(person, m[1]), m[2], m[3]).turns[Number(m[4]) - 1];
        if (!turn) throw new NotFound('no such turn');
        return turn;
      }],
    ] satisfies Route[] : []),

    // Search: one thing and what it leads to; or what the filters leave.
    ['GET', /^\/v1\/links$/, true, ({ person, url }) => search.links(person, url.searchParams.get('of') ?? '', onlyRepo(person, url))],
    ['GET', /^\/v1\/search$/, true, ({ person, url }) => {
      const q = (name: string) => url.searchParams.get(name) || undefined;
      return search.find(person, { words: q('q'), within: q('in'), repo: onlyRepo(person, url), file: q('file'), since: q('since'), until: q('until'), by: q('by'), failed: q('failed') === '1', unexplained: q('unexplained') === '1', level: q('level'), ...pageOf(url) });
    }],

    // What `wisdom glance` and `wisdom open` print, of a session here: only the text travels.
    ['GET', /^\/v1\/read$/, true, async ({ person, url }) => {
      const q = (name: string) => url.searchParams.get(name) ?? undefined, open = q('open'), filter = url.searchParams.getAll('filter');
      const whole = (name: string) => { const n = wholeNumber(url, name); return n === undefined ? {} : { [name]: n }; };
      if ((q('glance') === '1') === (open !== undefined)) throw new BadRequest('say glance=1, or open=<position>');
      const { copy, others, ends } = findSession(person, q('session') ?? '', onlyRepo(person, url)), { owner, id, how, by } = copy.about, name = `${owner}/${id}`;
      const { file, bytes, version } = copy.file(whole('version').version);
      if (how === 'commits') events.add({ what: 'session-read', by: person.name, repo: copy.repo, session: name });
      const text = await reader.read({ file, name, bytes, request: { ...(open === undefined ? { glance: true } : { open, ...(filter.length ? { filter } : {}), ...(q('raw') === '1' ? { raw: true } : {}) }), ...whole('from'), ...whole('at') } });
      return { text, session: { owner, id, how, ...(by ? { by } : {}), ...(version ? { version } : {}) }, others, ...(copy.intent ? { intent: copy.intent } : {}), commits: ends.map(({ turn, end }) => ({ turn, sha: end.became?.[0] ?? end.sha })) } satisfies ReadSession;
    }],

    ['GET', /^\/v1\/repos\/([^/]+)\/commits\/([0-9a-f]{7,64})\/glance$/, true, ({ person, m, url }) => readCommit(repoFor(person, m[1]), m[2], wholeNumber(url, 'from'))],

    // Own sessions.
    ['GET', /^\/v1\/sessions$/, true, async ({ person, url }) => {
      // Those that went with commits: opened through their repository, so only with a code host.
      if (url.searchParams.get('scope') === 'commits') { needHost(); return { sessions: await inCommits.list(person) }; }
      if (url.searchParams.get('scope') === 'decisions') return { sessions: sessionsInDecisions({ person, decisions, sessions, people, committed: host ? await inCommits.list(person) : [] }) };
      const shared = url.searchParams.get('scope') === 'shared', group = url.searchParams.get('group');
      let list = sessions.list(person, shared ? 'shared' : 'mine', url.searchParams.get('tag') || undefined);
      if (!shared) list = withGroup(person, list);
      if (group && !shared) list = list.filter(s => group === 'none' ? !s.group : s.group === group);
      return { sessions: list };
    }],
    ['PUT', /^\/v1\/sessions\/([^/]+)$/, true, async ({ person, m, url, raw }) => {
      const repo = url.searchParams.get('repo') ?? undefined;
      if (repo) repoFor(person, repo);
      return withGroup(person, sessions.push(person.name, decodeURIComponent(m[1]), await raw(), { repo, name: url.searchParams.get('name') ?? undefined, replace: url.searchParams.get('replace') === '1' }));
    }],
    ['GET', /^\/v1\/sessions\/([^/]+)\/([^/]+)$/, true, ({ person, m }) => {
      const s = withGroup(person, sessions.get(person, m[1], decodeURIComponent(m[2])));
      const also = host && s.owner === person.name ? inCommits.of(person, s.repo, s.recordedAs) : undefined;
      return also ? { ...s, inCommits: also } : s;
    }],
    ['GET', /^\/v1\/sessions\/([^/]+)\/([^/]+)\/file$/, true, ({ person, m, url }) => {
      const n = url.searchParams.get('version');
      const { version, bytes } = sessions.version(person, m[1], decodeURIComponent(m[2]), n ? Number(n) : undefined);
      return { raw: bytes, headers: { 'x-wisdom-version': String(version.n) } };
    }],
    ['GET', /^\/v1\/sessions\/([^/]+)\/([^/]+)\/turns$/, true, ({ person, m }) => {
      const id = decodeURIComponent(m[2]), found = sessions.turns(person, m[1], id);
      return { ...found, turns: withEnds(found.turns, endsFor(person, sessions.get(person, m[1], id))) };
    }],
    ['GET', /^\/v1\/sessions\/([^/]+)\/([^/]+)\/turns\/(\d+)$/, true, ({ person, m }) => sessions.turn(person, m[1], decodeURIComponent(m[2]), Number(m[3]))],
    // Several at once.
    ['POST', /^\/v1\/sessions\/share$/, true, async ({ person, json }) => { const b = await json(); return { sessions: sessions.shareAll(person, b.sessions, b.with) }; }],
    ['POST', /^\/v1\/sessions\/copy$/, true, async ({ person, json }) => { const b = await json(); return { sessions: sessions.copyAll(person, b.sessions, b.to, b.turn) }; }],
    ['POST', /^\/v1\/sessions\/unshare$/, true, async ({ person, json }) => { const b = await json(); return { sessions: sessions.unshareAll(person, b.sessions, b.with) }; }],
    ['POST', /^\/v1\/sessions\/([^/]+)\/compare$/, true, async ({ person, m, json }) => sessions.compare(person, decodeURIComponent(m[1]), (await json()).records)],
    ['POST', /^\/v1\/sessions\/([^/]+)\/share$/, true, async ({ person, m, json }) => sessions.share(person, decodeURIComponent(m[1]), (await json()).with)],
    ['POST', /^\/v1\/sessions\/([^/]+)\/unshare$/, true, async ({ person, m, json }) => sessions.unshare(person, decodeURIComponent(m[1]), (await json()).with ?? [])],
    // Attributes: name, tags, intent; and its group. The owner only.
    ['PATCH', /^\/v1\/sessions\/([^/]+)$/, true, async ({ person, m, json }) => {
      const body = await json(), id = decodeURIComponent(m[1]);
      const s = sessions.get(person, person.name, id);  // only one's own: anything else is not found
      if (body.group && !groups.list(person.name).some(g => g.id === body.group)) throw new NoSuchGroup('no such group');
      const changed = ['name', 'tags', 'intent'].some(k => body[k] !== undefined);
      const next = changed ? sessions.setAttributes(person, id, { name: body.name, tags: body.tags, intent: body.intent }) : s;
      if (body.group !== undefined) groups.file(person.name, id, body.group || null);  // last: a refused change changes nothing
      return withGroup(person, next);
    }],
    ['DELETE', /^\/v1\/sessions\/([^/]+)$/, true, ({ person, m }) => {
      const out = sessions.delete(person, decodeURIComponent(m[1]));
      groups.forget(person.name, decodeURIComponent(m[1]));
      return out;
    }],

    // Groups: each person's own; nobody else reads them.
    ['GET', /^\/v1\/groups$/, true, ({ person }) => ({ groups: groups.list(person.name) })],
    ['POST', /^\/v1\/groups$/, true, async ({ person, json }) => groups.create(person.name, await json())],
    ['PATCH', /^\/v1\/groups\/([^/]+)$/, true, async ({ person, m, json }) => groups.update(person.name, m[1], await json())],
    ['DELETE', /^\/v1\/groups\/([^/]+)$/, true, ({ person, m }) => groups.remove(person.name, m[1])],

    // Handoffs: seen only by the two people in them.
    ['GET', /^\/v1\/handoffs$/, true, ({ person }) => ({ handoffs: handoffs.list(person) })],
    ['POST', /^\/v1\/handoffs$/, true, async ({ person, json }) => handoffs.offer(person, await json())],
    ['GET', /^\/v1\/handoffs\/ready$/, true, ({ person }) => ({ sessions: handoffs.ready(person) })],
    // The same work, sorted by what became of it on the code host. Apart, since the host may be slow.
    ['GET', /^\/v1\/handoffs\/([^/]+)\/pulls$/, true, async ({ person, m }) => {
      const { items } = handoffs.get(person, m[1]);
      return commits ? commits.sorted(items.filter(s => s.name !== null && (!s.repo || people.mayRead(person, s.repo))) as (HandoffItem & Peek)[]) : { groups: [], pulls: {}, silent: null };
    }],
    ['GET', /^\/v1\/handoffs\/([^/]+)$/, true, ({ person, m }) => handoffs.get(person, m[1])],
    ['PATCH', /^\/v1\/handoffs\/([^/]+)$/, true, async ({ person, m, json }) => handoffs.organize(person, m[1], await json())],
    ['POST', /^\/v1\/handoffs\/([^/]+)\/accept$/, true, ({ person, m }) => handoffs.accept(person, m[1])],
    ['POST', /^\/v1\/handoffs\/([^/]+)\/decline$/, true, ({ person, m }) => handoffs.close(person, m[1], 'declined')],
    ['POST', /^\/v1\/handoffs\/([^/]+)\/withdraw$/, true, ({ person, m }) => handoffs.close(person, m[1], 'withdrawn')],

    // The team, for everyone on it. Only an Admin sees who reads which repository, and who is leaving.
    ['GET', /^\/v1\/team$/, true, ({ person }) => {
      const shared = sessions.list(person, 'shared');
      const team = people.list().map(({ repos, leaving, ...p }) => ({ ...p, sessions: sessions.ownedBy(p.name).length, sharedWithYou: shared.filter(s => s.owner === p.name).length,
        ...(person.admin || p.name === person.name ? { repos, leaving: !!leaving, ...(host ? { canRead: access.list().filter(r => people.mayRead({ ...p, repos }, r.repo)).map(r => r.name) } : {}) } : {}) }) satisfies TeamMember);
      return { team, ...(person.admin ? { repos: [...new Set([...team.flatMap(p => p.repos), ...server.team.repos(), ...access.list().map(r => r.repo)])].filter(r => r !== '*').sort() } : {}) };
    }],

    // Admins.
    ['GET', /^\/v1\/people$/, true, ({ person }) => (admin(person), { people: people.list() })],
    ['POST', /^\/v1\/people$/, true, async ({ person, json }) => {
      admin(person);
      const body = await json();
      if (people.get(body.name)) throw new Refused(`${body.name} is already on the team`);
      if (!host) return people.add(body.name, { admin: body.admin, repos: body.repos ?? [] }, person.name);
      // With a code host nobody is given a token: they sign in with the account named here.
      if (!body.github) throw new BadRequest(`say their ${host.name} username`);
      const github = await host.account(String(body.github));
      if (!github) throw new BadRequest(`${host.name} has no account called ${body.github}`);
      const made = people.addFromHost(body.name, { admin: body.admin, repos: body.repos, github }, person.name);
      return { ...made, canRead: access.list().filter(r => people.mayRead(made, r.repo)).map(r => r.name) } satisfies AddedPerson;
    }],
    ['PATCH', /^\/v1\/people\/([^/]+)$/, true, async ({ person, m, json }) => {
      admin(person);
      const { admin: role, repos, leaving } = await json();
      return people.update(m[1], { admin: role, repos, leaving }, person.name);
    }],
    ['POST', /^\/v1\/people\/([^/]+)\/token$/, true, ({ person, m }) => {
      admin(person);
      // A token made by an Admin would let them in as that person, private sessions and all.
      if (people.get(m[1])?.github) throw new Refused(`${m[1]} signs in with ${host?.name ?? 'GitHub'}: nobody makes a token for them`);
      return people.renew(m[1], person.name);
    }],
    ['POST', /^\/v1\/people\/([^/]+)\/sign-out$/, true, ({ person, m }) => {
      if (m[1] !== person.name) admin(person);
      people.signOutEverywhere(m[1], person.name);
      return { signedOut: m[1] };
    }],
    ['GET', /^\/v1\/people\/([^/]+)\/departure$/, true, ({ person, m }) => (admin(person), departure.preview(m[1]))],
    // Their sessions need a new owner: ?to=<name>, and ?to=<repository id>:<name> for one repository.
    ['DELETE', /^\/v1\/people\/([^/]+)$/, true, ({ person, m, url }) => {
      admin(person);
      if (m[1] === person.name) throw new Refused('another Admin has to remove you');
      return departure.remove(m[1], { to: url.searchParams.getAll('to'), by: person.name });
    }],
    ['GET', /^\/v1\/people\/removed$/, true, () => ({ removed: departure.removed() })],
    // Tokens for CI jobs (ci.ts): one repository each, which the Admin making it must be able to read.
    ['GET', /^\/v1\/ci$/, true, ({ person }) => (admin(person), { tokens: ci.list() satisfies CiToken[] })],
    ['POST', /^\/v1\/ci$/, true, async ({ person, json }) => {
      admin(person);
      const { repo, name } = await json();
      if (!repo) throw new BadRequest('say which repository');
      return ci.add({ repo: repoFor(person, String(repo)), name }, person.name);
    }],
    ['DELETE', /^\/v1\/ci\/([0-9a-f]+)$/, true, ({ person, m }) => (admin(person), ci.end(m[1], person.name))],
    ['GET', /^\/v1\/backups$/, true, ({ person }) => (admin(person), backupState?.() ?? { on: false })],
    ['GET', /^\/v1\/failures$/, true, ({ person, url }) => (admin(person), failures.list({ since: url.searchParams.get('since') ?? undefined, by: url.searchParams.get('by') || undefined }))],
    ['GET', /^\/v1\/audit$/, true, ({ person, url }) => {
      admin(person);
      const day = url.searchParams.get('day') ?? new Date().toISOString().slice(0, 10);
      return { day, days: events.days(), events: events.day(day) };
    }],
  ];

  /** Its author and its reviewers, by their GitHub names. */
  const mayAccept = (person: Person, pull: Pull) => {
    const login = person.github?.login?.toLowerCase();
    return !!login && [pull.author, ...pull.reviewers ?? []].some(x => x?.toLowerCase() === login);
  };
  /** A PR's intent, with how many commits came after the one it was accepted at; null: the PR no longer has that commit. */
  const intentOf = (pull: Pull, intent: KeptPullIntent | null): PullIntent | null => {
    if (!intent) return null;
    const at = pull.commits.findIndex(c => c.sha === intent.head);
    return { ...intent, after: at < 0 ? null : pull.commits.length - 1 - at };
  };
  const repoFor = (person: Person, repo: string): string => {
    if (!people.mayRead(person, repo)) throw new Forbidden(access.whyNot(person, repo) ?? `you cannot read repository ${repo}`);
    return repo;
  };
  const onlyRepo = (person: Person, url: URL) => { const repo = url.searchParams.get('repo'); return repo ? repoFor(person, repo) : undefined; };
  const shutOut = (person: Person) => { try { return access.shutOut(person); } catch (error) { if (error instanceof HostSilent) return undefined; throw error; } };
  const pageOf = (url: URL) => {
    const page = Number(url.searchParams.get('page') ?? 1), per = Number(url.searchParams.get('per') ?? 25);
    if (!Number.isInteger(page) || page < 1 || page > 100_000 || ![10, 25, 50, 100].includes(per)) throw new BadRequest('page is 1 or more; per is 10, 25, 50 or 100');
    return { page, per };
  };
  const wholeNumber = (url: URL, name: string): number | undefined => {
    const n = url.searchParams.get(name);
    if (n !== null && !/^[1-9]\d{0,8}$/.test(n)) throw new BadRequest(`${name} is a whole number, 1 or more`);
    return n === null ? undefined : Number(n);
  };
  const needHost = () => { if (!host) throw new Refused('no code host is set up on this server'); };
  const admin = (person: Person) => { if (!person.admin) throw new Forbidden('Admins only'); };

  const httpServer = http.createServer(async (req, res) => {
    const send = (status: number, body: unknown, headers: OutgoingHttpHeaders = {}) => {
      if (Buffer.isBuffer(body)) {
        res.writeHead(status, { ...SAFE_HEADERS, 'content-type': 'application/octet-stream', 'content-length': body.length, ...headers });
        res.end(body);
      } else {
        const text = JSON.stringify(body);
        res.writeHead(status, { ...SAFE_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
        res.end(text);
      }
    };
    let person: Person | undefined, path: string | undefined;
    // Refused or failed: noted if somebody signed in asked (D-29).
    const fail = (status: number, body: { error: string; [more: string]: unknown }) => {
      if (person) failures.add({ by: person.name, method: req.method!, path, status });
      send(status, body);
    };
    const whoAsks = () => {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1], cookie = cookieOf(req), job = isCiToken(token);
      return { token, job, who: () => job ? ci.who(token) : token ? people.who(token) : people.whoWeb(cookie) };
    };
    try {
      const url = new URL(req.url!, 'http://server');
      const page = req.method === 'GET' && webFile(url.pathname);
      if (page) return send(200, page.bytes, { 'content-type': page.type, 'cache-control': 'no-cache' });
      const route = routes.find(([method, pattern]) => method === req.method && pattern.test(url.pathname));
      if (!route) {
        if (url.pathname.startsWith('/v1/')) person = whoAsks().who();
        throw new NotFound('not found');
      }
      path = url.pathname;
      const [, pattern, needsPerson, handle] = route;
      let stillSignedIn: (() => Person | undefined) | undefined;
      if (needsPerson) {
        const { token, job, who } = whoAsks();
        stillSignedIn = who;
        person = stillSignedIn();
        if (!person) throw new Unauthorized();
        if (job && !ciMayCall(url.pathname)) throw new Forbidden('a CI token only reads a repository\'s team data and adds links to it');
        // A browser sends the cookie by itself; only our own page can add this header to a change.
        if (!token && req.method !== 'GET' && !req.headers['x-wisdom-dashboard']) throw new Forbidden('changes from a browser come from the dashboard only');
        await access.fresh();
        if (/^\/v1\/(sessions|groups|handoffs|links|search|read)(\/|$)/.test(url.pathname)) { const why = access.shutOut(person); if (why) throw new Forbidden(why); }
      }
      let body: Buffer | undefined;
      const raw = async (most = needsPerson ? MAX_BODY : MAX_OPEN_BODY) => {
        if (body) return body;
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > most) throw new TooLarge();
          chunks.push(chunk);
        }
        if (needsPerson && !stillSignedIn!()) throw new Unauthorized();  // removed while this was arriving
        return (body = Buffer.concat(chunks));
      };
      const json = async () => {
        const bytes = await raw();
        try { return bytes.length ? JSON.parse(bytes.toString('utf8')) : {}; } catch { throw new BadRequest('the body is not JSON'); }
      };
      const result = await handle({ req, res, stillSignedIn: stillSignedIn!, person: person!, m: pattern.exec(url.pathname)!, url, raw, json }) as Special | typeof KEPT_OPEN | undefined;
      if (result === KEPT_OPEN) return;
      if (result?.redirect) { res.writeHead(302, { ...SAFE_HEADERS, 'cache-control': 'no-store', location: result.redirect, 'set-cookie': result.cookies ?? [] }); return res.end(); }
      if (result?.raw) return send(200, result.raw, result.headers);
      if (result?.body && result.headers) return send(200, result.body, result.headers);
      send(200, result);
    } catch (error) {
      if (error instanceof Unauthorized) return fail(401, { error: 'sign in: a valid token is needed' });
      if (error instanceof Forbidden) return fail(403, { error: error.message });
      if (error instanceof HostSilent || error instanceof HostUnreachable || error instanceof ReaderStopped) return fail(503, { error: error.message });
      if (error instanceof NotFound || error instanceof NoSuchGroup) return fail(404, { error: error.message });
      if (error instanceof Refused) return fail(409, { error: error.message, reason: error.message, ...(error.detail ? { detail: error.detail } : {}) });
      if (error instanceof TooLarge) return fail(413, { error: 'too large' });
      if (error instanceof BadRequest || error instanceof NotAShareFile || error instanceof BadIntent || (error instanceof Error && error.constructor === Error)) return fail(400, { error: error.message });
      console.error(error);
      fail(500, { error: 'the server failed; see its log' });
    }
  });

  // Closing waits for every answer to end, and a live one does not end by itself.
  const close = httpServer.close.bind(httpServer);
  httpServer.close = done => { live.close(); merged?.close(); reader.close(); return close(done); };
  return { ...server, commits, search, failures, reader, httpServer };
}
