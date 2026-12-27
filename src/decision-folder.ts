// The decisions folder: a copy of what holds now, one file per decision, where the team file
// says `decisions: <path>`. The server's version always wins, and a file is only written or
// taken away while it still says what some version said. Anything a person changed stays, and is told.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Decision, DecisionInList, DecisionList, DecisionText, DecisionVersion } from '../server/src/api.d.ts';
import { ServerError, type Server } from './client.ts';
import type { TeamFile } from './config.ts';
import { readDecision, wholeId, writeDecision, type DecisionFile } from './decision-file.ts';

const FORMAT = 1, LOCK_MS = 2 * 60 * 1000;

/** The folder of the repository here. `dir`: from the top, with slashes. */
export interface Place { server: Server; project: string; repo: string; dir: string }
/** What was written here last, by decision. `at`: when that version was approved, which no other shares. */
interface Entry { path: string; version: number; at: string; hash: string }
interface State { format: number; server: string; repo: string; dir: string; at?: string; mark?: string; files: Record<string, Entry> }
interface Found { path: string; hash: string; number?: number; file?: DecisionFile; wrong?: string }
export interface Left { path: string; number: number; why: string }
/** `skipped`: nothing was looked at, and why. */
export interface Synced { written: string[]; removed: string[]; left: Left[]; decisions?: number; first?: boolean; skipped?: 'tracked' | 'unchanged' }

/** Where the team file puts the folder; undefined without one. */
export function folderIn(project: string, team: TeamFile): string | undefined {
  if (!team.decisions) return undefined;
  const typed = team.decisions.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, ''), parts = typed.split('/');
  if (!typed || path.isAbsolute(typed) || /^[A-Za-z]:/.test(typed) || parts.some(p => !p || p === '.' || p === '..') || ['.git', '.wisdom'].includes(parts[0].toLowerCase())) throw new Error(`wisdom-team.yaml: decisions: is a folder inside this repository, such as decisions/. It says ${team.decisions}`);
  // A link in the repository must not lead the copies out of it.
  let there = path.join(project, ...parts);
  while (!fs.existsSync(there)) there = path.dirname(there);
  const inside = path.relative(fs.realpathSync(project), fs.realpathSync(there));
  if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) throw new Error(`wisdom-team.yaml: decisions: ${team.decisions} leads out of this repository.`);
  return typed;
}

const stateFile = (project: string) => path.join(project, '.wisdom', 'decisions.json');
function stateOf({ server, project, repo, dir }: Place): State {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(project), 'utf8')) as State;
    if (s.format === FORMAT && s.server === server.url && s.repo === repo && s.dir === dir) return s;
  } catch {}
  return { format: FORMAT, server: server.url, repo, dir, files: {} };
}
/** Whole or not at all, even if this stops in the middle. */
function writeWhole(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const beside = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(beside, text); fs.renameSync(beside, file); } finally { fs.rmSync(beside, { force: true }); }
}
/** One at a time: a pull's and a person's could otherwise write over each other. */
async function alone<T>(project: string, work: () => Promise<T>): Promise<T> {
  const lock = path.join(project, '.wisdom', 'decisions.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  for (let tries = 0; ; tries++) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_MS) { fs.rmSync(lock, { force: true }); continue; } } catch { continue; }
      if (tries >= 50) throw new Error('The decisions folder is being updated by another command. Try again in a moment.');
      await new Promise(r => setTimeout(r, 100));
    }
  }
  try { return await work(); } finally { fs.rmSync(lock, { force: true }); }
}

const hashOf = (text: string) => crypto.createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
/** The .md files of the folder and of the folders in it. Links are not followed. */
function filesIn({ project, dir }: Place): Found[] {
  const read = (at: string): Found => {
    const text = fs.readFileSync(path.join(project, at), 'utf8'), hash = hashOf(text);
    try { const file = readDecision(text); return { path: at, hash, file, ...(file.decision ? { number: file.decision } : {}) }; }
    catch (error) { const number = Number(/^decision:\s*D-([1-9]\d{0,8})\s*$/im.exec(text)?.[1]); return { path: at, hash, wrong: (error as Error).message, ...(number ? { number } : {}) }; }
  };
  const list = (at: string, deeper: boolean): Found[] => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(path.join(project, at), { withFileTypes: true }); } catch { return []; }
    return entries.flatMap(e => e.isDirectory() ? (deeper ? list(`${at}/${e.name}`, false) : []) : e.isFile() && /\.md$/i.test(e.name) && !/^readme\.md$/i.test(e.name) ? [read(`${at}/${e.name}`)] : []);
  };
  return list(dir, true);
}

