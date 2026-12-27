// What this server reads of Wisdom's own published formats: commit records and links, a session's
// meta.json, and share format 1. Written by other programs, some of them older or newer than this
// one, so a field is optional unless nothing here works without it. Types only.

export interface RecordedSession { id: string; recorder?: string; harness?: string; turns?: number[]; positions?: string[] }
export interface RecordedPiece { steps?: number[]; unexplained?: number }
export interface RecordedFile { path: string; operation?: string; complete?: boolean; chain?: number[]; pieces?: RecordedPiece[] }
/** record.json: how a commit was made. */
export interface CommitRecord {
  kind?: string;
  version?: number;
  commit: { sha?: string; subject?: string; committedAt?: string };
  recorder: string;
  sessions?: RecordedSession[];
  steps?: { session: string; position: string }[];
  files?: RecordedFile[];
  guide?: { text?: string; writer?: string; problems?: unknown[] };
}
/** link.json: the commits another was made from. */
export interface CommitLink { kind?: string; version?: number; commit?: string; from?: string[]; how?: string; basis?: string; pr?: number | string }
/** meta.json, beside a session pushed with a commit. */
export interface SessionMeta { harness?: string; startedAt?: string; pushedAt?: string; identity?: { name?: string } }

export interface ShareHeader { kind?: string; format?: number; keptFindings?: number; sessions?: { captureId: string; harness?: string }[] }
export interface Manifest { harness?: string; startedAt?: string; status?: string }
/** One line of a session's record. */
export interface LogRecord {
  type?: string;
  id?: string;
  requestId?: string;
  agentId?: string;
  childAgentId?: string;
  internalAgent?: boolean;
  role?: string;
  /** `session-file`: read later from the agent's own session file, so `observedAt` is when that was. */
  inputBasis?: string;
  sourceTimestamp?: string;
  /** Which bytes of the session's transcript it was read from. */
  sourceOffset?: number;
  sourceLength?: number;
  /** An input nobody typed: something the agent's own program put in. */
  notice?: boolean;
  observedAt?: string;
  summary?: string;
  dataRef?: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  operation?: string;
  path?: string;
  patchRef?: string;
}
/** One line of a share file, after its header. */
export interface ShareEntry { kind?: string; manifest?: Manifest; record?: LogRecord; encoding?: string; path?: string; content?: string }
