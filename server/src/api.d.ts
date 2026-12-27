// What the server's API (/v1) answers, as the CLI (../../src) reads it. Types only: the server's
// functions are declared to return these, and the CLI's calls name them, so `npm run check` fails
// when the two no longer agree. A field that may be absent is left out of the JSON when undefined.

/** An account on the code host. */
export interface Account { id: number; login: string }

export interface Person {
  name: string;
  admin: boolean;
  /** Repository ids, or '*' for all. */
  repos: string[];
  since?: string;
  github?: Account;
  leaving?: boolean;
  /** A CI token acting, not a person (ci.ts). */
  ci?: boolean;
}
/** `decisionsWaiting`: open proposals and imports they may approve, and proposals of theirs with a question to answer. */
export interface Me extends Person { handoffsWaiting: number; decisionsWaiting: number; host?: string; shutOut?: string }
export interface NewToken { name: string; token: string }
export interface AddedPerson extends Person { canRead: string[] }

/** One of the team, as its page and `team` list them. */
export interface TeamMember {
  name: string;
  admin: boolean;
  since?: string;
  github?: Account;
  sessions: number;
  sharedWithYou: number;
  repos?: string[];
  leaving?: boolean;
  canRead?: string[];
}
/** How many sessions someone owns now, and how many of them nobody else had seen. */
export interface Owned { sessions: number; unshared: number }
export interface Removal { at: string; by: string; name: string; sessions: number; owners: Record<string, Owned> }
/** One request that was refused or failed: who, when and on what, never its content. `kind`: `status` in words. */
export interface FailedRequest { at: string; by: string; method: string; path: string; status: number; kind: string }
/** The newest first; `total` may be more than are here. */
export interface FailedRequests { since: string; keptDays: number; total: number; failures: FailedRequest[] }
/** `unowned`: folders of decisions this leaves without anybody who approves. */
export interface Removed { removed: boolean; sessions: number; owners: Record<string, Owned>; unowned?: UnownedFolder[] }
export interface Departure {
  name: string;
  ciTokens: string[];
  groups: { repo: string | null; sessions: number; unshared: number; canOwn: string[] }[];
  /** Open proposals of theirs, which are taken back, and folders only they approve in. */
  decisions?: { proposals: number; unowned: UnownedFolder[] };
}

export interface CiToken { id: string; name: string; repo: string; repoName: string; by: string; at: string; works: boolean }
export interface NewCiToken extends CiToken { token: string }

export interface Connection { repo: string; name: string; by: string; at: string }
export interface Connections { host: string | null; connected: (Connection & { reads: boolean })[] }
export interface ConnectedRepository { repo: string; name: string }

/** A command line signing in through the browser: what it shows, and what it collects. */
export interface LaptopCode { code: string; secret: string; lasts: number }
export interface LaptopAnswer { waiting?: boolean; name?: string; token?: string }

export interface Intent { text: string; by: string; at: string }
export interface SessionVersion { n: number; at: string; bytes: number; sha256: string }
/** What a session's own recording says of it. */
export interface Recorded { harness?: string; startedAt?: string; status?: string; turns?: number; firstRequest?: string }
export interface Handed { session: string; from: string; to: string; by: string; at: string; handoff?: string }
export interface Session {
  owner: string;
  recordedBy: string;
  recordedAs: string;
  handed: Handed[];
  id: string;
  repo?: string;
  name: string;
  named: boolean;
  tags: string[];
  intent: Intent | null;
  recorded: Recorded;
  versions: number;
  latest: SessionVersion;
  created: string;
  sharedWith: string[];
  /** Sent to its owner as a copy, up to `turn` of the session it was made from; `whole`: its last one then. */
  copied?: Copied;
  /** Since when everyone who reads its repository can read it up to this turn, because a decision cites it. To those who can read no more than that, it is all there is. */
  opened?: { turn: number; at: string };
  /** Only in what its owner sees. */
  group?: string | null;
}
export interface Copied { from: string; turn: number; whole: boolean; at: string }
export interface SessionWithHistory extends Session {
  history: SessionVersion[];
  /** Only for its owner: the copies they sent of it, which stay with whoever got them. */
  sent?: { to: string; turn: number; at: string }[];
  /** Only for its owner: the copy that went with commits. */
  inCommits?: { repo: string; recorder: string; id: string };
}

