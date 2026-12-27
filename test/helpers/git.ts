// Test helpers: real git repositories and objects made with git's own plumbing, and a stand-in
// for the kit Wisdom hands a store (`commitData(project).store` and `SendFailed`). The stand-in
// is written here against Wisdom's documented store shape; it keeps items as refs under
// refs/test/, which is enough to check the store's contract. It is not Wisdom's code.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import type { GitObject } from '../../server/src/git-object.ts';
import type { StoreKit } from '../../src/wisdom-store.d.ts';

export const tempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

type Input = string | Uint8Array;
// It holds up this whole process until git is done. A test whose own server runs in it keeps idle
// connections open (keepAliveTimeout), or the next call could go out on one that was closed meanwhile.
export const git = (cwd: string, args: string[], input?: Input): Buffer => execFileSync('git', args, { cwd, input, windowsHide: true, maxBuffer: 1 << 28 });
export const gitText = (cwd: string, args: string[], input?: Input): string => git(cwd, args, input).toString('utf8').trim();

export function newRepo(prefix = 'we-repo-') {
  const dir = tempDir(prefix);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  return dir;
}

/** A commit holding these files (a nested folder included), built on `parent`. Moves no ref. */
export function commitFiles(repo: string, files: Record<string, string>, parent?: string, message = 'v'): string {
  const blob = text => gitText(repo, ['hash-object', '-w', '--stdin'], Buffer.from(text));
  const inner = gitText(repo, ['mktree'], `100644 blob ${blob('nested ' + JSON.stringify(files))}\tinner.txt\n`);
  const lines = Object.entries(files).map(([name, text]) => `100644 blob ${blob(text)}\t${name}`);
  lines.push(`040000 tree ${inner}\tfolder`);
  const tree = gitText(repo, ['mktree'], lines.sort((a, b) => a.split('\t')[1].localeCompare(b.split('\t')[1])).join('\n') + '\n');
  return gitText(repo, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message]);
}

/** Every object `versions` reach, minus what `have` reaches, as { name, type, bytes, parents? }. */
export function objectsOf(repo: string, versions: string[], have: string[] = []): (GitObject & { parents?: string[] })[] {
  if (!versions.length) return [];
  const names = gitText(repo, ['rev-list', '--objects', '--stdin'], [...versions, ...have.map(v => `^${v}`)].join('\n') + '\n')
    .split('\n').filter(Boolean).map(line => line.split(' ')[0]);
  return names.map(name => {
    const type = gitText(repo, ['cat-file', '-t', name]);
    const bytes = git(repo, ['cat-file', type, name]);
    const parents = type === 'commit' ? [...bytes.toString('utf8').split('\n\n')[0].matchAll(/^parent ([0-9a-f]+)$/gm)].map(m => m[1]) : undefined;
    return { name, type, bytes, ...(parents ? { parents } : {}) };
  });
}

export class SendFailed extends Error {
  declare reason: string;
  constructor(reason: string) { super(reason); this.name = 'SendFailed'; this.reason = reason; }
}

/** The stand-in kit: this clone's team items as refs/test/<kind>/<scope>/<id>. */
export function testKit(): StoreKit {
  const ref = (kind, scope, id) => `refs/test/${kind}/${scope}/${encodeURIComponent(id)}`;
  const commitData = project => ({
    store: {
      version(kind, scope, id) { try { return gitText(project, ['rev-parse', '--verify', '-q', ref(kind, scope, id)]); } catch { return undefined; } },
      set(kind, scope, id, version) { git(project, ['update-ref', ref(kind, scope, id), version]); },
      objects: (versions, have) => objectsOf(project, versions, have),
      receive(objects) {
        for (const o of objects) {
          const name = gitText(project, ['hash-object', '-t', o.type, '-w', '--stdin'], o.bytes);
          if (name !== o.name) throw new Error(`received ${o.name} reads as ${name}`);
        }
      },
    },
  });
  return { commitData, SendFailed };
}

/** A small share file in Wisdom's share format 1 (gzip, JSON lines), holding one session: whole, so that Wisdom's own reader takes it too. */
export function shareFile(id: string, requests = ['Fix the login timeout'], { harness = 'claude-code', status = 'ended', startedAt = '2026-12-01T09:00:00.000Z', replies = [] as string[], changes = [] as { turn: number; path: string; before: string | null; after: string }[] } = {}) {
  const lines: object[] = [
    { kind: 'wisdom-share', format: 1, wisdomVersion: '0.13.0', createdAt: '2026-12-13T00:00:00.000Z', sessions: [{ captureId: id, harness, project: 'zoo' }], redactions: [], keptFindings: 0, patchesEdited: [] },
    { kind: 'session', manifest: { schemaVersion: 1, captureId: id, sessionId: id, harness, workspaceRoot: '/zoo', startedAt, status, source: null } },
  ], files: object[] = [];
  let seq = 0;
  const payload = (value: unknown) => { const content = JSON.stringify(value), sha256 = createHash('sha256').update(content).digest('hex'); files.push({ kind: 'file', captureId: id, path: `payloads/${sha256}`, encoding: 'utf8', sha256, content }); return sha256; };
  const record = (more: object) => { lines.push({ kind: 'record', captureId: id, record: { schemaVersion: 1, captureId: id, id: `${id}-r${++seq}`, seq, observedAt: startedAt, summary: '', ...more } }); return `${id}-r${seq}`; };
  record({ type: 'session_started', summary: 'session_started' });
  requests.forEach((text, i) => {
    const requestId = record({ type: 'input', summary: text, dataRef: payload({ text }) });
    if (replies[i]) record({ type: 'agent_settled', requestId, dataRef: payload({ lastAssistantMessage: replies[i] }) });
    for (const { turn, path, before, after } of changes) if (turn === i + 1) record({ type: 'file_change', requestId, path, operation: before ? 'modify' : 'create', beforeHash: before, afterHash: after });
  });
  lines.push(...new Map(files.map(f => [(f as { path: string }).path, f])).values());
  lines.push({ kind: 'end', lines: lines.length });
  return zlib.gzipSync(lines.map(l => JSON.stringify(l)).join('\n') + '\n');
}
