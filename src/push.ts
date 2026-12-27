// Keeping this laptop's sessions and the server's in step. The server decides, by the ids of
// the records in each: the same, more here, more there, or apart (continued in two places). Nothing
// that would replace newer work goes unless the person says so, and a session never pushed stays here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Compared, Me, PushedSession, Session } from '../server/src/api.d.ts';
import { ServerError, type Server } from './client.ts';
import type { Values } from './command.ts';
import { wisdom } from './wisdom.ts';

export const PUSH_HELP = `  push <session>... [--name <text>] [--keep-secrets] [--replace]
                                          Keep sessions on the server, privately: what is new here
                                          goes as the next version; nothing new, nothing is sent.
                                          Possible secrets are replaced in what is sent, never
                                          here (--keep-secrets: sent as they are)
                                          An older or different copy is refused (--replace: this
                                          laptop's becomes the latest; the versions there stay)
  push --changed [--keep-secrets]
                                          Every session you pushed before that has more here
  status [--json]                         This repository's sessions: in step, more here, more on
                                          the server, or never pushed`;

const SAID: Record<Compared['here'], string> = { same: 'in step', ahead: 'more here', behind: 'more on the server', apart: 'continued in two places' };
type State = Compared['here'] | 'local' | 'server' | 'unread';
export interface InStep { id: string; state: State; turns?: number; there?: number; name?: string }

const run = (args: string[], show: boolean) => wisdom(args, { stdio: show ? 'inherit' : ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });

