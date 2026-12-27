// Bringing in what a team has decided already, from the command line: one file with every
// decision, each written as in decision-file.ts, and what was left out and why at its end. Once sent
// the file is that import, so sending it again is its next draft.
import fs from 'node:fs';
import type { DecisionImport, DecisionSource, ImportedDecision } from '../server/src/api.d.ts';
import { withSessions } from './cited-sessions.ts';
import type { Server } from './client.ts';
import type { Call } from './command.ts';
import { readDecision, writeDecision, type DecisionFile } from './decision-file.ts';

export const IMPORT_ID = /^(i-[0-9a-f]{8})(?:@([1-9]\d{0,8}))?$/i;
interface ImportFile { id?: string; decisions: DecisionFile[]; leftOut: { text: string; why: string }[] }

const LEFT_OUT = 'Left out';
/** Each decision starts with its own lines between two ---. */
export function readImport(raw: string): ImportFile {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/), marks = lines.flatMap((l, i) => l.trim() === '---' && !/^\s/.test(l) ? [i] : []), out: ImportFile = { decisions: [], leftOut: [] };
  if (marks.length % 2) throw new Error(`line ${marks.at(-1)! + 1}: each decision starts with two --- lines, and the folder between them`);
  const end = lines.findIndex(l => /^# +left out\s*$/i.test(l)), last = end < 0 ? lines.length : end;
  if (!marks.length || lines.slice(0, marks[0]).some(l => l.trim())) throw new Error('line 1: each decision starts with two --- lines, and the folder between them');
  for (let i = 0; i < marks.length; i += 2) {
    const from = marks[i], to = Math.min(marks[i + 2] ?? last, last), id = /^import:\s*(\S+)\s*$/.exec(lines.slice(from + 1, marks[i + 1]).join('\n').trim())?.[1];
    if (from > last) throw new Error(`line ${from + 1}: what was left out comes at the end, after every decision`);
    if (id && !i && IMPORT_ID.test(id) && lines.slice(marks[1] + 1, to).every(l => !l.trim())) { out.id = id; continue; }
    // With the lines before it, a mistake is named by its line in the whole file.
    const file = readDecision('\n'.repeat(from) + lines.slice(from, to).join('\n'));
    if (file.decision || file.proposal || file.version) throw new Error(`line ${from + 1}: a decision that is brought in has no number yet: only folder: goes here`);
    if (file.changed) throw new Error(`line ${from + 1}: a decision that is brought in has no "What changed since"`);
    out.decisions.push(file);
  }
  if (end >= 0 && lines.slice(end + 1).some(l => l.trim())) out.leftOut = readDecision('\n'.repeat(end) + lines.slice(end).join('\n')).text.points.map(p => { if (!p.why) throw new Error(`"${p.text.slice(0, 60)}" was left out: say why, on a line "  Why: ..."`); return { text: p.text, why: p.why }; });
  if (!out.decisions.length) throw new Error('There is no decision in this file.');
  return out;
}
export const writeImport = (i: DecisionImport): string => [`---\nimport: ${i.id}\n---\n`,
  ...i.decisions.map(({ folder, title, points, turnedDown, alsoKnownAs, links }) => writeDecision({ folder: folder || 'top', text: { title, points: points.map(({ id, ...p }) => p), turnedDown, alsoKnownAs, links } })),
  ...(i.leftOut.length ? [writeDecision({ text: { title: LEFT_OUT, links: [], points: i.leftOut.map(x => ({ ...x, sources: [] })) } })] : [])].join('\n');

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
const under = (text: string, by: string) => text.replace(/\n/g, `\n${by}`);
const source = (s: DecisionSource) => 'session' in s ? `${s.session.slice(0, 8)}/t${s.turn}` : 'note' in s ? s.note : `P-${s.proposal}`;
const range = (made: string[]) => made.length > 1 ? `${made[0]} to ${made.at(-1)}` : made[0];