const citedIn = (text: DecisionText) => text.points.flatMap(p => p.sources.flatMap(s => 'session' in s ? s.session : []));
const textIn = ({ title, points, turnedDown, alsoKnownAs, links }: DecisionText): DecisionText => ({ title, points, turnedDown, alsoKnownAs, links });
function says(file: DecisionFile, v: DecisionText): boolean {
  const ids = citedIn(v), whole = { ...file.text, points: file.text.points.map(p => ({ ...p, sources: p.sources.map(s => 'session' in s ? { ...s, session: wholeId(s.session, ids) } : s) })) };
  return writeDecision({ text: whole }, ids) === writeDecision({ text: textIn(v) }, ids);
}
const slug = (title: string) => title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60).replace(/-$/, '');
/** The copy of a decision: where it goes and what it says. */
function copyOf(dir: string, d: Pick<DecisionInList, 'number' | 'folder'>, v: DecisionVersion): { path: string; text: string } {
  if (d.folder && !/^[a-z0-9][a-z0-9-]*$/.test(d.folder)) throw new Error(`The server names a folder this version cannot write: ${JSON.stringify(d.folder)}`);
  const name = slug(v.title);
  return { path: [dir, d.folder, `D-${d.number}${name ? `-${name}` : ''}.md`].filter(Boolean).join('/'), text: writeDecision({ decision: d.number, version: v.n, folder: d.folder, text: textIn(v) }) };
}

/** Each decision asked for once, whole; undefined where the server has none of that number. */
function wholeOnes({ server, repo }: Place) {
  const asked = new Map<number, Promise<Decision | undefined>>();
  return (number: number) => {
    if (!asked.has(number)) asked.set(number, server.get<Decision>(`/v1/repos/${encodeURIComponent(repo)}/decisions/${number}`).catch(error => { if (error instanceof ServerError && error.status === 404) return undefined; throw error; }));
    return asked.get(number)!;
  };
}
/** Is there nothing of a person's in this file: is it as it was written here, or as some version says? An approved proposal is one of them. */
async function isCopy(f: Found, entry: Entry | undefined, now: DecisionVersion | undefined, whole: (number: number) => Promise<Decision | undefined>): Promise<boolean> {
  if (f.hash === entry?.hash) return true;
  if (!f.file || (f.file.changed && !f.file.proposal)) return false;
  if (now && says(f.file, now)) return true;
  const d = await whole(f.number!), v = f.file.proposal ? d?.versions.find(x => x.proposal === f.file!.proposal) : d?.versions[(f.file.version ?? 0) - 1];
  return !!v && says(f.file, v);
}