/** A session as `wisdom share` writes it, in a file that is gone afterwards; `said`: what it printed, unless shown. */
function exported<T>(session: string, flags: string[], show: boolean, use: (bytes: Buffer, said: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wisdom-enterprise-')), file = path.join(dir, 'session.wisdom-share');
  try {
    const share = run(['share', session, '--out', file, ...flags], show);
    const said = `${share.stdout ?? ''}${share.stderr ?? ''}`;
    if (share.status !== 0 || !fs.existsSync(file)) throw new Error(said.trim().split('\n').at(-1) || 'wisdom share wrote no file');
    return use(fs.readFileSync(file), said);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** The sessions in a share file (Wisdom's format 1: gzip, a JSON header, then a line each), and its records' ids in order, counted as the server counts them. */
export function recordingIn(bytes: Uint8Array): { sessions: string[]; records: string[] } {
  const [first, ...rest] = zlib.gunzipSync(bytes).toString('utf8').split('\n'), header = JSON.parse(first), records: string[] = [];
  if (header.kind !== 'wisdom-share') throw new Error('that is not a Wisdom share file');
  for (const line of rest) if (line.startsWith('{"kind":"record"')) records.push(JSON.parse(line).record.id ?? `#${records.length}`);
  return { sessions: header.sessions.map((s: { captureId: string }) => s.captureId), records };
}

/** This project's own recordings: `wisdom glance`, every page of it, up to the shares it lists after them. */
export function localSessions(glance: (from?: number) => string = from => {
  const out = run(['glance', ...(from ? ['--from', String(from)] : [])], false);
  if (out.status !== 0) throw new Error(`wisdom glance failed: ${(out.stderr || out.stdout || '').trim().split('\n').at(-1)}`);
  return out.stdout;
}): { id: string; turns: number }[] {
  const found: { id: string; turns: number }[] = [];
  for (let from: number | undefined; ;) {
    const text = glance(from);
    for (const line of text.split('\n')) {
      if (/^(shared with you|fetched for commits) · /.test(line)) return found;
      const m = /^([A-Za-z0-9._-]{4,120}) {2}\S+ {2}\S+ {2}\d{4}-\d\d-\d\d \d\d:\d\dZ {2}([\d,]+) turns?(?: {2}|$)/.exec(line);
      if (m) found.push({ id: m[1], turns: Number(m[2].replaceAll(',', '')) });
    }
    const next = Number(/^limited · .*"from":(\d+)/m.exec(text)?.[1]);
    if (!next || next <= (from ?? 1)) return found;
    from = next;
  }
}

/** The person's own pushes from this repository, of sessions they recorded themselves. */
async function pushed(server: Server, repo: string): Promise<Session[]> {
  const [me, { sessions }] = await Promise.all([server.get<Me>('/v1/me'), server.get<{ sessions: Session[] }>('/v1/sessions')]);
  return sessions.filter(s => s.recordedBy === me.name && !s.copied && (!s.repo || s.repo === repo));
}
/** Read whole here only to compare: this file never leaves the laptop, so nothing in it is replaced. */
const compare = (server: Server, id: string): Promise<Compared> =>
  exported(id, ['--keep-secrets'], false, bytes => server.post<Compared>(`/v1/sessions/${encodeURIComponent(id)}/compare`, { records: recordingIn(bytes).records }));

async function inStep(server: Server, repo: string): Promise<InStep[]> {
  const there = await pushed(server, repo), here = localSessions(), local = new Map(here.map(s => [s.id, s]));
  const out: InStep[] = [];
  for (const s of there) {
    if (!local.has(s.id)) { out.push({ id: s.id, state: 'server', name: s.name, turns: s.recorded.turns }); continue; }
    let state: State;
    try { state = (await compare(server, s.id)).here; } catch (error) { if (error instanceof ServerError && error.status !== 404) throw error; state = 'unread'; }
    out.push({ id: s.id, state, name: s.name, turns: local.get(s.id)!.turns, there: s.recorded.turns });
  }
  const known = new Set(there.map(s => s.id));
  return [...out, ...here.filter(s => !known.has(s.id) && s.turns).map(s => ({ id: s.id, state: 'local' as const, turns: s.turns }))];
}

const LABEL: Record<State, string> = { ...SAID, local: 'never pushed, or deleted there', server: 'only on the server', unread: 'could not be read here' };
export async function status({ values, server, repo }: { values: Values; server: Server; repo: string }): Promise<void> {
  const all = await inStep(server, repo);
  if (values.json) { console.log(JSON.stringify(all, null, 2)); return; }
  if (!all.length) { console.log('No sessions here, and none of yours from this repository on the server.'); return; }
  for (const state of ['ahead', 'apart', 'behind', 'unread', 'same', 'server', 'local'] as const) {
    const those = all.filter(s => s.state === state);
    if (!those.length) continue;
    console.log(`${LABEL[state][0].toUpperCase()}${LABEL[state].slice(1)}: ${those.length}`);
    for (const s of those) console.log(`  ${s.id}  ${s.turns ?? 0} turn${s.turns === 1 ? '' : 's'}${s.there !== undefined && s.there !== s.turns ? ` here, ${s.there} on the server` : ''}${s.name ? `  ${s.name}` : ''}`);
  }
  if (all.some(s => s.state === 'ahead')) console.log('Send what is new: wisdom server push --changed');
}

/** What may be a secret is replaced in the file that is sent, unless the person says to keep it. */
const flagsOf = (values: Values) => [...(values.redact || !values['keep-secrets'] ? ['--redact'] : []), ...(values['keep-secrets'] ? ['--keep-secrets'] : [])];
/** Sends one session and gives its id. `quiet`: says nothing. */
export async function sendSession(server: Server, repo: string, session: string, values: Values, show: boolean, quiet = false): Promise<string> {
  const s = await exported(session, flagsOf(values), show, (bytes, said) => {
    const replaced = /^Redacted \d+ values?/m.exec(said)?.[0];
    if (replaced && !quiet) console.log(`${session}: ${replaced[0].toLowerCase()}${replaced.slice(1)} in what is sent.`);
    const ids = recordingIn(bytes).sessions;
    if (ids.length !== 1) throw new Error('one name must be one session');
    const query = new URLSearchParams({ repo, ...(values.name ? { name: values.name } : {}), ...(values.replace ? { replace: '1' } : {}) });
    return server.put<PushedSession>(`/v1/sessions/${encodeURIComponent(ids[0])}?${query}`, bytes);
  });
  if (!quiet) console.log(s.unchanged ? `${s.id} is already up to date (version ${s.versions}).` : `Pushed ${s.id} as version ${s.versions}, private to you${s.sharedWith.length ? ` and shared with ${s.sharedWith.join(', ')}` : ''}.`);
  return s.id;
}

export async function push({ args, values, server, repo }: { args: string[]; values: Values; server: Server; repo: string }): Promise<void> {
  if (values.changed) {
    if (args.length || values.name || values.replace) throw new Error('push --changed takes no session, --name or --replace: name the session to push it by itself.');
    const all = await inStep(server, repo), ahead = all.filter(s => s.state === 'ahead');
    const left: string[] = [];
    for (const s of ahead) {
      try { await sendSession(server, repo, s.id, values, false); }
      catch (error) { if (error instanceof ServerError && error.status !== 409) throw error; left.push(`${s.id}: ${(error as Error).message}`); }
    }
    for (const s of all) if (s.state === 'behind' || s.state === 'apart' || s.state === 'unread') left.push(`${s.id}: ${LABEL[s.state]}`);
    if (!ahead.length) console.log('Nothing new to push.');
    if (left.length) throw new Error(`Not pushed:\n${left.map(l => `  ${l}`).join('\n')}\nPush one by name to choose what to do: wisdom server push <session> [--replace]`);
    return;
  }
  if (!args.length) throw new Error('Use: wisdom server push <session>... or push --changed');
  if (values.name && args.length > 1) throw new Error('--name names one session: push that one by itself.');
  const left: string[] = [];
  for (const session of args) {
    try { await sendSession(server, repo, session, values, true); }
    catch (error) { if (args.length === 1) throw error; left.push(`${session}: ${(error as Error).message}`); }
  }
  if (left.length) throw new Error(`Not pushed:\n${left.map(l => `  ${l}`).join('\n')}`);
}
