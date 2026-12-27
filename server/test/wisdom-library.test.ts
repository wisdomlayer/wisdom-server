// Wisdom's own reader, as the server installs it: the version named is the one installed, and
// it reads a share file and a commit here, with no Wisdom project around it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { answer, answerCommit, openSession } from '@wisdomlayer/wisdom/read';

const ID = 'library-check-1';

/** A share file as Wisdom writes one (format 1): one session with one turn. */
function share(): Buffer {
  const said = JSON.stringify({ text: 'Where do wombats live?' }), reply = JSON.stringify({ lastAssistantMessage: 'In burrows.' });
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const record = (seq: number, more: object) => ({ kind: 'record', captureId: ID, record: { schemaVersion: 1, captureId: ID, id: `r${seq}`, seq, observedAt: '2026-12-25T10:00:00.000Z', summary: '', ...more } });
  const file = (text: string) => ({ kind: 'file', captureId: ID, path: `payloads/${hash(text)}`, encoding: 'utf8', sha256: hash(text), content: text });
  const lines: object[] = [
    { kind: 'wisdom-share', format: 1, wisdomVersion: '0.13.0', createdAt: '2026-12-25T11:00:00.000Z', sessions: [{ captureId: ID, harness: 'claude-code', project: 'zoo' }], redactions: [], keptFindings: 0, patchesEdited: [] },
    { kind: 'session', manifest: { schemaVersion: 1, captureId: ID, sessionId: ID, harness: 'claude-code', workspaceRoot: '/zoo', startedAt: '2026-12-25T10:00:00.000Z', status: 'closed', source: null } },
    record(1, { type: 'input', dataRef: hash(said) }), record(2, { type: 'agent_settled', requestId: 'r1', dataRef: hash(reply) }), file(said), file(reply)];
  lines.push({ kind: 'end', lines: lines.length });
  return zlib.gzipSync(lines.map(line => JSON.stringify(line)).join('\n') + '\n');
}

test("the build installed is the one this repository names", () => {
  const read = (file: string) => JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
  const named = read('../package.json').dependencies['@wisdomlayer/wisdom'] as string;
  const installed = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.resolve('@wisdomlayer/wisdom/package.json')), 'utf8')).version as string;
  assert.equal(installed, named, `installed ${installed}, named ${named}: run npm ci --prefix server`);
});

test('a share file is read with the text wisdom prints', async () => {
  const session = openSession(share(), { name: 'asha/library-check-1' });
  try {
    assert.match(await answer(session, { glance: true }), /^session library-check-1 · claude-code · closed[^]*^shared copy from zoo[^]*Where do wombats live\?/m);
    assert.match(await answer(session, { open: 't1' }), /Where do wombats live\?[^]*In burrows\./);
  } finally { session.close(); }
});

test('a commit with no record is said to have none', async () => {
  assert.match(await answerCommit({ glance: true, commit: 'a'.repeat(40) }, { record: () => undefined }), /no record of this commit was given/);
});

test('wisdom server is this package\'s command group, in the Wisdom installed', () => {
  const bin = fileURLToPath(new URL('./dist/src/bin.js', import.meta.resolve('@wisdomlayer/wisdom/package.json')));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'we-group-')), { WISDOM_SERVER_URL, WISDOM_SERVER_TOKEN, ...env } = process.env;
  const wisdom = (...args: string[]) => { const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...env, WISDOM_ENTERPRISE_HOME: cwd } }); return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() }; };
  assert.match(wisdom('--help').out, /Added by a package\n {2}wisdom server +The team's Wisdom server/);
  const help = wisdom('server', '--help');
  assert.deepEqual([help.code, help.err], [0, '']);
  assert.match(help.out, /^wisdom server <command>/);
  assert.deepEqual(wisdom('server', 'sessions', '--nope'), { code: 1, out: '', err: 'Unknown option --nope. Run: wisdom server --help' });
  assert.match(wisdom('server', 'whoami').err, /^No Wisdom server named/);
});