const tracked = ({ project, dir }: Place) => { try { return !!execFileSync('git', ['ls-files', '--', dir], { cwd: project, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return false; } };
const ignored = ({ project, dir }: Place) => { try { execFileSync('git', ['check-ignore', '-q', `${dir}/D-1.md`], { cwd: project, windowsHide: true, stdio: 'ignore' }); return true; } catch { return false; } };

/**
 * Brings the folder in step with the server. `quiet`: after a pull or another command, not asked for:
 * nothing is looked at if nothing changed there, and files git tracks are left alone, since changing
 * them could stop the pull that is still going on.
 */
export async function syncFolder(place: Place, { quiet = false } = {}): Promise<Synced> {
  if (quiet && tracked(place)) return { written: [], removed: [], left: [], skipped: 'tracked' };
  return alone(place.project, async () => {
    const { server, project, repo, dir } = place, state = stateOf(place), first = !state.at, whole = wholeOnes(place);
    const said = await server.get<DecisionList>(`/v1/repos/${encodeURIComponent(repo)}/decisions?${new URLSearchParams({ state: 'current', ...(quiet && state.mark ? { mark: state.mark } : {}) })}`);
    const done: Synced = { written: [], removed: [], left: [] }, save = (more: Partial<State>) => writeWhole(stateFile(project), JSON.stringify({ ...state, at: new Date().toISOString(), ...more }, null, 1));
    if ('unchanged' in said) { save({}); return { ...done, skipped: 'unchanged' }; }

    const found = filesIn(place), files: State['files'] = {}, full = (at: string) => path.join(project, at);
    const still = (f: Found) => { try { return hashOf(fs.readFileSync(full(f.path), 'utf8')) === f.hash; } catch { return false; } };
    const remove = (f: Found) => { if (!still(f)) return; fs.unlinkSync(full(f.path)); done.removed.push(f.path); const up = path.posix.dirname(f.path); if (up !== dir) try { fs.rmdirSync(full(up)); } catch {} };
    const leave = (f: { path: string }, number: number, why: string) => done.left.push({ path: f.path, number, why });
    const sorted = async (number: number, now?: DecisionVersion) => {
      const mine = found.filter(f => f.number === number), copies = await Promise.all(mine.map(f => isCopy(f, state.files[number], now, whole)));
      return { copies: mine.filter((_, i) => copies[i]), edited: mine.filter((_, i) => !copies[i]) };
    };

    for (const d of said.decisions) {
      const v = d.version!, entry = state.files[d.number], want = copyOf(dir, d, v);
      if (entry && (entry.version > v.n || (entry.version === v.n && entry.at !== v.at))) {
        files[d.number] = entry;
        leave(entry, d.number, `the server has an older or another D-${d.number}, as after a restored backup: this copy stays`);
        continue;
      }
      const { copies, edited } = await sorted(d.number, v);
      for (const f of edited) leave(f, d.number, f.wrong ?? (f.file!.proposal ? `it is your P-${f.file!.proposal}` : f.file!.version === v.n ? 'edited here' : `edited here, on version ${f.file!.version ?? '?'}; it is at version ${v.n} now`));
      const kept = edited.some(f => f.path === want.path || f.path === entry?.path);
      if (kept) { if (entry) files[d.number] = entry; continue; }
      const here = copies.find(f => f.path === want.path);
      if (!here && fs.existsSync(full(want.path))) { leave(want, d.number, 'another file has this name'); continue; }
      const hash = hashOf(want.text);
      if (here?.hash !== hash) { if (here && !still(here)) { leave(want, d.number, 'it was changed just now'); continue; } writeWhole(full(want.path), want.text); done.written.push(want.path); }
      files[d.number] = { path: want.path, version: v.n, at: v.at, hash };
      for (const f of copies) if (f !== here) remove(f);
    }

    // What no longer holds: replaced, deleted, or not here since the server is an older one.
    const holds = new Set(said.decisions.map(d => d.number));
    for (const number of new Set([...Object.keys(state.files).map(Number), ...found.flatMap(f => f.number ?? [])])) if (!holds.has(number)) {
      const d = await whole(number), entry = state.files[number];
      if (!d && number > said.last) {
        if (entry) files[number] = entry;
        for (const f of found.filter(f => f.number === number)) leave(f, number, `the server does not know D-${number} yet, as after a restored backup: this copy stays`);
        continue;
      }
      if (d && !d.versions.length) continue;  // only proposed: a draft of someone here
      const { copies, edited } = await sorted(number, d?.versions.at(-1));
      copies.forEach(remove);
      for (const f of edited) leave(f, number, d ? `D-${number} was replaced by ${d.replacedBy}, and this was edited here` : `D-${number} was deleted, and this is not as it was written here`);
    }
    save({ mark: said.mark, files });
    return { ...done, decisions: said.decisions.length, first };
  });
}

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
const lines = (left: Left[]) => left.map(l => `  ${l.path}: ${l.why}`);

export async function printSync(place: Place): Promise<void> {
  const s = await syncFolder(place), changed = [s.written.length && `${s.written.length} written`, s.removed.length && `${s.removed.length} taken away`].filter(Boolean).join(', ');
  console.log(`${place.dir}/ holds ${plural(s.decisions!, 'decision')}${changed ? `: ${changed}` : ', as before'}.`);
  if (s.left.length) console.log([`Left as ${s.left.length === 1 ? 'it is' : 'they are'}:`, ...lines(s.left), 'More: wisdom server decisions status'].join('\n'));
  if (s.first && !tracked(place) && !ignored(place)) console.log(`Git sees these files. Whether it keeps them is your choice: commit them, or add /${place.dir}/ to .gitignore. If git keeps them, a pull does not update them: run wisdom server decisions sync, then commit.`);
}

/** What in the folder is not simply a copy, and what to do about it. */
export async function printStatus(place: Place): Promise<void> {
  const state = stateOf(place), found = filesIn(place), whole = wholeOnes(place), { dir, server, repo } = place, out: string[] = [];
  const last = state.at ? `last synced ${state.at.slice(0, 16).replace('T', ' ')} UTC` : 'never synced here';
  let current: Map<number, DecisionInList>;
  try {
    const list = await server.get<DecisionList>(`/v1/repos/${encodeURIComponent(repo)}/decisions?state=current`);
    current = new Map('decisions' in list ? list.decisions.map(d => [d.number, d]) : []);
  } catch (error) {
    console.log(`${dir}/, ${last}. The files may be old.`);
    throw error;
  }
  let behind = 0;
  for (const f of found) {
    const now = f.number ? current.get(f.number) : undefined, v = now?.version, p = f.file?.proposal;
    if (f.wrong) out.push(`${f.path}\n    cannot be read as a decision: ${f.wrong}`);
    else if (!f.number) out.push(`${f.path}\n    a draft, not sent: wisdom server decision propose ${f.path}`);
    else if (await isCopy(f, state.files[f.number], v, whole)) { if (!v || !says(f.file!, v) || p) behind++; }
    else {
      const d = await whole(f.number), own = p ? d?.proposals.find(x => x.number === p) : undefined;
      if (!d) out.push(`${f.path}\n    D-${f.number} is not on the server`);
      else if (own?.state === 'open') out.push(`${f.path}\n    ${says(f.file!, own.drafts.at(-1)!) ? `P-${p}, waiting for an owner` : `P-${p}, edited since its draft ${own.drafts.length}: wisdom server decision propose ${f.path}`}`);
      else if (own) out.push(`${f.path}\n    P-${p} was ${own.state.replace('-', ' ')}${own.state === 'approved' ? ', and this was edited since' : ''}. Back to what holds: wisdom server decisions restore D-${f.number}`);
      else if (d.replacedBy) out.push(`${f.path}\n    edited here, but D-${f.number} was replaced by ${d.replacedBy}`);
      else out.push(`${f.path}\n    edited, not proposed${v && f.file!.version !== v.n ? `; written on version ${f.file!.version ?? '?'}, and it is at version ${v.n} now` : ''}: wisdom server decision propose ${f.path}\n    or back to what holds: wisdom server decisions restore D-${f.number}`);
    }
  }
  const missing = [...current.keys()].filter(n => !found.some(f => f.number === n)).length;
  console.log(`${dir}/, ${last}. ${plural(current.size, 'decision')} hold${current.size === 1 ? 's' : ''} on the server.`);
  if (missing || behind) console.log(`${[missing && `${missing} not here yet`, behind && plural(behind, 'older copy').replace('copys', 'copies')].filter(Boolean).join(', ')}: wisdom server decisions sync`);
  console.log(out.length ? `\n${out.join('\n')}` : missing || behind ? 'Nothing was edited here.' : 'Everything here is as on the server.');
}

/** Throws away what was edited in the files of one decision, and writes what holds. */
export async function restore(place: Place, number: number, sure: (what: string) => Promise<boolean>): Promise<void> {
  const d = await wholeOnes(place)(number);
  if (!d?.versions.length) throw new Error(`There is no approved D-${number} to go back to.`);
  const state = stateOf(place), mine = filesIn(place).filter(f => f.number === number), copies = await Promise.all(mine.map(f => isCopy(f, state.files[number], d.versions.at(-1), wholeOnes(place)))), edited = mine.filter((_, i) => !copies[i]);
  if (edited.length && !await sure(`This throws away what was edited in ${edited.map(f => f.path).join(' and ')}.`)) return;
  for (const f of edited) fs.rmSync(path.join(place.project, f.path), { force: true });
  const s = await syncFolder(place), at = stateOf(place).files[number]?.path;
  console.log(d.replacedBy ? `D-${number} was replaced by ${d.replacedBy}, so it has no file here now.` : `${at} is D-${number} as it holds, version ${d.versions.length}.${edited.length || s.written.length ? '' : ' It was already.'}`);
}