/** One copy of a session, as reading finds it (GET /v1/read). `owner`: whose it is, or, of one that went with commits, its recorder, as Wisdom names them; `by`: who recorded it, where that is someone else. `opened`: open up to its last turn here, for a decision. */
export interface FoundSession { owner: string; id: string; how: 'own' | 'shared' | 'commits' | 'opened'; name: string; turns: number; by?: string }
/** What `wisdom glance` or `wisdom open` prints for a session here, and which copy that was. `others`: the other copies of the same recording this person may read. */
export interface ReadSession {
  text: string;
  session: { owner: string; id: string; how: FoundSession['how']; by?: string; version?: number };
  others: FoundSession[];
  intent?: string;
  /** The commits it is behind, each with the last turn before it. */
  commits: { turn: number; sha: string }[];
}

/** What `wisdom glance --commit` prints for a commit, from the records here, and what only the code host knows of it. */
export interface ReadCommit {
  text: string;
  sha: string;
  /** Some of what is recorded is in a format this server cannot read, and is left out. */
  newer: boolean;
  /** Sessions it cites that are here and were not opened to check it. */
  unread: string[];
  author?: string;
  at?: string;
  message?: string;
  pull?: PullRef;
  became?: string[];
  /** Of a true merge: the commits it brought in. */
  merged?: string[];
  /** Only when nothing is recorded for the commit itself. */
  files?: ExplainedFile[];
  moreFiles?: boolean;
  /** Why the code host did not say. */
  silent?: string;
}

/** `unchanged`: the server had all of it already, so no version was made. */
export interface PushedSession extends Session { unchanged?: boolean }
/** The laptop's copy against the latest version: `ahead`, it has more; `apart`, each has what the other lacks. */
export interface Compared { here: 'same' | 'ahead' | 'behind' | 'apart'; versions: number }

/** What sharing several sessions did to each: who has it now that had not, and who cannot read its repository. */
export interface SharedOne { id: string; name: string; with: string[]; cannot: string[] }
/** What sending a copy did: who got one, who cannot read its repository, and who has that same copy already. */
export interface SentOne { id: string; name: string; turn: number; to: string[]; cannot: string[]; already: string[] }
/** What stopping did: who had it, and no longer does. */
export interface UnsharedOne { id: string; name: string; without: string[] }

export interface Group { id: string; name: string; about: string; created: string; sessions: number }

/** A commit whose last point a turn is. */
export interface End { sha: string; subject: string; became?: string[] }
/** One of the person's sessions that went with commits: read-only. */
export interface CommitSession {
  repo: string;
  repoName: string;
  recorder: string;
  id: string;
  name: string;
  recorded: Recorded;
  pushedAt?: string;
  /** Latest first; `turn`: where the session stood then. */
  commits: (End & { turn: number })[];
  /** The id of their private copy, if they pushed one. */
  yours?: string;
}
/** One of the person's sessions that a decision or an open proposal cites. `open`: their private one, or the one that went with their commits. */
export interface DecisionSession {
  id: string;
  name: string;
  repo?: string;
  repoName?: string;
  recorded: Recorded;
  at?: string;
  opened?: Session['opened'];
  open: { owner: string; id: string } | { repo: string; recorder: string; id: string };
  /** `proposal`: only proposed there. */
  decisions: { repo: string; repoName: string; number: number; proposal?: number; title: string; turns: number[] }[];
}
/** `position`: where Wisdom numbers it in the session, such as t3/c2, or a1/c2 in a subagent. */
export interface TurnTool { name: string; position?: string; input?: string; output?: string; failed: boolean }
export interface TurnChange { operation: string; path: string; position?: string; patch?: string }
export interface Turn { n: number; at?: string; request: string; reply?: string; tools: TurnTool[]; changes: TurnChange[] }
export interface TurnBrief { n: number; at?: string; request: string; reply?: string; tools: number; failed: number; changes: number; ends?: End[] }

