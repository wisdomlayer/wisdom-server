// Decisions from the command line: read them, propose, discuss and approve. The server holds
// what is official and checks everything; here a decision is only shown, and written as a file to edit.
import fs from 'node:fs';
import type { ApprovedOne, CitedTurn, Connections, Considered, Decision, DecisionDraft, DecisionFolders, DecisionInList, DecisionList, DecisionPoint, DecisionProposal, DecisionSource, DecisionImport, DecisionVersion, DeletedDecision, ImportInList, Me, ProposalCheck, ProposedDecision, CloseDecision } from '../server/src/api.d.ts';
import { ServerError } from './client.ts';
import { notAgreed, withSessions } from './cited-sessions.ts';
import type { Call, Values } from './command.ts';
import { project } from './commits.ts';
import { printStatus, printSync, restore, type Place } from './decision-folder.ts';
import { approveImport, IMPORT_ID, sendImport, showImport, writeImport } from './decision-import.ts';
import { readDecision, shortIds, TEMPLATE, wholeId, writeDecision, type DecisionFile } from './decision-file.ts';

export const DECISION_HELP = `  Decisions: what the team has decided, as versions. A proposal holds only once an owner approves it.
  Each takes [--repo <owner>/<name>] and, where it reads, [--json]
  decisions [--state current|proposed|replaced|all] [--folder <name>]
                                          The project's decisions (current: what holds now)
  decisions --by <name>                   What they proposed: what holds now, what is
                                          open, and what came to nothing
  decisions --waiting [--all]             Proposals for you to approve, and questions for you to
                                          answer (--all: in every project)
  decisions sync                          Bring the decisions folder up to date: the team file's
                                          decisions: <path>. A pull does it too, and each of these
                                          commands. What you edited there is never written over
  decisions status                        What in the folder is edited, a draft, proposed or old
  decisions restore <D-3> [--yes]         Throw away your edit: back to what holds
  decision <D-3 | P-7>                    A decision, or a proposal and what it changes, with
                                          sources, questions and history (D-3@1: its version 1;
                                          P-7@1: draft 1)
  decision draft [<D-3 | P-7>] [<path>]   A file to edit: empty, or with what that says now
                                          (no path: print it)
  decision propose <file> [--replaces D-2@1] [--relies-on D-5@1] [--conflicts-with D-8@2]
                                          [--unrelated D-9@3,D-4@1]
                                          Send it: a new decision, a change to one, or, once sent,
                                          the next draft. Refused until you say what each decision
                                          close to it is to yours, at the version you read. With
                                          why: --conflicts-with "D-8@2=point 1 says the opposite"
                                          --check: sends nothing, and says which decisions are
                                          close and which sessions would be opened
                                          The sessions it cites go with it, each up to the last
                                          turn cited, for everyone who can read the project. It
                                          asks first (--open 74387cab/t5: the yes, said before)
  decision ask <P-7> <question>           Ask its proposer (or --file <path|->)
  decision answer <P-7> <q1> <answer>     Answer a question on your proposal (or --file <path|->)
  decision approve <P-7@2>...             Approve the drafts you read; owners of the folder
  decision turn-down <P-7> <reason>       Turn it down; owners of the folder (or --file <path|->)
  decision take-back <P-7>                Take back your own
  decision import <file>                  Bring in what the team has decided already, all in one file
                                          (the wisdom-decisions skill writes it); an Admin. Then
                                          decision <i-...> reads it, decision approve <i-...@1>
                                          approves it whole, and draft and take-back take it too
  decision move <D-3> --to <folder>       To another folder; an owner of both
  decision delete <D-3> [--yes]           Delete it, history and all; Admins
  decision folders                        The folders, and who approves in each
  decision folder <name> --owners <name>[,<name>] | --none
                                          Make a folder or name its owners (top: those of all the
                                          rest), or take an empty one off; Admins`;

type DecisionCall = Call;
type Ref = { kind: 'D' | 'P'; number: number; at?: number };
const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
const day = (at: string) => at.slice(0, 10);
const last = <T>(list: T[]): T => list.at(-1)!;
const folderName = (folder: string) => folder || 'top';
const listed = (value: string | undefined) => String(value ?? '').split(',').map(s => s.trim()).filter(Boolean);
const RELATIONS = ['replaces', 'relies-on', 'conflicts-with', 'unrelated'] as const;

/** D-3, P-7, or with the version or draft meant: D-3@1, P-7@2. */
function refOf(typed: string | undefined, kinds: string, use: string): Ref {
  const m = /^([DP])-([1-9]\d{0,8})(?:@([1-9]\d{0,8}))?$/i.exec(typed ?? ''), kind = m?.[1].toUpperCase() as Ref['kind'];
  if (!m || !kinds.includes(kind)) throw new Error(`Use: wisdom server decision ${use}${typed ? `. ${typed} is not ${kinds === 'P' ? 'a proposal, such as P-7' : kinds === 'D' ? 'a decision, such as D-3' : 'a decision or a proposal, such as D-3 or P-7'}` : ''}`);
  return { kind, number: Number(m[2]), ...(m[3] ? { at: Number(m[3]) } : {}) };
}
const base = async ({ values, server, here }: Pick<Call, 'values' | 'server' | 'here'>) => `/v1/repos/${encodeURIComponent(await project(server, values.repo, here))}`;
const repoAt = (at: string) => decodeURIComponent(at.split('/').at(-1)!);
const pathOf = ({ kind, number }: Ref) => `/${kind === 'D' ? 'decisions' : 'proposals'}/${number}`;
const cites = (d: Decision): string[] => [...d.versions, ...d.proposals.flatMap(p => p.drafts)].flatMap(x => x.points.flatMap(p => p.sources.flatMap(s => 'session' in s ? s.session : [])));
const proposalIn = (d: Decision, number: number): DecisionProposal => d.proposals.find(p => p.number === number)!;
const unanswered = (p: DecisionProposal) => p.questions.filter(q => !q.answer).length;
const ownersOf = (folders: DecisionFolders, folder: string) => folders[folder]?.length ? folders[folder] : folders[''] ?? [];

