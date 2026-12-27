// What the server reads from a pushed share file: Wisdom's share format 1 (gzip; one JSON line per
// entry: the header, then per session its manifest and records). Only what we call "what is
// already recorded": the harness, when it started, whether it is still recording, how many turns,
// and the first request (the session's default name). Read from the public, versioned format.
import zlib from 'node:zlib';
import type { Recorded } from './api.d.ts';
import type { LogRecord, Manifest, ShareEntry, ShareHeader } from './wisdom-formats.d.ts';
import { withoutEditorNotes } from './turns.ts';

export class NotAShareFile extends Error {
  constructor(message: string) { super(message); this.name = 'NotAShareFile'; }
}

const MAX_NAME = 120;

/** What a share file records, to compare two of them: which sessions, its records' ids in order, and all of it but the header, which says when it was written. */
export function recordingIn(bytes: Uint8Array): { sessions: string[]; records: string[]; body: string } {
  let text: string;
  try { text = zlib.gunzipSync(bytes).toString('utf8'); } catch { throw new NotAShareFile('not a Wisdom share file (it is not gzip)'); }
  const end = text.indexOf('\n'), body = end < 0 ? '' : text.slice(end + 1), records: string[] = [];
  let header: ShareHeader;
  try { header = JSON.parse(end < 0 ? text : text.slice(0, end)); } catch { throw new NotAShareFile('not a Wisdom share file (no header)'); }
  if (header.kind !== 'wisdom-share') throw new NotAShareFile('not a Wisdom share file');
  for (const line of body.split('\n')) {
    if (!line.startsWith('{"kind":"record"')) continue;
    let entry: ShareEntry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.record) records.push(entry.record.id ?? `#${records.length}`);
  }
  return { sessions: (header.sessions ?? []).map(s => s.captureId), records, body };
}

/** Did whoever wrote it keep possible secrets as they are? The header says how many. */
export function keptSecrets(bytes: Uint8Array): boolean {
  const text = zlib.gunzipSync(bytes).toString('utf8');
  try { return (JSON.parse(text.slice(0, text.indexOf('\n'))) as ShareHeader).keptFindings! > 0; } catch { return false; }
}

/** One copy of a session against another, both by their records' ids: `ahead`, it has all of the other and more. */
export function against(records: string[], other: string[]): 'same' | 'ahead' | 'behind' | 'apart' {
  const both = Math.min(records.length, other.length);
  for (let i = 0; i < both; i++) if (records[i] !== other[i]) return 'apart';
  return records.length === other.length ? 'same' : records.length > other.length ? 'ahead' : 'behind';
}

/** One line of text, at most `max` characters, cut at a word where it can be. */
export function oneLine(text: unknown, max = MAX_NAME): string {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1), space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut) + '…';
}

/** The recorded facts of the one session a share file holds (`id`: its captureId). */
export function readShareFile(bytes: Uint8Array, id?: string): { id: string; recorded: Recorded } {
  let text: string;
  try { text = zlib.gunzipSync(bytes).toString('utf8'); } catch { throw new NotAShareFile('not a Wisdom share file (it is not gzip)'); }
  const lines = text.split('\n');
  let header: ShareHeader;
  try { header = JSON.parse(lines[0]); } catch { throw new NotAShareFile('not a Wisdom share file (no header)'); }
  if (header.kind !== 'wisdom-share') throw new NotAShareFile('not a Wisdom share file');
  if (header.format !== 1) throw new NotAShareFile(`share format ${header.format} is newer than this server reads (1)`);
  const ids = (header.sessions ?? []).map(s => s.captureId);
  if (ids.length !== 1) throw new NotAShareFile(`a share file pushed as one session must hold one (it holds ${ids.length})`);
  if (id !== undefined && ids[0] !== id) throw new NotAShareFile(`the file holds session ${ids[0]}, not ${id}`);

  let manifest: Manifest = {}, turns = 0, firstRequest: string | undefined;
  const asked: LogRecord[] = [], payloads = new Map<string | undefined, string | undefined>();  // a record's summary can be cut short; its payload has the whole request
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    let entry: ShareEntry;
    try { entry = JSON.parse(lines[i]); } catch { continue; }
    if (entry.kind === 'session' && entry.manifest) manifest = entry.manifest;
    else if (entry.kind === 'record' && entry.record?.type === 'input' && !entry.record.agentId) {
      turns++;
      asked.push(entry.record);
    } else if (entry.kind === 'file' && entry.encoding === 'utf8' && entry.path?.startsWith('payloads/')) payloads.set(entry.path.slice(9), entry.content);
  }
  for (const { dataRef, summary } of asked) {
    let text: string | undefined;
    try { text = JSON.parse(payloads.get(dataRef)!).text; } catch {}
    if ((firstRequest = withoutEditorNotes(text ?? summary))) break;
  }
  return {
    id: ids[0],
    recorded: {
      harness: manifest.harness ?? header.sessions![0].harness,
      startedAt: manifest.startedAt,
      status: manifest.status,
      turns,
      firstRequest: !firstRequest ? undefined : oneLine(firstRequest, 300),
    },
  };
}