export type HandoffState = 'offered' | 'accepting' | 'accepted' | 'declined' | 'withdrawn';
export interface HandoffSummary {
  id: string;
  from: string;
  to: string;
  name: string;
  note: string;
  state: HandoffState;
  at: string;
  project?: { repo: string; name: string };
  sessions: number;
  yours: 'to take' | 'given';
  gone: string[];
}
/** What a handoff shows of a session: enough to know which one it is, before it is opened. */
export interface Peek {
  owner: string;
  id: string;
  name: string;
  recordedBy: string;
  recordedAs: string;
  repo?: string;
  turns: number;
  startedAt?: string;
  pushedAt: string;
  unshared: boolean;
}
export type HandoffItem = { section: string | null; canRead: boolean } & (Peek | {
  owner: string;
  id: string;
  /** Null: its new owner no longer shares it with you. */
  name: null;
  recordedBy: string;
});
export interface Section { id: string; name: string }
export interface Handoff extends HandoffSummary { sections: Section[]; missing: number; items: HandoffItem[] }
export interface OfferedHandoff extends Handoff { leftOut?: { id: string; name: string }[] }

export type PullState = 'open' | 'merged' | 'closed';
export interface PullRef { number: number; title: string; state: PullState }
/** Sessions by what became of them on the code host. */
export interface SortedSessions {
  silent: string | null;
  pulls: Record<string, (PullRef & { repo: string })[]>;
  groups: { state: PullState | 'commits' | 'none'; sessions: string[] }[];
}

export type CheckState = 'passed' | 'running' | 'failed';
export interface Check { name: string; state: CheckState; url?: string | null }

/** A session behind a commit, with its last point there. */
export interface SessionBehind { recorder: string; id: string; harness?: string; here: boolean; lastPoint?: number }
export interface SessionBehindBy extends SessionBehind { by?: string; startedAt?: string }
export interface ChangedFile { path: string; previous?: string; status: string; added: number; removed: number; patch?: string }
export interface ExplainedFile extends ChangedFile {
  turns: { recorder: string; session: string; turn: number }[];
  pieces: number;
  unexplained: number;
}
/** A commit as the code host names it; a pull request's list leaves some of it out. */
export interface CommitRef { sha: string; subject: string; author: string; at?: string; parents?: number; message?: string; login?: string; url?: string }
export interface CommitInList extends CommitRef {
  recorded: boolean;
  sessions: number;
  behind: SessionBehind[];
  partly: boolean;
  how?: string;
  pr?: number;
  from?: string[];
  weak?: boolean;
  newer?: boolean;
}
export interface CommitPage { page: number; per: number; pages: number; commits: CommitInList[] }
export interface CameFrom { from: string[]; how: string; weak?: boolean; pr?: number }
export interface Guide { of: string; subject: string; text: string; writer: string; problems: string[] }
/** The recorded work behind some commits, and the files they change. */
export interface Work { recorded: boolean; newer: boolean; files: ExplainedFile[]; sessions: SessionBehindBy[] }
export interface Commit extends CommitRef, Work {
  message: string;
  moreFiles: boolean;
  cameFrom?: CameFrom;
  /** What git or the host later made of it, such as a squash. */
  became?: string[];
  pull?: PullRef;
  guides: Guide[];
}
export interface Together extends Work { commits: CommitInList[] }
/** How many of some commits have a record, and how many sessions are behind them. */
export interface Counted { recorded: number; partly: boolean; sessions: number }

export interface PullInList extends PullRef, Counted {
  draft: boolean;
  url: string;
  author: string;
  into: string;
  from: string;
  at: string;
  landed?: string;
  count: number;
  checks?: CheckState;
}
export interface PullPage { state: PullState; page: number; per: number; pages: number; counts: Record<PullState, number>; pulls: PullInList[] }
export interface PullIntent {
  text: string;
  head: string | null;
  by: string;
  at: string;
  /** How many commits came after `head`; null: the pull request no longer has it. */
  after: number | null;
}
export interface Pull extends PullRef, Together {
  draft: boolean;
  url: string;
  author: string;
  into: string;
  from: string;
  at: string;
  landed?: string;
  count: number;
  reviewers: string[];
  body: string;
  added: number;
  removed: number;
  moreFiles: boolean;
  checks?: Check[];
}
export interface PullWithIntent extends Pull { intent: PullIntent | null; mayAcceptIntent: boolean }

