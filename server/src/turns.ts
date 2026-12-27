// The turns of a pushed session, for the dashboard: what was asked, what was answered, and, opened
// one at a time, the tool calls and file changes in between. Read from the share file's
// records: a turn is an `input` record, and every later record of it carries its id as requestId.
import zlib from 'node:zlib';
import type { Turn, TurnBrief, TurnTool } from './api.d.ts';
import type { LogRecord, ShareEntry } from './wisdom-formats.d.ts';

const MAX_TEXT = 40_000;
const cut = (text: string) => text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… ${text.length - MAX_TEXT} more characters` : text;
const show = (value: unknown) => value === undefined || value === null ? undefined : cut(typeof value === 'string' ? value : JSON.stringify(value, null, 2));

/** Editors put notes such as <ide_opened_file>…</ide_opened_file> before what the person typed. */
export const withoutEditorNotes = (text: string | undefined): string => String(text ?? '').replace(/<(ide_[a-z_]+|system-reminder)>[\s\S]*?(<\/\1>|$)/g, '').trim();

/** A record's payload: each harness writes its own, so whoever reads one looks at what is there. */
type Payload = any;

/** What a tool returned: its output, without the wrapping each harness adds. */
function outputOf(payload: Payload): unknown {
  const r = payload?.response ?? payload?.output ?? payload?.error;
  if (r && typeof r === 'object' && typeof r.stdout === 'string') return [r.stdout, r.stderr].filter(Boolean).join('\n');
  return r;
}

/** When a turn was asked: a session found in the agent's own file was only read later. */
export const askedAt = (r: LogRecord): string | undefined => (r.inputBasis === 'session-file' ? r.sourceTimestamp : undefined) ?? r.observedAt;

/** The text of one line of a transcript; each harness puts it a level elsewhere. */
function textIn(line: Payload): string {
  const content = line?.message?.content ?? line?.payload?.content;
  return typeof content === 'string' ? content : Array.isArray(content) ? content.map(c => typeof c?.text === 'string' ? c.text : '').filter(Boolean).join('\n') : '';
}

/**
 * A share file's records in order, and its payloads by name: `payload` parsed, `text` as it is.
 * `replies`: what the agent last said in each turn, by the id of its request. Wisdom was told when it saw
 * the turn end; a session it only found later, or a turn that was stopped, has it in the transcript.
 */
export function readRecords(bytes: Uint8Array): { records: LogRecord[]; payload: (ref: string | undefined) => Payload; text: (ref: string | undefined) => string | undefined; replies: () => Map<string, unknown> } {
  const records: LogRecord[] = [], files = new Map<string | undefined, string | undefined>();
  let transcript = '';
  for (const line of zlib.gunzipSync(bytes).toString('utf8').split('\n')) {
    if (!line) continue;
    let entry: ShareEntry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.kind === 'record' && entry.record) records.push(entry.record);
    else if (entry.kind === 'file' && entry.encoding === 'utf8' && entry.path?.startsWith('payloads/')) files.set(entry.path.slice(9), entry.content);
    else if (entry.kind === 'file' && entry.encoding === 'utf8' && entry.path === 'native-session.jsonl') transcript = entry.content ?? '';
  }
  const payload = (ref: string | undefined): Payload => { try { return JSON.parse(files.get(ref)!); } catch { return undefined; } };
  function replies(): Map<string, unknown> {
    const out = new Map<string, unknown>(), asked = new Set(records.filter(r => r.type === 'input' && !r.agentId && r.id).map(r => r.id!));
    for (const r of records) if (r.type === 'agent_settled' && !r.agentId && asked.has(r.requestId!)) out.set(r.requestId!, payload(r.dataRef)?.lastAssistantMessage ?? r.summary);
    let raw: Buffer | undefined;
    const found = new Set<string>();
    for (const r of [...records].reverse()) {
      if (r.role !== 'assistant' || r.agentId || r.internalAgent || !asked.has(r.requestId!) || out.get(r.requestId!) || found.has(r.requestId!)) continue;
      let said = '';
      try { raw ??= Buffer.from(transcript); said = textIn(JSON.parse(raw.toString('utf8', r.sourceOffset!, r.sourceOffset! + r.sourceLength!))); } catch { said = transcript ? '' : r.summary ?? ''; }
      if (said.trim()) { found.add(r.requestId!); out.set(r.requestId!, said); }
    }
    return out;
  }
  return { records, payload, text: ref => files.get(ref), replies };
}

/**
 * Where each record stands, as Wisdom numbers it: t3, t3/c2, a1/c2 for a subagent's call, or outside any turn.
 * A commit's record cites these positions, a search finds by them, and a session's page opens at them.
 */
export function placesIn(all: LogRecord[]): { calls: Map<string, { position: string; turn?: number }>; scopeOf: (r: LogRecord) => { scope: string; turn?: number } } {
  const records = all.filter(r => !r.internalAgent), turnIds = new Map<string, number>(), agents: string[] = [], agentTurn = new Map<string, number | undefined>();
  let turns = 0;
  for (const r of records) {
    if (r.type === 'input' && !r.agentId) { turns++; if (r.id) turnIds.set(r.id, turns); }
    // Subagents are numbered as they first appear; one runs in the turn that was going on then.
    if (r.agentId && r.type !== 'usage' && !agents.includes(r.agentId)) { agents.push(r.agentId); agentTurn.set(r.agentId, turnIds.get(r.requestId!) ?? (turns || undefined)); }
  }
  // The call that started a subagent says for certain which turn it belongs to.
  for (const r of records) if (r.type === 'tool_finished' && r.childAgentId && turnIds.has(r.requestId!)) agentTurn.set(r.childAgentId, turnIds.get(r.requestId!));
  const scopeOf = (r: LogRecord): { scope: string; turn?: number } => {
    if (r.agentId && agents.includes(r.agentId)) return { scope: `a${agents.indexOf(r.agentId) + 1}`, turn: agentTurn.get(r.agentId) };
    const turn = turnIds.get(r.requestId!);
    return turn ? { scope: `t${turn}`, turn } : { scope: 'outside' };
  };
  const counts = new Map<string, number>(), calls = new Map<string, { position: string; turn?: number }>();
  for (const r of records) if (r.type === 'tool_started' && r.toolCallId && !calls.has(r.toolCallId)) {
    const { scope, turn } = scopeOf(r), n = (counts.get(scope) ?? 0) + 1;
    counts.set(scope, n);
    calls.set(r.toolCallId, { position: scope === 'outside' ? scope : `${scope}/c${n}`, turn });
  }
  return { calls, scopeOf };
}

export function readTurns(bytes: Uint8Array): Turn[] {
  const { records, payload, text, replies } = readRecords(bytes), said = replies(), places = placesIn(records);
  const turns: Turn[] = [], byId = new Map<string | undefined, Turn>(), calls = new Map<string | undefined, TurnTool>();
  for (const r of records) {
    if (r.type === 'input') {
      // What an agent asked its subagent is not a turn of the person's: Wisdom does not number it.
      if (r.agentId) { if (r.id && turns.length) byId.set(r.id, turns.at(-1)!); continue; }
      const turn: Turn = { n: turns.length + 1, at: askedAt(r), request: cut(withoutEditorNotes(payload(r.dataRef)?.text ?? r.summary)), reply: show(said.get(r.id!)), tools: [], changes: [] };
      turns.push(turn);
      if (r.id) byId.set(r.id, turn);
      continue;
    }
    const turn = byId.get(r.requestId);
    if (!turn) continue;
    if (r.type === 'tool_started') {
      const call: TurnTool = { name: r.toolName!, position: places.calls.get(r.toolCallId!)?.position, input: show(payload(r.dataRef)?.input), output: undefined, failed: false };
      calls.set(r.toolCallId, call);
      turn.tools.push(call);
    } else if (r.type === 'tool_finished') {
      const call = calls.get(r.toolCallId);
      if (call) { call.output = show(outputOf(payload(r.dataRef))); call.failed = !!r.isError; }
    } else if (r.type === 'file_change') turn.changes.push({ operation: r.operation!, path: r.path!, position: places.calls.get(r.toolCallId!)?.position ?? places.scopeOf(r).scope, patch: show(text(r.patchRef)) });
  }
  return turns;
}

/** A turn as a list shows it: its steps counted, not carried. */
export const turnBrief = ({ tools, changes, ...t }: Turn): TurnBrief => ({ ...t, tools: tools.length, failed: tools.filter(x => x.failed).length, changes: changes.length });

/** Reads a version once and keeps the last few: a version never changes (its key is its sha256). */
export function turnReader(keep = 4) {
  const held = new Map<string, Turn[]>();
  return (sha256: string, bytes: () => Uint8Array): Turn[] => {
    const turns = held.get(sha256) ?? readTurns(bytes());
    held.delete(sha256);
    held.set(sha256, turns);
    if (held.size > keep) held.delete(held.keys().next().value!);
    return turns;
  };
}
