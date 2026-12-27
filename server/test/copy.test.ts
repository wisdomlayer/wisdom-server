// Sending people a copy of their own, up to a turn, for good.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { wisdomServer } from '../src/app.ts';
import { folderShelf } from '../src/shelf/folder.ts';
import { readTurns } from '../src/turns.ts';
import { upToTurn } from '../src/up-to-turn.ts';
import { tempDir } from '../../test/helpers/git.ts';

const A = 'repo-aaaa-1111', B = 'repo-bbbb-2222', asha = { name: 'asha' }, ravi = { name: 'ravi' };
const sum = (text: string) => createHash('sha256').update(text).digest('hex');
/** Three turns; whatever belongs to turn n says "sN", wherever a share file can hold it. */
function session(id = 'sess-0001') {
  const native = ['native s1 é\n', 'native s2\n', 'native s3\n'], at = [0, Buffer.byteLength(native[0]), Buffer.byteLength(native[0] + native[1])];
  const record = r => ({ kind: 'record', captureId: id, record: r }), file = (path: string, content: string) => ({ kind: 'file', captureId: id, path, encoding: 'utf8', sha256: sum(content), content });
  const lines: any[] = [
    { kind: 'wisdom-share', format: 1, createdAt: '2026-12-01', sessions: [{ captureId: id, harness: 'claude-code' }], redactions: [{ kind: 'token', places: ['t1 · Bash', 't3 · s3 place'] }, { kind: 'key', places: ['t2/c1 · s3 no, s2'] }], patchesEdited: [{ captureId: id, path: 's1.js' }, { captureId: id, path: 's3.js' }] },
    { kind: 'session', manifest: { captureId: id, harness: 'claude-code', startedAt: '2026-12-01T09:00:00.000Z', endedAt: 'ended-s3', endReason: 'reason-s3', status: 'interrupted' } },
    ...[1, 2, 3].flatMap(n => [
      record({ type: 'input', id: `i${n}`, seq: n * 10, dataRef: `in${n}` }),
      record({ type: 'source_record', seq: n * 10 + 1, sourceOffset: at[n - 1], sourceLength: Buffer.byteLength(native[n - 1]) }),
      record({ type: 'input', id: `sub${n}`, agentId: n === 2 ? 'only-two' : 'goes-on', seq: n * 10 + 2, summary: `asked a subagent s${n}` }),
      record({ type: 'file_change', requestId: `i${n}`, seq: n * 10 + 3, operation: 'modify', path: `s${n}.js`, patchRef: `patch${n}` }),
      record({ type: 'agent_settled', requestId: `i${n}`, seq: n * 10 + 4, dataRef: `out${n}` }),
      record({ type: 'subagent_stopped', internalAgent: true, agentId: `helper${n}`, seq: n * 10 + 5, summary: `suggests s${n + 1}` })]),
    ...[1, 2, 3].flatMap(n => [file(`payloads/in${n}`, JSON.stringify({ text: `Do s${n}` })), file(`payloads/patch${n}`, `+s${n}`), file(`payloads/out${n}`, JSON.stringify({ lastAssistantMessage: `Did s${n}` }))]),
    file('native-session.jsonl', native.join('')), file('subagents/agent-goes-on.jsonl', 's1 and s3'), file('subagents/agent-only-two.jsonl', 's2'), file('later-kind/s3', 's3'), { kind: 'unknown', text: 's3' }];
  lines.push({ kind: 'end', lines: lines.length });
  return zlib.gzipSync(lines.map(l => JSON.stringify(l)).join('\n') + '\n');
}
const linesOf = (bytes: Uint8Array) => zlib.gunzipSync(bytes).toString('utf8').trim().split('\n').map(l => JSON.parse(l));

test('up to a turn: nothing of what came after is anywhere in the file, and it is still whole', () => {
  const two = upToTurn(session(), 2), lines = linesOf(two), text = JSON.stringify(lines);
  assert.doesNotMatch(text.replace('s3 no, s2', ''), /s3/);
  assert.deepEqual(readTurns(two), readTurns(session()).slice(0, 2));
  const files: Record<string, any> = Object.fromEntries(lines.filter(l => l.kind === 'file').map(l => [l.path, l]));
  assert.equal(files['native-session.jsonl'].content, 'native s1 é\nnative s2\n');
  assert.ok(files['subagents/agent-only-two.jsonl'] && !files['subagents/agent-goes-on.jsonl'], 'a subagent that went on later is left out whole');
  for (const f of Object.values(files)) assert.equal(f.sha256, sum(f.content), f.path);
  assert.equal(lines.at(-1).lines, lines.length - 1);
  assert.deepEqual([lines[0].redactions.length, lines[0].redactions[0].places, lines[0].patchesEdited.length, lines[1].manifest.status], [2, ['t1 · Bash'], 1, 'closed']);
  assert.match(text, /suggests s2/, 'a helper\'s words in an earlier turn stay');
});

test('the last turn is the file as it is; a turn it does not have is refused', () => {
  const whole = session();
  assert.equal(upToTurn(whole, 3), whole);
  for (const n of [0, 4, 1.5, NaN]) assert.throws(() => upToTurn(whole, n), /has 3 turns/);
});