/** The whole of it as one page, which is what its owner approves. */
export function showImport(i: DecisionImport): string {
  if (i.state === 'approved') return `Import ${i.id}, by ${i.by}, was approved by ${i.approved!.by}, ${i.approved!.at.slice(0, 10)}. ${i.made?.length ? `It made ${plural(i.made.length, 'decision')}: ${range(i.made)}.` : 'Everything in it was here already.'}`;
  const numbered = i.decisions.map((d, n) => ({ ...d, n: n + 1 })), folders = [...new Set(numbered.map(d => d.folder))], here = numbered.filter(d => d.already).length;
  const one = (d: ImportedDecision & { n: number }) => [`  ${d.n}. ${d.title}${d.already ? `   (here already as ${d.already}: not made again)` : ''}`,
    ...d.points.flatMap(p => [`      - ${under(p.text, '        ')}`, ...(p.why ? [`        Why: ${under(p.why, '        ')}`] : []), `        From: ${p.sources.map(source).join(', ') || 'no source recorded'}`]),
    ...(d.turnedDown ?? []).map(t => `      Turned down: ${under(t, '        ')}`),
    ...d.close.map(c => `      CLOSE TO ${c.to ?? `${c.item} here`}, "${c.title}": ${plural(c.points.length, 'point')} of it ${c.points.join(', ')}`)];
  return [`Import ${i.id}  ${plural(i.decisions.length, 'decision')} in ${plural(folders.length, 'folder')} · draft ${i.draft} · by ${i.by}, ${i.at.slice(0, 10)}`,
    i.state === 'approving' ? 'HALF APPROVED: the server stopped in between. Approve it again to finish.' : 'Not approved: nothing in it holds yet.', ...(here ? [`${here} of them ${here === 1 ? 'is' : 'are'} here already, word for word.`] : []),
    ...folders.flatMap(f => ['', f || 'top', ...numbered.filter(d => d.folder === f).flatMap(one)]),
    ...(i.leftOut.length ? ['', LEFT_OUT, ...i.leftOut.map(x => `  - ${under(x.text, '    ')}\n    Why: ${under(x.why, '    ')}`)] : []),
    ...(i.mayApprove ? ['', `You may approve all of it: wisdom server decision approve ${i.id}@${i.draft}`] : [])].join('\n');
}

/** `at`: the project's address. */
export async function sendImport(call: Call, at: string, path: string): Promise<void> {
  const { server, read, values: { json } } = call;
  let file: ImportFile;
  try { file = readImport(read(path)); } catch (error) { throw new Error(`${path === '-' ? 'The draft' : path}: ${(error as Error).message}`); }
  const body = { decisions: file.decisions.map(({ folder, text }) => ({ folder: folder ?? '', ...text })), leftOut: file.leftOut };
  const i = await withSessions(call, decodeURIComponent(at.split('/').at(-1)!), open => file.id ? server.putJson<DecisionImport>(`${at}/decision-imports/${file.id}`, { ...body, open }) : server.post<DecisionImport>(`${at}/decision-imports`, { ...body, open }));
  if (!i) return;
  if (path !== '-') fs.writeFileSync(path, writeImport(i));
  if (json) { console.log(JSON.stringify(i, null, 2)); return; }
  const here = i.decisions.filter(d => d.already).length, close = i.decisions.filter(d => d.close.length).length;
  console.log(`Import ${i.id}, draft ${i.draft}: ${plural(i.decisions.length, 'decision')}${here ? `, ${here} of them here already` : ''}. Nothing holds until someone who owns every folder in it approves it.`);
  if (path !== '-') console.log(`${path} is now ${i.id}: edit it and import it again to send the next draft.`);
  if (close) console.log(`${plural(close, 'decision')} ${close === 1 ? 'is' : 'are'} close to another: see whether any two are one.`);
  console.log(`Read it: wisdom server decision ${i.id}`);
}

export async function approveImport(server: Server, at: string, id: string, draft: number | undefined, json: boolean | undefined): Promise<void> {
  if (!draft) { const i = await server.get<DecisionImport>(`${at}/decision-imports/${id}`); throw new Error(`Say which draft you read: ${id}@${i.draft} is the last one. Nothing was approved.`); }
  const i = await server.post<DecisionImport>(`${at}/decision-imports/${id}/approve`, { draft });
  console.log(json ? JSON.stringify(i, null, 2) : i.made?.length ? `Approved ${i.id}: ${plural(i.made.length, 'decision')} made, ${range(i.made)}.` : `Approved ${i.id}: everything in it was here already, so nothing was made.`);
}
