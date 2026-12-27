// Sessions, records and a code host for the tests of search.
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { createApp } from '../../server/src/app.ts';
import { fakeGitHub } from './fake-github.ts';
import { gitText, newRepo, objectsOf, tempDir } from './git.ts';

export const A = 'repo-aaaa-1111', B = 'repo-bbbb-2222', REC = 'recorder-1';
export const sha = n => String(n).padStart(40, 'a');
export const at = (day: number, minute = 0) => `2026-12-${String(day).padStart(2, '0')}T10:${String(minute).padStart(2, '0')}:00.000Z`;

export type Call = { tool?: string; command?: string; fails?: boolean; edits?: string[]; code?: string; says?: string; agent?: Call[] };
/** A share file whose turns make these calls; `edits`: the files each one changes, to `code`; `says`: no call, the turn's reply. */
export function recording(id: string, day: number, turns: [request: string, ...calls: Call[]][], outside: string[] = []) {
  const lines: any[] = [{ kind: 'wisdom-share', format: 1, sessions: [{ captureId: id, harness: 'claude-code' }] }, { kind: 'session', manifest: { captureId: id, harness: 'claude-code', startedAt: at(day), status: 'ended' } }];
  let n = 0, minute = 0;
  const record = (r: any) => lines.push({ kind: 'record', record: { id: `${id}-r${++n}`, observedAt: at(day, minute), ...r } });
  const payload = (value: unknown) => { const ref = `p${n}-${lines.length}`; lines.push({ kind: 'file', path: `payloads/${ref}`, encoding: 'utf8', content: typeof value === 'string' ? value : JSON.stringify(value) }); return ref; };
  const change = (path: string, { code, ...more }: any = {}) => record({ type: 'file_change', path, operation: 'modify', patchRef: payload(`--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n-old\n+${code ?? 'new'}\n+more\n`), ...more });
  const call = ({ tool = 'Edit', command, fails, edits = [], code, agent }: Call, requestId: string, agentId?: string) => {
    const toolCallId = `${id}-call${n}`;
    record({ type: 'tool_started', toolCallId, toolName: tool, requestId, agentId, dataRef: payload({ input: { command } }) });
    if (agent) for (const c of agent) call(c, requestId, `${toolCallId}-agent`);
    for (const path of edits) change(path, { toolCallId, requestId, code });  // as Wisdom writes it: the call, not the subagent
    record({ type: 'tool_finished', toolCallId, toolName: tool, requestId, agentId, isError: !!fails, ...(agent ? { childAgentId: `${toolCallId}-agent` } : {}), dataRef: payload({ response: { stdout: 'SECRET OUTPUT' } }) });
  };
  for (const [request, ...calls] of turns) {
    minute++;
    record({ type: 'input', summary: request });
    const turn = `${id}-r${n}`;
    for (const c of calls) if (c.says) record({ type: 'agent_settled', requestId: turn, dataRef: payload({ lastAssistantMessage: c.says }) }); else call(c, turn);
  }
  for (const path of outside) change(path);
  return zlib.gzipSync(lines.map(l => JSON.stringify(l)).join('\n') + '\n');
}
export const KEY: [string, ...Call[]][] = [
  ['Add a key per refund', { tool: 'Bash', command: 'npm test', fails: true }, { edits: ['src/pay.js'] }],
  ['go ahead', { edits: ['src/pay.js', 'docs/pay.md'] }, { tool: 'Task', agent: [{ edits: ['src/fee.js'] }] }],
];

