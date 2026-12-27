// What search keeps of one session: its turns, the calls that failed, and the files each call changed,
// each with the position Wisdom gives it (t3, t3/c2, a1/c2, outside), so that a commit's record,
// which cites those positions, and a session lead to the same change. And, for the index, its words:
// what was asked and answered, the commands, the lines changed. Never what a tool returned.
import { oneLine } from './share-file.ts';
import { askedAt, placesIn, readRecords, withoutEditorNotes } from './turns.ts';

export interface OutlineTurn { n: number; at?: string; request: string }
/** `turn`: the one it ran in; undefined: outside any. */
export interface FailedCall { position: string; turn?: number; name: string; command?: string }
/** `git`: the command that brought it in, such as a merge: work done elsewhere, not written in this session. */
export interface OutlineChange { position: string; turn?: number; path: string; operation: string; added: number; removed: number; at?: string; git?: string }
export interface Outline { turns: OutlineTurn[]; failed: FailedCall[]; changes: OutlineChange[] }
/** The words of a session, for the index only (words.ts): a turn's by its number, a change's by position and path. */
export interface SessionText { turns: { n: number; request: string; notice?: boolean; reply?: string; commands: string[] }[]; changes: { position: string; path: string; code: string }[] }

const MAX_TEXT = 200, MAX_CODE = 20_000;
/** Commands that bring files in from other work. One that starts a branch changes none. */
const FROM_GIT = /\bgit\b(?:\s+-[cC]\s+(?:"[^"]*"|'[^']*'|\S+)|\s+--?[\w-]+(?:=\S+)?)*\s+(merge|pull|switch|checkout|rebase|cherry-pick|stash|reset|restore|revert)\b(?!\s+-[bBcC]\b)/;
/** Reading what Wisdom holds is not work on the subject: a search would find earlier searches for it. */
const LOOKS_ONLY = /^\s*(?:cd\s+\S+\s*(?:&&|;)\s*)?wisdom(?:\.cmd)?\s+(?:glance|open|server\s+(?:glance|open|search|links))\b|^\s*(?:cd\s+\S+\s*(?:&&|;)\s*)?wisdom-enterprise(?:\.cmd)?\s+(?:search|links)\b/;
/** Written by a tool, not by anyone: found by its path only. */
const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|go\.sum)$|\.min\.(js|css)$|\.map$|(^|\/)(node_modules|dist)\//;
const slashes = (path: string) => path.replaceAll('\\', '/');
/** Lines a patch adds and takes away, and their text; its two header lines start the same way. */
function linesOf(patch: string | undefined): { added: number; removed: number; code: string } {
  let added = 0, removed = 0, inside = false;
  const code: string[] = [];
  for (const line of (patch ?? '').split('\n')) {
    if (line.startsWith('@@')) inside = true;
    else if (inside && line[0] === '+') { added++; code.push(line.slice(1)); }
    else if (inside && line[0] === '-') { removed++; code.push(line.slice(1)); }
  }
  return { added, removed, code: code.join('\n') };
}

export const outlineOf = (bytes: Uint8Array): Outline => readSession(bytes).outline;

export function readSession(bytes: Uint8Array): { outline: Outline; text: SessionText } {
  const { records: all, payload, text, replies } = readRecords(bytes), spoken = replies(), records = all.filter(r => !r.internalAgent);
  const said: SessionText['turns'] = [], code = new Map<string, string>(), fromGit = new Map<string, string>();
  const turns: OutlineTurn[] = [], places = placesIn(records);
  for (const r of records) {
    if (r.type === 'input' && !r.agentId) {
      const request = withoutEditorNotes(payload(r.dataRef)?.text ?? r.summary);
      turns.push({ n: turns.length + 1, at: askedAt(r), request: oneLine(request, MAX_TEXT) });
      const reply = spoken.get(r.id!);
      said.push({ n: turns.length, request, ...(r.notice ? { notice: true } : {}), reply: typeof reply === 'string' ? reply : undefined, commands: [] });
    }
  }
  const calls = new Map<string, FailedCall>(), failed = new Set<string>(), changes = new Map<string, OutlineChange>();
  for (const r of records) {
    if (r.type === 'tool_started' && r.toolCallId && !calls.has(r.toolCallId)) {
      const { position, turn } = places.calls.get(r.toolCallId)!, command = payload(r.dataRef)?.input?.command;
      if (typeof command === 'string') {
        if (turn && !LOOKS_ONLY.test(command)) said[turn - 1].commands.push(command);
        const git = FROM_GIT.exec(command)?.[1];
        if (git) fromGit.set(r.toolCallId, git);
      }
      calls.set(r.toolCallId, { position, turn, name: r.toolName ?? '?', ...(typeof command === 'string' ? { command: oneLine(command, MAX_TEXT) } : {}) });
    } else if (r.type === 'tool_finished' && r.toolCallId) {
      if (r.isError) failed.add(r.toolCallId); else failed.delete(r.toolCallId);
    } else if (r.type === 'file_change' && r.path) {
      const call = calls.get(r.toolCallId!), { scope, turn } = call ? { scope: call.position, turn: call.turn } : places.scopeOf(r);
      const key = `${scope}:${r.path}`, lines = linesOf(text(r.patchRef)), { added, removed } = lines, there = changes.get(key), git = fromGit.get(r.toolCallId!);
      if (!git && !GENERATED.test(slashes(r.path)) && (code.get(key)?.length ?? 0) < MAX_CODE) code.set(key, `${code.has(key) ? `${code.get(key)}\n` : ''}${lines.code}`);
      if (there) Object.assign(there, { operation: r.operation ?? there.operation, added: there.added + added, removed: there.removed + removed, at: r.observedAt ?? there.at });
      else changes.set(key, { position: scope, turn, path: r.path, operation: r.operation ?? 'modify', added, removed, at: r.observedAt, ...(git ? { git } : {}) });
    }
  }
  return { outline: { turns, failed: [...failed].map(id => calls.get(id)).filter(c => !!c), changes: [...changes.values()] },
    text: { turns: said, changes: [...changes].map(([key, { position, path }]) => ({ position, path, code: code.get(key) ?? '' })) } };
}
