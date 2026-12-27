// A share file up to one of its turns, with nothing of what came after: not hidden, not there.
// Later work can sit in more places than the records, so each is cut: the payloads only later records
// name, the agent's own transcript after the last byte a kept record points at, the files of subagents
// that went on later, when and how the session ended, where the sender's redactions were, and what the
// harness's own helpers wrote in the last turn kept: one of them suggests the next request, which the
// person may have sent word for word. What is kept is as it was, line for line. Read from Wisdom's share format 1 (share-file.ts).
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import type { LogRecord } from './wisdom-formats.d.ts';

const TRANSCRIPT = 'native-session.jsonl';
interface Line { kind?: string; record?: LogRecord & { sourceOffset?: number; sourceLength?: number; childAgentId?: string; internalAgent?: boolean }; manifest?: Record<string, unknown>; path?: string; encoding?: string; content?: string; [more: string]: unknown }
const isTurn = (l: Line) => l.kind === 'record' && l.record?.type === 'input' && !l.record.agentId;
/** The turn a place such as "t14 · Bash output" is in; places before any turn go with the first. */
const turnIn = (place: string) => Number(/^t(\d+)/.exec(place)?.[1] ?? 0);

/** The same bytes when `turn` is the last one. */
export function upToTurn(bytes: Uint8Array, turn: number): Uint8Array {
  const text = zlib.gunzipSync(bytes).toString('utf8').split('\n').filter(Boolean), lines: Line[] = text.map(l => JSON.parse(l));
  let turns = 0;
  const late = new Set<Line>();
  for (const l of lines) if (l.kind === 'record') { if (isTurn(l)) turns++; if (turns > turn || (turns === turn && l.record?.internalAgent)) late.add(l); }
  if (!Number.isInteger(turn) || turn < 1 || turn > turns) throw new Error(`that session has ${turns} turn${turns === 1 ? '' : 's'}: say one of them`);
  if (turn === turns) return bytes;

  const kept = lines.filter(l => l.kind === 'record' && !late.has(l)).map(l => l.record!), after = [...late].map(l => l.record!);
  const payloads = new Set(kept.flatMap(r => [r.dataRef, r.patchRef]).filter(Boolean).map(ref => `payloads/${ref}`));
  const agents = (records: typeof kept) => new Set(records.flatMap(r => [r.agentId, r.childAgentId]).filter(Boolean));
  const [before, later] = [agents(kept), agents(after)];
  const end = Math.max(0, ...kept.map(r => (r.sourceOffset ?? 0) + (r.sourceLength ?? 0)));
  const keeps = (path: string) => {
    if (path.startsWith('payloads/')) return payloads.has(path);
    const agent = /^subagents\/agent-(.+)\.jsonl$/.exec(path)?.[1];
    return path === TRANSCRIPT ? end > 0 : !!agent && before.has(agent) && !later.has(agent);
  };
  const paths = new Set(kept.map(r => r.path).filter(Boolean));

  const out: string[] = [];
  lines.forEach((l, i) => {
    if (l.kind === 'wisdom-share') {
      const head = { ...l } as Line & { redactions?: { places?: string[] }[]; patchesEdited?: { path?: string }[] };
      if (head.redactions) head.redactions = head.redactions.map(r => ({ ...r, places: (r.places ?? []).filter(p => turnIn(p) <= turn) })).filter(r => r.places.length);
      if (head.patchesEdited) head.patchesEdited = head.patchesEdited.filter(p => paths.has(p.path));
      out.push(JSON.stringify(head));
    } else if (l.kind === 'session') {
      const { endedAt, endReason, ...manifest } = l.manifest ?? {};
      out.push(JSON.stringify({ ...l, manifest: { ...manifest, status: 'closed' } }));
    } else if (l.kind === 'end') out.push(JSON.stringify({ ...l, lines: out.length }));
    else if (l.kind === 'file') {
      if (!keeps(l.path!)) return;
      if (l.path !== TRANSCRIPT) { out.push(text[i]); return; }
      const whole = Buffer.from(l.content!, l.encoding === 'base64' ? 'base64' : 'utf8').subarray(0, end);
      out.push(JSON.stringify({ ...l, sha256: createHash('sha256').update(whole).digest('hex'), content: whole.toString(l.encoding === 'base64' ? 'base64' : 'utf8') }));
    } else if (l.kind === 'record' && !late.has(l)) out.push(text[i]);  // a kind of line this server does not know stays out: it could hold anything
  });
  return zlib.gzipSync(out.join('\n') + '\n');
}