/* What a decision looks like, printed. */

/** The questions that other decisions answer, by D-3. */
type Named = Record<string, string | undefined>;
const titled = (to: string, named: Named) => `${to}${named[to] ? `  ${named[to]}` : ''}`;
const namesIn = (list: DecisionInList[]): Named => Object.fromEntries(list.map(d => [`D-${d.number}`, d.version?.title ?? d.open[0]?.title]));

const under = (text: string, by: string) => text.replace(/\n/g, `\n${by}`);
function sourceLines(sources: DecisionSource[], d: Decision): string[] {
  const short = shortIds(cites(d)), of = (s: { session: string; turn: number }): CitedTurn | undefined => d.turns?.find(t => t.session === s.session && t.turn === s.turn);
  return sources.length ? sources.map(s => {
    if ('proposal' in s) return `From: the questions on P-${s.proposal}`;
    if ('note' in s) return `From: ${s.note} (not linked to a turn)`;
    const turn = of(s), request = turn && (turn.request.length > 100 ? `${turn.request.slice(0, 99)}…` : turn.request);
    return `From: ${short(s.session)}/t${s.turn}${turn ? `  ${[turn.by, turn.at && day(turn.at)].filter(Boolean).join(', ')}: "${request}"` : '  (you cannot open it)'}`;
  }) : ['From: no source recorded'];
}
const pointText = (p: DecisionPoint, d: Decision, mark = '') => [`${mark}(${p.id}) ${under(p.text, '      ')}`, `      Why: ${p.why ? under(p.why, '      ') : 'no reason recorded'}`, ...sourceLines(p.sources, d).map(l => `      ${l}`)].join('\n');
function otherText(text: DecisionVersion | DecisionDraft, named: Named): string[] {
  const said = [...(text.turnedDown ?? []).map(t => `Turned down: ${under(t, '  ')}`), ...(text.alsoKnownAs?.length ? [`Also known as: ${text.alsoKnownAs.join(', ')}`] : []), ...text.links.map(l => `${l.type.replaceAll('-', ' ').replace(/^./, c => c.toUpperCase())}: ${titled(l.to, named)}`)];
  return said.length ? ['', ...said] : [];
}
/** What a version or a draft changes: "point 1 changed, point 3 added". */
function changes({ title, added, changed, removed, replaces, restores }: DecisionVersion['difference']): string {
  const points = (list: number[], what: string) => list.length ? `point${list.length > 1 ? 's' : ''} ${list.join(', ')} ${what}` : '';
  return [title && 'the question changed', points(changed, 'changed'), points(added, 'added'), points(removed, 'removed'), replaces && `replaces ${replaces.join(', ')}`, restores && `no longer replaces ${restores.join(', ')}`].filter(Boolean).join('; ') || 'points as they were';
}
const HOW = { approved: 'approved', 'turned-down': 'turned down', 'taken-back': 'taken back', open: 'open' };