export interface BranchRef { name: string; sha: string; subject: string; author: string; at?: string }
export interface BranchPull extends PullRef { draft: boolean }
export interface BranchInList extends BranchRef, Counted { ahead?: number; behind?: number; pull?: BranchPull }
export interface BranchPage { main?: string; page: number; per: number; pages: number; total: number; branches: BranchInList[] }
export interface Branch extends BranchRef, Together { main: string; ahead: number; behind: number; moreFiles: boolean; pull?: BranchPull }

/** The levels search goes through, from the whole to the smallest piece. */
export type Level = 'pull' | 'commit' | 'session' | 'turn' | 'change';
/** One result, at any level. `ref` names it: ask for its links with it, or look inside it. */
export interface Found {
  /** A decision stands beside the levels. */
  level: Level | 'decision';
  ref: string;
  title: string;
  repo?: string;
  repoName?: string;
  at?: string;
  by?: string;
  /** Where to read it: a private copy, or the one that went with commits. */
  open?: { owner: string; id: string } | { repo: string; recorder: string; id: string };
  /** `false`: a commit's record names it, but no copy of the session is on the server. */
  here?: false;
  /** How many matches it stands for, where the answer is at a higher level than what was found. */
  matches?: number;
  /** A pull request, or a decision. `proposal`: what was found is only proposed there, whatever holds now. */
  state?: PullState | DecisionState;
  proposal?: number;
  /** A commit: whether Wisdom recorded how it was made, what it turned into, and its changes no recorded step made; `turn`: where the session it was reached from stood then; of a change, the turn it was made in. */
  recorded?: boolean;
  became?: string[];
  unrecorded?: { path: string; pieces: number }[];
  turn?: number;
  /** A session: how many turns, and its last point in the commit it was reached from. */
  turns?: number;
  upTo?: number;
  /** A turn: its calls that failed. */
  failed?: { position: string; name: string; command?: string }[];
  /** A change of one file. */
  path?: string;
  operation?: string;
  added?: number;
  removed?: number;
  /** A command that brought it in, such as `merge`: work done elsewhere, not written in this session. */
  git?: string;
  /** Found by words: where they stand in it, those neither it nor what it holds has, and the best matches it holds. */
  snippet?: Snippet;
  without?: string[];
  inside?: Found[];
}
/** `total` may be more than are listed. */
/** The words where they stand: `marks` are the places of what matched, from and up to. */
export interface Snippet { where: string; text: string; marks: [number, number][] }
export interface FoundList { total: number; items: Found[] }
/**
 * What one thing leads to. A commit's `earlier` and `later` are what it was made from and what became of
 * it; a turn's are the turns beside it; a change's are other changes of the same file, nearest first; a
 * decision's are what it replaced and what replaced it, and it goes up to the pull requests that carry it out.
 * `silent`: why the code host did not say which pull request.
 */
export interface Links { item: Found; up: FoundList; down: FoundList; earlier: FoundList; later: FoundList; silent?: string }
/** `level`: missing when results are of any level, as words find them, best first. `nowhere`: words nothing the person may read has. */
export interface SearchPage { level?: Level | 'decision'; nowhere?: string[]; page: number; per: number; pages: number; total: number; items: Found[]; silent?: string }

/**
 * Where a point of a decision comes from: a turn, by the id its session was recorded under; an answer
 * given while the decision was reviewed; or, for one brought in from elsewhere, what it said of itself.
 */