let store: string | undefined;
export async function sendItem(app, repo: string, kind: string, id: string, files: Record<string, string | Uint8Array>) {
  const git = store ??= newRepo();
  const tree = gitText(git, ['mktree'], Object.entries(files).map(([name, bytes]) => `100644 blob ${gitText(git, ['hash-object', '-w', '--stdin'], Buffer.from(bytes))}\t${name}`).join('\n') + '\n');
  const version = gitText(git, ['commit-tree', tree, '-m', 'v']);
  app.team.receive(repo, objectsOf(git, [version]), 'ravi');
  await app.team.send(repo, [{ kind, id, version }], [], 'ravi');
}
export const file = (path: string, steps: number[], unexplained = 0) => ({ path, operation: 'modify', added: 1, removed: 1, chain: steps, pieces: [{ header: '@@ -1 +1 @@', steps, unexplained: 0 }, ...(unexplained ? [{ header: '@@ -9 +9 @@', steps: [], unexplained }] : [])] });
export const record = (n: number, day: number, subject: string, last: number, steps: string[], files: unknown[], session = 'sess-0001') => ({ 'record.json': JSON.stringify({ kind: 'wisdom-commit-record', version: 1, commit: { sha: sha(n), subject, committedAt: at(day, 30) }, recorder: REC,
  steps: steps.map(position => ({ session, position, attribution: 'observed-during-tool', before: null, after: 'f'.repeat(64) })), files, sessions: [{ id: session, harness: 'claude-code', recorder: REC, turns: [1, last], positions: steps }] }) });
export const shared = (bytes: Uint8Array, by: string) => ({ 'meta.json': JSON.stringify({ harness: 'claude-code', identity: { name: by, email: 'x@private.example' } }), 'session.wisdom-share': bytes });

/** Pull request 12 (commits 901 and 902, squashed into 1), made in sess-0001; ravi alone reads the second repository. */
export async function start(t, reader?: { most?: number; idle?: number; wait?: number }) {
  const gh = await fakeGitHub(t);
  gh.user('asha', 101); gh.user('ravi', 102); gh.user('mina', 103);
  const branch = [{ sha: sha(901), message: 'Add the key', at: at(1, 30) }, { sha: sha(902), message: 'Use the key', at: at(1, 31) }, { sha: sha(903), message: 'By hand', at: at(1, 32) }];
  gh.repo('acme/payments', 1, { readers: ['asha', 'ravi'], repoId: A, branches: { main: [{ sha: sha(1), message: 'Refund once (#12)' }] }, pulls: [{ number: 12, title: 'Refund once', state: 'MERGED', author: 'ravi', commits: branch, landed: sha(1), files: [] }] });
  gh.repo('acme/secret', 2, { readers: ['ravi'], repoId: B, branches: { main: [{ sha: sha(5), message: 'Secret' }] } });
  const app = createApp(tempDir('we-search-'), { host: gh.host(), publicUrl: 'http://127.0.0.1', reader });
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const join = (name: string, id: number, admin?: boolean) => {
    app.people.addFromHost(name, { admin, github: { id, login: name } }, 'setup');
    const { token } = app.people.addLaptop(name, 'test');
    return async (path: string, query: Record<string, string>): Promise<{ status: number; body: any }> => { const res = await fetch(`http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1/${path}?${new URLSearchParams(query)}`, { headers: { authorization: `Bearer ${token}` } }); return { status: res.status, body: await res.json() }; };
  };
  const asha = join('asha', 101, true), ravi = join('ravi', 102), mina = join('mina', 103);
  for (const name of ['acme/payments', 'acme/secret']) await app.access.connect(name, 'asha');
  await sendItem(app, A, 'session', `${REC}/sess-0001`, shared(recording('sess-0001', 1, KEY), 'Ravi K'));
  await sendItem(app, A, 'record', sha(901), record(901, 1, 'Add the key', 1, ['t1/c2'], [file('src/pay.js', [0])]));
  await sendItem(app, A, 'record', sha(902), record(902, 1, 'Use the key', 2, ['t2/c1', 'a1/c1'], [file('src/pay.js', [0], 2), file('src/fee.js', [1])]));
  await sendItem(app, A, 'link', sha(1), { 'link.json': JSON.stringify({ kind: 'wisdom-commit-link', version: 1, commit: sha(1), from: [sha(901), sha(902)], how: 'squash-merge', basis: 'github', pr: 12 }) });
  await sendItem(app, B, 'session', `${REC}/sess-0009`, shared(recording('sess-0009', 2, [['Hide it', { edits: ['src/pay.js'] }]]), 'Ravi K'));
  await sendItem(app, B, 'record', sha(5), record(5, 2, 'Secret', 1, ['t1/c1'], [file('src/pay.js', [0])], 'sess-0009'));
  return { gh, app, asha, ravi, mina };
}
export const refs = (l: any) => l.items.map(i => i.ref);
export const names = (l: any) => l.items.map(i => `${i.level} ${i.ref.replace(/^a{20,}/, '')}`);