const INTENT = '## Goal\nDo all of it.\n\n## Outcome\nDone.';
function start() {
  const app = wisdomServer({ shelf: folderShelf(tempDir('we-copy-')) });
  app.people.add('asha', { repos: ['*'] }); app.people.add('ravi', { repos: [A] }); app.people.add('meera', { repos: ['*'] });
  app.sessions.push('asha', 'sess-0001', session(), { repo: A, name: 'Refunds' });
  app.sessions.setAttributes(asha, 'sess-0001', { tags: ['mine'], intent: INTENT });
  return { app, of: (who: { name: string }) => app.sessions.list(who) };
}

test('a copy is its receiver\'s, under its own id, and outlives whatever happens to the original', () => {
  const { app, of } = start(), heard: any[] = [];
  app.events.on(e => { heard.push(e); });
  assert.deepEqual(app.sessions.copyAll(asha, ['sess-0001'], ['ravi'], 2), [{ id: 'sess-0001', name: 'Refunds', turn: 2, to: ['ravi'], cannot: [], already: [] }]);
  const [s] = of(ravi), { at, ...copied } = s.copied!;
  assert.deepEqual([s.owner, s.name, s.recordedBy, s.recordedAs, s.repo, s.recorded.turns, s.tags, s.intent, s.sharedWith, copied], ['ravi', 'Refunds', 'asha', 'sess-0001', A, 2, [], null, [], { from: 'asha', turn: 2, whole: false }], 'the owner\'s tags stay theirs, and the intent may tell of later turns');
  assert.notEqual(s.id, 'sess-0001');
  assert.doesNotMatch(JSON.stringify(linesOf(app.sessions.version(ravi, 'ravi', s.id).bytes)).replace('s3 no, s2', ''), /s3/);
  assert.deepEqual(heard.filter(e => e.what === 'session-copy').map(e => [e.by, e.session, e.from, e.turn]), [['asha', `ravi/${s.id}`, 'asha/sess-0001', 2]]);

  assert.throws(() => app.sessions.get(asha, 'ravi', s.id), /no such session/, 'the sender has no way back in');
  assert.deepEqual(app.sessions.get(asha, 'asha', 'sess-0001').sent!.map(x => [x.to, x.turn]), [['ravi', 2]]);
  app.sessions.share(asha, 'sess-0001', ['meera']);
  assert.equal(app.sessions.get({ name: 'meera' }, 'asha', 'sess-0001').sent, undefined, 'who got one is for the owner to see');
  app.sessions.unshareAll(asha, ['sess-0001'], ['ravi']);
  app.sessions.delete(asha, 'sess-0001');
  assert.equal(of(ravi)[0].id, s.id);
  app.sessions.setAttributes(ravi, s.id, { name: 'My start' });
  app.sessions.share(ravi, s.id, ['meera']);
  assert.equal(of(ravi)[0].name, 'My start');
});

test('all of it, to several: who cannot read the repository gets none, and the same copy is not sent twice', () => {
  const { app, of } = start();
  app.sessions.push('asha', 'sess-0002', session('sess-0002'), { repo: B });
  assert.deepEqual(app.sessions.copyAll(asha, ['sess-0001', 'sess-0002'], ['ravi', 'meera']).map(s => [s.turn, s.to, s.cannot]), [[3, ['ravi', 'meera'], []], [3, ['meera'], ['ravi']]]);
  assert.deepEqual([of(ravi).length, of({ name: 'meera' }).length, of(ravi)[0].intent?.text, of(ravi)[0].copied!.whole], [1, 2, INTENT, true]);
  assert.deepEqual(app.sessions.copyAll(asha, ['sess-0001'], ['ravi']).map(s => [s.to, s.already]), [[[], ['ravi']]]);
  assert.equal(app.sessions.copyAll(asha, ['sess-0001'], ['ravi'], 1)[0].to.length, 1, 'another turn is another copy');
  assert.equal(of(ravi).length, 2);
});

test('nothing is sent when any of it is wrong', () => {
  const { app, of } = start();
  app.sessions.push('asha', 'sess-0002', session('sess-0002'), { repo: A });
  for (const [ids, to, turn, says] of [[['sess-0001'], ['ravi'], 9, /has 3 turns/], [['sess-0001'], ['ravi'], null, /has 3 turns/], [['sess-0001'], ['ravi', 'nobody'], undefined, /nobody called/], [['sess-0001'], ['asha'], undefined, /yours already/], [['sess-0001', 'sess-0002'], ['ravi'], 1, /of one session/], [['sess-0009'], ['ravi'], undefined, /no such session/]] as const) {
    assert.throws(() => app.sessions.copyAll(asha, ids, to, turn), says);
  }
  assert.throws(() => app.sessions.copyAll(ravi, ['sess-0001'], ['meera']), /no such session/, 'only the owner sends one');
  assert.deepEqual(of(ravi), []);
});

test('a copy closes while its owner cannot read the repository, and opens again with it', () => {
  const { app, of } = start();
  app.sessions.copyAll(asha, ['sess-0001'], ['ravi']);
  const id = of(ravi)[0].id;
  app.people.update('ravi', { repos: [B] }, 'asha');
  assert.deepEqual(of(ravi), []);
  for (const act of [() => app.sessions.get(ravi, 'ravi', id), () => app.sessions.version(ravi, 'ravi', id), () => app.sessions.turns(ravi, 'ravi', id), () => app.sessions.share(ravi, id, ['meera']), () => app.sessions.setAttributes(ravi, id, { name: 'x' })]) assert.throws(act, /no such session/);
  app.people.update('ravi', { repos: [A] }, 'asha');
  assert.equal(of(ravi)[0].id, id);
});