export type DecisionSource = { session: string; turn: number } | { proposal: number } | { note: string };
/** One thing a decision says. Its number stays while it is changed, and is never given to another. `sources`: empty only where it was brought in without any. */
export interface DecisionPoint { id: number; text: string; why?: string; sources: DecisionSource[] }
/** `to`: a decision (`D-4`), or for `carried-out-by` a pull request (`#12`). */
export interface DecisionLink { type: 'replaces' | 'relies-on' | 'conflicts-with' | 'carried-out-by'; to: string }
/** What a decision says: the question it answers, and the answer in points. */
export interface DecisionText { title: string; points: DecisionPoint[]; turnedDown?: string[]; alsoKnownAs?: string[]; links: DecisionLink[] }
/** What a text changes in the version before it: points by number, and decisions it replaces, or no longer does. */
export interface DecisionDifference { title?: true; added: number[]; changed: number[]; removed: number[]; replaces?: string[]; restores?: string[] }
export interface DecisionVersion extends DecisionText {
  n: number;
  /** The proposal it came from, or the import. */
  proposal?: number;
  import?: string;
  by: string;
  approvedBy: string;
  at: string;
  /** How many questions had no answer when it was approved. */
  unanswered?: number;
  /** The pull request it was approved with: `approvedBy` approved the code. */
  pull?: number;
  difference: DecisionDifference;
}
/** What the proposer said of a decision close to theirs, at the version they read. `why`: in their words, such as where the two disagree. */
export interface Considered { decision: number; version: number; as: 'replaces' | 'relies-on' | 'conflicts-with' | 'unrelated'; why?: string }
/** `base`: the version it was written on; 0 for a new decision. `changed`: what changed since that one was decided. */
export interface DecisionDraft extends DecisionText { base: number; at: string; considered: Considered[]; changed?: string }
export interface DecisionQuestion { id: string; by: string; at: string; text: string; answer?: { by: string; at: string; text: string } }
export type ProposalState = 'open' | 'approved' | 'turned-down' | 'taken-back';
/** A change someone asks for: each draft in full, the last one being what is approved. */
export interface DecisionProposal {
  number: number;
  state: ProposalState;
  by: string;
  at: string;
  drafts: DecisionDraft[];
  questions: DecisionQuestion[];
  ended?: { by: string; at: string; reason?: string };
  /** Pull requests it goes with that are over and did not approve it: why, to read after "Pull request #12". `draft`: the last one then. */
  unmoved?: { pull: number; state: 'merged' | 'closed'; draft: number; why: string }[];
  /** What its last draft changes. */
  difference: DecisionDifference;
}
/** `proposed`: not approved yet; `never`: nothing was approved and nothing is open. */
export type DecisionState = 'proposed' | 'current' | 'replaced' | 'never';
/** D-<number>: its versions, the last being what holds, and every proposal there was. */
export interface Decision {
  number: number;
  folder: string;
  state: DecisionState;
  /** The decision that replaced it: `D-9`. */
  replacedBy?: string;
  /** May the person asking approve and turn down here? */
  mayApprove: boolean;
  /** What other decisions say of this one. */
  linkedFrom: LinkedFrom[];
  versions: DecisionVersion[];
  proposals: DecisionProposal[];
  /** When it is opened: the turns it cites, as far as the person asking can open them. Of the others nothing is said, not even why. */
  turns?: CitedTurn[];
}
/** `proposal`: only proposed there, not approved. */
export interface LinkedFrom { type: Exclude<DecisionLink['type'], 'carried-out-by'>; from: string; title: string; proposal?: number }
/** A source, as it is now: who asked what, when, and where to read it. */
export interface CitedTurn { session: string; turn: number; request: string; at?: string; by?: string; open: NonNullable<Found['open']> }
/** An open proposal among a list of decisions; `title` and `base`: those of its last draft. `pulls`: pull requests it goes with, whose approval by an owner approves it when they merge. */
export interface OpenProposal extends Pick<DecisionProposal, 'number' | 'by' | 'at' | 'difference'> { title: string; pulls?: number[]; base: number; drafts: number; questions: number; unanswered: number }
/** A proposal among a list that was turned down or taken back. */
export interface EndedProposal { number: number; by: string; at: string; state: 'turned-down' | 'taken-back'; title: string }
/** One of a list: what holds now, if anything was approved, what is open, and what came to nothing. */
export interface DecisionInList extends Pick<Decision, 'number' | 'folder' | 'state' | 'replacedBy' | 'mayApprove'> { version?: DecisionVersion; open: OpenProposal[]; ended: EndedProposal[] }
/** `mark`: sent back with the same question, it says whether anything changed since. `last`: the last number given to a decision, so one above it is unknown here and not deleted. */
export type DecisionList = { mark: string; unchanged: true } | { mark: string; last: number; decisions: DecisionInList[] };
/** What became of each of several proposals approved at once. */
export type ApprovedOne = { proposal: number } & ({ decision: number; version: number } | { error: string; detail?: Record<string, unknown> });
/** `restores`: the decisions it had replaced, which hold again. */
export interface DeletedDecision { deleted: string; restores: string[] }
/** Every decision of a project, as the server keeps them. */
export interface DecisionExport { folders: DecisionFolders; decisions: unknown[] }
export type ImportState = 'open' | 'approving' | 'approved';
export interface ImportInList { id: string; state: ImportState; by: string; at: string; draft: number; decisions: number; mayApprove: boolean }
/** One decision of an import. `already`: it is here word for word, and is not made again. `close`: decisions here (`to`) near it, and the one of the import (`item`, from 1) where each is the other's closest, with the points that are. */
export interface ImportedDecision extends DecisionText { folder: string; already?: string; close: { to?: string; item?: number; title: string; points: number[] }[] }
/** What a team has decided already, brought in at once. Once approved, `made` names the decisions, and the texts are only there. */
export interface DecisionImport {
  id: string;
  state: ImportState;
  by: string;
  at: string;
  draft: number;
  mayApprove: boolean;
  decisions: ImportedDecision[];
  leftOut: { text: string; why: string }[];
  approved?: { by: string; at: string };
  made?: string[];
  /** When it is opened: the turns it cites, as in a decision. */
  turns?: CitedTurn[];
}
/** What waits for the person asking in one project (`Me.decisionsWaiting` counts it). `version`: the one that holds, 0 for none; a proposal written on an earlier one needs a new draft first. Without `mayApprove`, it is their own, with a question to answer. */
export interface DecisionsWaiting {
  repo: string;
  repoName: string;
  proposals: (OpenProposal & { decision: number; folder: string; version: number; mayApprove: boolean })[];
  imports: ImportInList[];
}
/** A folder nobody could approve in. */
export interface UnownedFolder { repo: string; repoName: string; folder: string }
/** `proposal`: the number of the one just sent. `split`: it has so many points that it may be several decisions. */
export interface ProposedDecision extends Decision {
  proposal: number;
  split?: true;
  /** Owners who cannot open a turn this draft cites: share it with them, or they approve unseen. */
  ownersCannotOpen?: { owner: string; turns: { session: string; turn: number }[] }[];
}
/**
 * Why a proposal was refused for the sessions it cites, each with the last turn cited. `missing`:
 * not here, or not theirs to read; `toOpen`: named in `open`, they are opened with the proposal;
 * `secrets`: pushed with possible secrets kept; `others`: only their owner can open them.
 */
export interface CitedSessions {
  missing?: { session: string; turn: number }[];
  toOpen?: { session: string; turn: number; name: string }[];
  secrets?: { session: string; turn: number; name: string }[];
  others?: { session: string; turn: number; name: string; owner: string }[];
}
/** A current decision close to a proposal, which has to say what it is to it. */
export interface CloseDecision { number: number; version: number; title: string; points: Pick<DecisionPoint, 'id' | 'text'>[] }
/** What would stand in the way of a proposal, found without sending it: decisions close to it that it says nothing of yet, and sessions that would be opened. */
export interface ProposalCheck { close: CloseDecision[]; sessions?: CitedSessions }
/** The folders of a project's decisions and who approves in each; '' is the top, whose owners count where a folder has none. */
export type DecisionFolders = Record<string, string[]>;

/** What the team's store moves: items by `<kind>:<id>`, and git objects, their bytes in base64. */
export interface TeamItems { items: Record<string, string> }
export interface SentObject { name: string; type: string; bytes: string }