function showDecision(d: Decision, named: Named, at?: number): string {
  if (!d.versions.length) return `D-${d.number}  ${d.state === 'proposed' ? 'is only proposed: nothing is decided yet.' : 'was never approved.'}\n${d.proposals.map(p => `  P-${p.number}  ${HOW[p.state]}, by ${p.by}: ${last(p.drafts).title}`).join('\n')}\nRead it: wisdom server decision P-${last(d.proposals).number}`;
  const v = at ? d.versions[at - 1] : last(d.versions);
  if (!v) throw new Error(`D-${d.number} has no version ${at}: it is at version ${d.versions.length}.`);
  const holds = v.n === d.versions.length, open = d.proposals.filter(p => p.state === 'open');
  return [
    `D-${d.number}  ${v.title}`,
    `${!holds ? `version ${v.n}, an earlier one: version ${d.versions.length} came after` : d.replacedBy ? `REPLACED by ${d.replacedBy}: it no longer holds. Version ${v.n}` : `current, version ${v.n}`} · folder ${folderName(d.folder)} · by ${v.by}, approved by ${v.approvedBy === v.by ? 'its proposer' : v.approvedBy}${v.pull ? ` with pull request #${v.pull}` : ''}, ${day(v.at)}${v.unanswered ? ` · ${plural(v.unanswered, 'question')} had no answer` : ''}`,
    '', ...v.points.map(p => pointText(p, d)), ...otherText(v, named),
    ...(d.linkedFrom.length ? ['', ...d.linkedFrom.map(l => `${l.from} ${l.type === 'replaces' ? 'replaces' : l.type === 'relies-on' ? 'relies on' : 'conflicts with'} this${l.proposal ? `, only proposed in P-${l.proposal}` : ''}: ${l.title}`)] : []),
    ...(open.length ? ['', 'Proposed, not decided', ...open.map(p => `  P-${p.number}  by ${p.by}, ${day(p.at)}: ${changes(p.difference)}${unanswered(p) ? ` · ${plural(unanswered(p), 'question')} without an answer` : ''}`)] : []),
    '', 'History', ...d.versions.toReversed().map(x => `  version ${x.n}  ${day(x.at)}  ${x.by}, approved by ${x.approvedBy}${x.pull ? ` with #${x.pull}` : ''}${x.proposal ? `, P-${x.proposal}` : x.import ? ', brought in from elsewhere' : ''}${x.n > 1 ? `: ${changes(x.difference)}` : ''}`),
    ...d.proposals.filter(p => p.state === 'turned-down' || p.state === 'taken-back').map(p => `  P-${p.number}  ${HOW[p.state]} by ${p.ended!.by}, ${day(p.ended!.at)}${p.ended!.reason ? `: ${under(p.ended!.reason, '    ')}` : ''}`),
    ...(d.turns?.length ? ['', 'Open a source whole: wisdom server links <session>/t<turn>'] : []),
  ].join('\n');
}

function showProposal(d: Decision, number: number, me: string, named: Named, at?: number): string {
  const p = proposalIn(d, number), n = at ?? p.drafts.length, draft = p.drafts[n - 1];
  if (!draft) throw new Error(`P-${number} has no draft ${n}: it is at draft ${p.drafts.length}.`);
  // What its last draft changes is known; an earlier one is shown as it was.
  const latest = n === p.drafts.length, before = d.versions[draft.base - 1], { added, changed, removed, replaces, title } = p.difference, was = new Map((before?.points ?? []).map(x => [x.id, x]));
  const marked = (x: DecisionPoint) => {
    if (!latest || !before) return pointText(x, d);
    const old = changed.includes(x.id) ? was.get(x.id) : undefined;
    return `${pointText(x, d, added.includes(x.id) ? 'NEW      ' : old ? 'CHANGED  ' : 'as it is ')}${old ? `\n      Before: ${old.text === x.text ? 'the same words, with another reason or source' : under(old.text, '      ')}` : ''}`;
  };
  const open = p.state === 'open', now = d.versions.length;
  return [
    `P-${number}  ${draft.title}`,
    `${open ? 'proposed, not decided' : `${HOW[p.state]} by ${p.ended!.by}, ${day(p.ended!.at)}${p.ended!.reason ? `: ${under(p.ended!.reason, '  ')}` : ''}`} · draft ${n} of ${p.drafts.length} · by ${p.by}, ${day(draft.at)} · folder ${folderName(d.folder)}`,
    before ? `Changes D-${d.number}, written on its version ${draft.base}${latest ? `: ${changes(p.difference)}` : ''}` : `A new decision, D-${d.number}`,
    ...(latest && title && before ? [`The question was: ${before.title}`] : []),
    ...(latest && replaces ? [`WARNING: once approved, ${replaces.map(r => `${r}${named[r] ? ` ("${named[r]}")` : ''}`).join(' and ')} no longer hold${replaces.length > 1 ? '' : 's'}. Read the other side: ${replaces.map(r => `wisdom server decision ${r}`).join('; ')}`] : []),
    ...(open && now > draft.base ? [`WARNING: D-${d.number} is at version ${now} now. This cannot be approved until ${p.by} sends a draft written on that. Since then: ${d.versions.slice(draft.base).map(v => `version ${v.n}, ${changes(v.difference)}`).join('; ')}.`] : []),
    ...(open ? (p.unmoved ?? []).filter(u => u.draft === p.drafts.length).map(u => `Pull request #${u.pull} ${u.why}, so this waits for an owner.`) : []),
    ...(before || replaces ? [`What changed since: ${!draft.changed ? 'not said' : draft.changed.startsWith('- ') ? `\n  ${under(draft.changed, '  ')}` : under(draft.changed, '  ')}`] : []),
    '', ...draft.points.map(marked), ...(latest ? removed.map(id => `REMOVED  (${id}) ${under(was.get(id)?.text ?? '', '      ')}`) : []), ...otherText(draft, named),
    '', `Close decisions looked at:${draft.considered.length ? '' : ' none'}`, ...draft.considered.map(c => `  ${c.as.padEnd(14)}  D-${c.decision}@${c.version}${named[`D-${c.decision}`] ? `  ${named[`D-${c.decision}`]}` : ''}${c.why ? `\n                  ${under(c.why, '                  ')}` : ''}`),
    ...(p.questions.length ? ['', 'Questions', ...p.questions.flatMap(q => [`  ${q.id}  ${q.by}: ${under(q.text, '      ')}`, `      ${q.answer ? `${q.answer.by}: ${under(q.answer.text, '      ')}` : 'no answer yet'}`])] : []),
    ...(d.turns?.length ? ['', 'Open a source whole: wisdom server links <session>/t<turn>'] : []),
    ...(open && latest && d.mayApprove && now > draft.base ? ['', `You may turn it down: wisdom server decision turn-down P-${number} "<reason>"   or ask ${p.by} for a new draft: wisdom server decision ask P-${number} "<question>"`] : []),
    ...(open && latest && d.mayApprove && now === draft.base ? ['', `You may approve it: wisdom server decision approve P-${number}@${n}   or turn it down: wisdom server decision turn-down P-${number} "<reason>"`] : []),
    ...(open && p.by === me && unanswered(p) ? ['', `Answer: wisdom server decision answer P-${number} ${p.questions.find(q => !q.answer)!.id} "<answer>"`] : []),
  ].join('\n');
}

/* Refusals that say more than a sentence. */

const saysOf = (close: CloseDecision[]) => `These are only the points with the most words in common. Read each decision whole (wisdom server decision D-${close[0].number}), then say for each what it is to yours:\n  --replaces, --relies-on, --conflicts-with or --unrelated D-${close[0].number}@${close[0].version}`;
const closeText = (close: CloseDecision[]) => close.map(c => `D-${c.number}@${c.version}  ${c.title}\n${c.points.map(p => `    (${p.id}) ${under(p.text, '        ')}`).join('\n')}`).join('\n');
/** The server's refusal, with what to do about it. */
function explained(error: unknown, proposing: boolean): unknown {
  if (!(error instanceof ServerError)) return error;
  const { close, current } = (error.detail ?? {}) as { close?: CloseDecision[]; current?: number }, said = (more: string) => Object.assign(new Error(`${error.message}\n${more}`), { cause: error });
  if (close && proposing) return said(`${closeText(close)}\nNothing was sent. ${saysOf(close)}`);
  if (close) return said(`${closeText(close)}\nNothing was approved. Its proposer says what each is to it, in a new draft.`);
  if (current && proposing) return said(`Nothing was sent. In the file, set version: ${current} once it takes in what changed.`);
  if (error.detail?.sessions) return said('Nothing was sent.');
  return error;
}

/* The commands. */

async function show(call: DecisionCall, typed: string): Promise<void> {
  const ref = refOf(typed, 'DP', '<D-3 | P-7>'), at = await base(call), d = await call.server.get<Decision>(`${at}${pathOf(ref)}`);
  if (call.values.json) { console.log(JSON.stringify(d, null, 2)); return; }
  const [me, list] = await Promise.all([call.server.get<Me>('/v1/me'), call.server.get<DecisionList>(`${at}/decisions?state=all`)]), named = namesIn('decisions' in list ? list.decisions : []);
  console.log(ref.kind === 'D' ? showDecision(d, named, ref.at) : showProposal(d, ref.number, me.name, named, ref.at));
}

/** The file of a decision as it holds, or of a proposal's draft. One that ended is a start for another. */
function fileOf(d: Decision, ref: Ref): DecisionFile {
  if (ref.kind === 'D') {
    if (!d.versions.length) throw new Error(`D-${d.number} is not approved, so there is nothing to change yet. Its last proposal: wisdom server decision draft P-${last(d.proposals).number}`);
    const v = d.versions[(ref.at ?? d.versions.length) - 1];
    if (!v) throw new Error(`D-${d.number} has no version ${ref.at}: it is at version ${d.versions.length}.`);
    return { decision: d.number, version: d.versions.length, folder: d.folder, text: textIn(v) };
  }
  const p = proposalIn(d, ref.number), draft = p.drafts[(ref.at ?? p.drafts.length) - 1];
  if (!draft) throw new Error(`P-${ref.number} has no draft ${ref.at}: it is at draft ${p.drafts.length}.`);
  const more = { folder: d.folder, ...(draft.changed ? { changed: draft.changed } : {}) };
  if (p.state === 'open') return { decision: d.number, proposal: p.number, ...(draft.base ? { version: draft.base } : {}), ...more, text: textIn(draft) };
  const now = d.versions.at(-1), known = new Set(now?.points.map(x => x.id)), text = textIn(draft);
  return { ...(now ? { decision: d.number, version: now.n } : {}), ...more, text: { ...text, points: text.points.map(({ id, ...x }) => known.has(id) ? { id, ...x } : x) } };
}
const textIn = ({ title, points, turnedDown, alsoKnownAs, links }: DecisionVersion | DecisionDraft) => ({ title, points, turnedDown, alsoKnownAs, links });

/** At the end of a draft that changes a decision, to be filled in; left empty, it says nothing. */
const CHANGED = '\n## What changed since\n';

async function draft(call: DecisionCall, args: string[]): Promise<void> {
  const named = /^[DP]-\d/i.test(args[0] ?? '') || IMPORT_ID.test(args[0] ?? ''), [path, more] = named ? args.slice(1) : args;
  if (more) throw new Error('Use: wisdom server decision draft [<D-3 | P-7>] [<path>]');
  let text = TEMPLATE;
  const id = IMPORT_ID.exec(args[0] ?? '')?.[1];
  if (id) {
    const i = await call.server.get<DecisionImport>(`${await base(call)}/decision-imports/${id}`);
    if (i.state !== 'open') throw new Error(`${id} was approved: change its decisions one by one.`);
    text = writeImport(i);
  } else if (named) { const ref = refOf(args[0], 'DP', 'draft'), d = await call.server.get<Decision>(`${await base(call)}${pathOf(ref)}`); text = writeDecision(fileOf(d, ref), cites(d)); if (ref.kind === 'D') text += CHANGED; }
  if (!path) { process.stdout.write(text); return; }
  try { fs.writeFileSync(path, text, { flag: 'wx' }); } catch (error) { throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? new Error(`${path} is there already. Nothing was written.`) : error; }
  console.log(id ? `Written: ${path}. Edit it, then: wisdom server decision import ${path}` : `Written: ${path}. Edit it, then: wisdom server decision propose ${path}\nA point keeps its number while you change it; a new one has none.`);
}

/** What the flags say of close decisions: --unrelated D-9@3,D-4@1. */
function lookedAt(values: Values): Considered[] {
  const said = RELATIONS.flatMap(as => (values[as] ?? []).flatMap(v => v.includes('=') ? [v] : listed(v)).map((typed): Considered => {
    const [, name, , reason = ''] = /^([^=]*)(=(.*))?$/s.exec(typed)!, why = reason.trim(), { number, at } = refOf(name.trim(), 'D', `propose <file> --${as} D-5@1`);
    if (!at) throw new Error(`Say which version of D-${number} you read: --${as} D-${number}@<version>`);
    if (as === 'conflicts-with' && !why) throw new Error(`Say where they disagree, for whoever approves it: --conflicts-with "D-${number}@${at}=<where>"`);
    return { decision: number, version: at, as, ...(why ? { why } : {}) };
  }));
  const twice = said.find((c, i) => said.findIndex(x => x.decision === c.decision) !== i);
  if (twice) throw new Error(`D-${twice.decision} is there twice: it is one thing to yours.`);
  return said;
}

async function propose(call: DecisionCall, [path, more]: string[]): Promise<void> {
  if (!path || more) throw new Error('Use: wisdom server decision propose <file> [--replaces | --relies-on | --conflicts-with | --unrelated D-5@1]');
  const { server, values } = call, flags = lookedAt(values);
  let file: DecisionFile;
  try { file = readDecision(call.read(path)); } catch (error) { throw new Error(`${path === '-' ? 'The draft' : path}: ${(error as Error).message}`); }
  const at = await base(call), d = file.proposal || file.decision ? await server.get<Decision>(`${at}${pathOf(file.proposal ? { kind: 'P', number: file.proposal } : { kind: 'D', number: file.decision! })}`) : undefined;
  if (d && file.decision && file.decision !== d.number) throw new Error(`P-${file.proposal} is about D-${d.number}, and the file says D-${file.decision}.`);
  const own = file.proposal ? proposalIn(d!, file.proposal) : undefined;
  if (own && own.state !== 'open') throw new Error(`P-${own.number} was ${HOW[own.state]}. To propose it anew: wisdom server decision draft P-${own.number} <path>`);
  if (d?.versions.length && !file.version) throw new Error(`Say in the file which version this was written on, between the --- lines: version: ${d.versions.length}`);

  // What was said of close decisions for the draft before counts on, unless said otherwise now or its link was taken out.
  const flagged = new Set(flags.map(c => c.decision)), has = (c: Considered) => file.text.links.some(l => l.type === c.as && l.to === `D-${c.decision}`);
  const considered = [...flags, ...(own ? last(own.drafts).considered.filter(c => !flagged.has(c.decision) && (c.as === 'unrelated' || has(c))) : [])];
  const links = file.text.links.filter(l => l.type === 'carried-out-by' || !flagged.has(Number(l.to.slice(2))));
  const ids = d ? cites(d) : [], points = file.text.points.map(p => ({ ...p, sources: p.sources.map(s => 'session' in s ? { ...s, session: wholeId(s.session, ids) } : s) }));

  const said = new Set([...d?.versions.at(-1)?.links ?? [], ...own ? last(own.drafts).links : []].filter(l => l.type === 'replaces').map(l => l.to));
  const replaces = [...new Set([...links.filter(l => l.type === 'replaces').map(l => l.to), ...flags.filter(c => c.as === 'replaces').map(c => `D-${c.decision}`)])].filter(to => !said.has(to));
  if (replaces.length && !values.check) {
    const others = await Promise.all(replaces.map(to => server.get<Decision>(`${at}/decisions/${to.slice(2)}`)));
    const names = others.map(o => { const v = o.versions.at(-1); return `D-${o.number}${v ? ` ("${v.title}", version ${v.n}, by ${v.by})` : ''}`; });
    if (!await call.sure(`Once approved, this replaces ${names.join(' and ')}, which then no longer hold${others.length > 1 ? '' : 's'}.`, values.yes)) return;
  }

  const body = { base: file.version ?? 0, ...(own || !d ? { folder: file.folder ?? '' } : file.folder ? { folder: file.folder } : {}), text: { ...file.text, links, points }, considered, ...(file.changed ? { changed: file.changed } : {}) };
  if (values.check) {
    let found: ProposalCheck;
    try { found = await server.post<ProposalCheck>(`${at}/proposals/check`, { ...(own ? { proposal: own.number } : d ? { decision: d.number } : {}), ...body }); } catch (error) { throw explained(error, true); }
    if (values.json) { console.log(JSON.stringify(found, null, 2)); return; }
    const { missing = [], toOpen = [], secrets = [], others = [] } = found.sessions ?? {}, go = notAgreed(values.open, [...missing, ...secrets, ...toOpen]);
    if (found.close.length) console.log(`Close to it, and not said yet what each is to it:\n${closeText(found.close)}\n${saysOf(found.close)}`);
    if (go.length) console.log(`These sessions would be opened to everyone who can read this project, each from its first turn up to the last one cited:\n${go.map(s => `  ${s.session} up to t${s.turn}${'name' in s ? `: ${s.name}` : ' (not on the server that far, or not yours: pushed first)'}`).join('\n')}\nOnce the person agrees: --open ${go.map(s => `${s.session}/t${s.turn}`).join(',')}`);
    for (const s of others) console.log(`${s.session} is ${s.owner}'s and not open to this project: only ${s.owner} can propose with it, or send a copy.`);
    console.log(`${found.close.length || go.length || others.length ? '' : 'Nothing stands in its way. '}Nothing was sent.`);
    return;
  }
  let sent: ProposedDecision | undefined;
  try { sent = await withSessions(call, repoAt(at), open => own ? server.putJson<ProposedDecision>(`${at}/proposals/${own.number}`, { ...body, open }) : server.post<ProposedDecision>(`${at}/proposals`, { ...(d ? { decision: d.number } : {}), ...body, open })); }
  catch (error) { throw explained(error, true); }
  if (!sent) return;
  // From now on the file is that proposal: sent again, it is its next draft and not a second one.
  const p = proposalIn(sent, sent.proposal);
  if (path !== '-') fs.writeFileSync(path, writeDecision(fileOf(sent, { kind: 'P', number: p.number }), cites(sent)));
  if (values.json) { console.log(JSON.stringify(sent, null, 2)); return; }

  const { folders } = await server.get<{ folders: DecisionFolders }>(`${at}/decision-folders`), owners = ownersOf(folders, sent.folder);
  console.log(`P-${p.number}, draft ${p.drafts.length}: ${sent.versions.length ? `a change to D-${sent.number}; its version ${sent.versions.length} holds until this is approved` : `a new decision, D-${sent.number}; it holds once approved`}.`);
  if (path !== '-') console.log(`${path} is now P-${p.number}: edit it and propose it again to send the next draft.`);
  console.log(owners.length ? `Approved by one of: ${owners.join(', ')}${sent.mayApprove ? ` (you may: wisdom server decision approve P-${p.number}@${p.drafts.length})` : ''}` : `Nobody owns the folder ${folderName(sent.folder)} yet: an Admin names who does (wisdom server decision folder).`);
  if (sent.split) console.log('It has many points. If it answers several questions, it is several decisions.');
  const short = shortIds(cites(sent));
  for (const o of sent.ownersCannotOpen ?? []) console.log(`${o.owner} cannot open ${o.turns.map(t => `${short(t.session)}/t${t.turn}`).join(', ')}. To let them read ${new Set(o.turns.map(t => t.session)).size > 1 ? 'those sessions' : 'that session'}, all of it: wisdom server share ${[...new Set(o.turns.map(t => short(t.session)))].join(' ')} --with ${o.owner}`);
}

async function approve(call: DecisionCall, typed: string[]): Promise<void> {
  if (!typed.length) throw new Error('Use: wisdom server decision approve <P-7@2>...');
  const whole = typed.map(t => IMPORT_ID.exec(t)).find(m => m);
  if (whole && typed.length > 1) throw new Error('An import is approved by itself.');
  if (whole) return approveImport(call.server, await base(call), whole[1], whole[2] ? Number(whole[2]) : undefined, call.values.json);
  const refs = typed.map(t => refOf(t, 'P', 'approve <P-7@2>...')), at = await base(call), missing = refs.find(r => !r.at);
  if (missing) { const p = proposalIn(await call.server.get<Decision>(`${at}${pathOf(missing)}`), missing.number); throw new Error(`Say which draft you read: P-${p.number}@${p.drafts.length} is the last one. Nothing was approved.`); }
  if (refs.length === 1) {
    let d: Decision;
    try { d = await call.server.post<Decision>(`${at}/proposals/${refs[0].number}/approve`, { draft: refs[0].at }); } catch (error) { throw explained(error, false); }
    if (call.values.json) { console.log(JSON.stringify(d, null, 2)); return; }
    const v = last(d.versions);
    console.log(`Approved P-${refs[0].number}: D-${d.number} is at version ${v.n}, and holds from now on.${v.difference.replaces ? ` ${v.difference.replaces.join(' and ')} no longer hold${v.difference.replaces.length > 1 ? '' : 's'}.` : ''}${v.unanswered ? ` ${plural(v.unanswered, 'question')} had no answer, and the history says so.` : ''}`);
    return;
  }
  const { proposals } = await call.server.post<{ proposals: ApprovedOne[] }>(`${at}/proposals/approve`, { proposals: refs.map(r => ({ number: r.number, draft: r.at })) });
  if (call.values.json) console.log(JSON.stringify(proposals, null, 2));
  else for (const one of proposals) console.log('error' in one ? `P-${one.proposal}: not approved. ${one.error}` : `P-${one.proposal}: approved. D-${one.decision} is at version ${one.version}.`);
  const failed = proposals.filter(one => 'error' in one).length;
  if (failed) throw new Error(`${failed} of ${proposals.length} not approved.`);
}

/** Text typed after the command, or from a file. */
function textFrom(call: DecisionCall, words: string[], use: string): string {
  if (call.values.file && words.length) throw new Error('Give the text, or --file, not both.');
  const text = call.values.file ? call.read(call.values.file) : words.join(' ');
  if (!text.trim()) throw new Error(`Use: wisdom server decision ${use}`);
  return text;
}
/** Something done to an open proposal, and a line that says so. */
async function onProposal(call: DecisionCall, typed: string, use: string, method: 'post' | 'putJson', end: string, body: unknown, says: (d: Decision, p: DecisionProposal) => string): Promise<void> {
  const ref = refOf(typed, 'P', use), d = await call.server[method]<Decision>(`${await base(call)}/proposals/${ref.number}${end}`, body);
  console.log(call.values.json ? JSON.stringify(d, null, 2) : says(d, proposalIn(d, ref.number)));
}

async function folders(call: DecisionCall, name: string | undefined, change: boolean): Promise<void> {
  const { server, values } = call, path = `${await base(call)}/decision-folders`;
  let { folders } = await server.get<{ folders: DecisionFolders }>(path);
  if (change) {
    if (!name || (values.owners === undefined) === !values.none) throw new Error('Use: wisdom server decision folder <name> --owners <name>[,<name>] | --none');
    const key = name === 'top' ? '' : name, { [key]: _, ...rest } = folders;
    if (values.none && !Object.hasOwn(folders, key)) throw new Error(`There is no folder ${name}.`);
    ({ folders } = await server.putJson<{ folders: DecisionFolders }>(path, { folders: values.none ? (key ? rest : { ...rest, '': [] }) : { ...folders, [key]: listed(values.owners) } }));
  }
  if (values.json) { console.log(JSON.stringify(folders, null, 2)); return; }
  for (const [folder, owners] of Object.entries(folders).sort(([a], [b]) => a.localeCompare(b))) console.log(`${folderName(folder)}  ${owners.join(', ') || (folder && folders['']?.length ? `${folders[''].join(', ')} (as at the top)` : 'nobody: an Admin names who approves here')}`);
}

async function remove(call: DecisionCall, typed: string): Promise<void> {
  const ref = refOf(typed, 'D', 'delete <D-3> [--yes]'), at = await base(call), d = await call.server.get<Decision>(`${at}${pathOf(ref)}`);
  const title = d.versions.at(-1)?.title ?? last(last(d.proposals).drafts).title, replaced = d.replacedBy ? [] : (d.versions.at(-1)?.links ?? []).filter(l => l.type === 'replaces').map(l => l.to);
  if (!await call.sure(`This deletes D-${d.number}, "${title}", for everyone, with its ${plural(d.versions.length, 'version')} and ${plural(d.proposals.length, 'proposal')}.${replaced.length ? ` ${replaced.join(' and ')}, which it replaced, may hold again.` : ''} To change what is decided, propose a change instead.`, call.values.yes)) return;
  const { deleted, restores } = await call.server.delete<DeletedDecision>(`${at}/decisions/${d.number}`);
  console.log(`Deleted ${deleted}.${restores.length ? ` ${restores.join(' and ')} hold${restores.length > 1 ? '' : 's'} again.` : ''}`);
}

export async function decision(call: DecisionCall): Promise<void> {
  const [what, which, ...rest] = call.args, all = call.args.slice(1);
  if (what && /^[DP]-\d/i.test(what)) return show(call, what);
  const id = IMPORT_ID.exec(what ?? '')?.[1];
  if (id) { const i = await call.server.get<DecisionImport>(`${await base(call)}/decision-imports/${id}`); console.log(call.values.json ? JSON.stringify(i, null, 2) : showImport(i)); return; }
  switch (what) {
    case 'draft': return draft(call, all);
    case 'propose': return propose(call, all);
    case 'approve': return approve(call, all);
    case 'ask': return onProposal(call, which, 'ask <P-7> <question>', 'post', '/questions', { text: textFrom(call, rest, 'ask <P-7> <question>') }, (_, p) => `Asked ${p.by}, as ${last(p.questions).id} on P-${p.number}.`);
    case 'answer': {
      const use = 'answer <P-7> <q1> <answer>', [question, ...words] = rest;
      if (!/^q\d+$/.test(question ?? '')) throw new Error(`Use: wisdom server decision ${use}`);
      return onProposal(call, which, use, 'putJson', `/questions/${question}`, { answer: textFrom(call, words, use) }, (_, p) => `Answered ${question} on P-${p.number}. If it belongs in the decision, add it as a point, with "Source: P-${p.number}", and propose the next draft.`);
    }
    case 'turn-down': return onProposal(call, which, 'turn-down <P-7> <reason>', 'post', '/turn-down', { reason: textFrom(call, rest, 'turn-down <P-7> <reason>') }, (d, p) => `Turned down P-${p.number}.${d.versions.length ? ` D-${d.number} stays at version ${d.versions.length}.` : ''}`);
    case 'import': {
      if (!which || rest.length) throw new Error('Use: wisdom server decision import <file>');
      return sendImport(call, await base(call), which);
    }
    case 'take-back': if (IMPORT_ID.test(which ?? '')) { const { dropped } = await call.server.delete<{ dropped: string }>(`${await base(call)}/decision-imports/${IMPORT_ID.exec(which)![1]}`); console.log(`Took back ${dropped}, words and all.`); return; }
      return onProposal(call, which, 'take-back <P-7>', 'post', '/take-back', {}, (d, p) => `Took back P-${p.number}.${d.versions.length ? ` D-${d.number} stays at version ${d.versions.length}.` : ''}`);
    case 'move': {
      const ref = refOf(which, 'D', 'move <D-3> --to <folder>');
      if (!call.values.to) throw new Error('Use: wisdom server decision move <D-3> --to <folder>');
      const d = await call.server.post<Decision>(`${await base(call)}/decisions/${ref.number}/move`, { folder: call.values.to === 'top' ? '' : call.values.to });
      console.log(`D-${d.number} is in the folder ${folderName(d.folder)}.`);
      return;
    }
    case 'delete': return remove(call, which);
    case 'folders': return folders(call, undefined, false);
    case 'folder': return folders(call, which, true);
    default: throw new Error(`Use: wisdom server decision <D-3 | P-7>, or decision draft|propose|ask|answer|approve|turn-down|take-back|import|move|delete|folders|folder (see wisdom server --help)`);
  }
}

function listLine(d: DecisionInList, me: string, named: Named, ended = false): string {
  const v = d.version, facts = v ? [d.state === 'replaced' ? `REPLACED by ${d.replacedBy}` : d.state, `version ${v.n}`, folderName(d.folder), `${v.by}, ${day(v.at)}`] : [d.state === 'proposed' ? 'proposed, not decided' : 'never approved', folderName(d.folder)];
  return [`D-${d.number}  ${v?.title ?? d.open.at(-1)?.title ?? d.ended.at(-1)?.title}`, `      ${facts.join(' · ')}`, ...d.open.map(p => `      P-${p.number}@${p.drafts}  by ${p.by}, ${day(p.at)}${v ? `: ${changes(p.difference)}` : ''}${v && v.n > p.base ? ` · needs a new draft: D-${d.number} is at version ${v.n} now` : ''}${p.unanswered ? ` · ${plural(p.unanswered, 'question')} without an answer${p.by === me ? ', for you' : ''}` : ''}${(p.difference.replaces ?? []).map(r => `\n          WOULD REPLACE ${titled(r, named)}`).join('')}`),
    ...(ended || (!v && !d.open.length) ? d.ended.map(p => `      P-${p.number}  by ${p.by}: ${HOW[p.state]}, ${day(p.at)}${v ? `: ${p.title}` : ''}`) : [])].join('\n');
}

/** `folder`: the decisions folder of the repository here. */
export async function decisions(call: DecisionCall, folder: () => Place | undefined): Promise<void> {
  const { server, values } = call, [what, which, more] = call.args;
  if (['sync', 'status', 'restore'].includes(what)) {
    if (values.repo || more || (what === 'restore') !== !!which) throw new Error(`Use: wisdom server decisions ${what}${what === 'restore' ? ' <D-3> [--yes]' : ''}, in the repository`);
    const place = folder();
    if (!place) throw new Error('This repository has no decisions folder. Name one in wisdom-team.yaml, for the whole team: decisions: decisions/');
    if (what === 'sync') return printSync(place);
    if (what === 'status') return printStatus(place);
    return restore(place, refOf(which, 'D', 'restore <D-3>').number, text => call.sure(text, values.yes));
  }
  if (call.args.length) throw new Error('Use: wisdom server decisions [--state <state>] [--folder <name>] [--by <name>] [--waiting]. To find some by words: wisdom server search <words> --level decision');
  if (values.waiting && (values.state || values.folder !== undefined)) throw new Error('--waiting takes no --state or --folder.');
  if (values.all && !values.waiting) throw new Error('--all goes with --waiting. For everything decided here: --state all');
  if (values.by && values.waiting) throw new Error('--by lists what someone proposed, --waiting what waits for you: use one of them.');
  const me = (await server.get<Me>('/v1/me')).name, everything = values.waiting || values.by;
  let repos: { repo: string; name: string }[];
  if (values.all) {
    repos = (await server.get<Connections>('/v1/connections')).connected.filter(r => r.reads);
    try { const repo = call.here(); if (!repos.some(r => r.repo === repo)) repos.push({ repo, name: '(here)' }); } catch {}  // one not connected to the git host
  } else repos = [{ repo: await project(server, values.repo, call.here), name: '' }];
  const query = new URLSearchParams({ state: values.state ?? (everything ? 'all' : 'current'), ...(values.folder !== undefined ? { folder: values.folder === 'top' ? '' : values.folder } : {}) });
  const found = await Promise.all(repos.map(async r => {
    const list = await server.get<DecisionList>(`/v1/repos/${encodeURIComponent(r.repo)}/decisions?${query}`), all = 'decisions' in list ? list.decisions : [];
    const mine = (d: DecisionInList) => ({ ...d, open: d.open.filter(p => d.mayApprove || (p.by === me && p.unanswered)) });
    const { imports } = values.waiting ? await server.get<{ imports: ImportInList[] }>(`/v1/repos/${encodeURIComponent(r.repo)}/decision-imports`) : { imports: [] };
    const theirs = (d: DecisionInList) => ({ ...d, open: d.open.filter(p => p.by === values.by), ended: d.ended.filter(p => p.by === values.by) });
    const shown = values.waiting ? all.map(mine).filter(d => d.open.length) : values.by ? all.map(theirs).filter(d => d.open.length || d.ended.length || d.version?.by === values.by) : all;
    return { ...r, named: namesIn(all), decisions: shown, imports: imports.filter(i => i.mayApprove) };
  }));
  if (values.json) { console.log(JSON.stringify(values.all ? found.map(({ named, ...r }) => r) : values.waiting ? { decisions: found[0].decisions, imports: found[0].imports } : found[0].decisions, null, 2)); return; }
  for (const r of found) for (const i of r.imports) console.log(`${r.name ? `${r.name}  ` : ''}${i.id}@${i.draft}  ${plural(i.decisions, 'decision')} to bring in, by ${i.by}, ${day(i.at)}${i.state === 'approving' ? ' · half approved: approve it again to finish' : ''}`);
  for (const r of found) for (const d of r.decisions) console.log(`${r.name ? `${r.name}  ` : ''}${listLine(d, me, r.named, !!values.by)}`);
  const count = found.reduce((n, r) => n + r.decisions.length + r.imports.length, 0);
  if (values.waiting) console.log(count ? `Read one: wisdom server decision ${found.flatMap(r => r.imports)[0]?.id ?? `P-${found.flatMap(r => r.decisions)[0].open[0].number}`}${values.all ? ' --repo <owner>/<name>' : ''}` : 'Nothing waits for you.');
  else if (!count && values.by) console.log(`${values.by} proposed nothing here${values.state ? ` that is ${values.state}` : ''}. Names are those of: wisdom server team`);
  else if (!count) console.log(`No decisions here${values.state && values.state !== 'all' ? ` are ${values.state}` : values.state ? '' : ' hold yet'}.${values.state ? '' : ' Also proposed or replaced: --state all'}`);
}
