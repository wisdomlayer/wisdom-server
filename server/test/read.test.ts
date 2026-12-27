// Reading a session here as wisdom glance and wisdom open print it: which copy is read, by
// whom, and what the reader's own process may cost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import zlib from 'node:zlib';
import { sessionReader } from '../src/reader.ts';
import { readTurns } from '../src/turns.ts';
import { shareFile } from '../../test/helpers/git.ts';
import { A, B, REC, record, sendItem, sha, shared, start as world } from '../../test/helpers/recorded.ts';

const SIX = ['Look', 'Plan it', 'Go ahead', 'Test it', 'The price is secret', 'Push it'], SAID = ['Looked.', 'Planned.', 'Done.', 'It passes.', 'Noted.', 'Pushed.'];
const upTo = (id: string, n: number) => shareFile(id, SIX.slice(0, n), { replies: SAID });

async function start(t, reader?) {
  const w = await world(t, reader), { app } = w;
  const push = (by: string, id: string, n: number, repo?: string) => app.sessions.push(by, id, upTo(id, n), { repo });
  return { ...w, push, sessions: app.sessions };
}
const none = { status: 404, body: { error: 'no such session' } };

test('a session is read by who may read it, and is not there for anyone else', async t => {
  const { asha, ravi, push, sessions, app } = await start(t);
  push('asha', 'push-0001', 3, A);
  const mine = await asha('read', { session: 'push', glance: '1' });
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.body.session, { owner: 'asha', id: 'push-0001', how: 'own', version: 1 });
  assert.match(mine.body.text, /^session push-0001 [^]*3 turns[^]*t3 [^]*Go ahead/);
  assert.match((await asha('read', { session: 'asha/push-0001', open: 't2' })).body.text, /^t2 [^]*Plan it[^]*Planned\./);

  // Open in the reader now, and still nobody else's.
  for (const session of ['push-0001', 'asha/push-0001']) assert.deepEqual(await ravi('read', { session, open: 't2' }), none);
  assert.deepEqual(await ravi('read', { session: 'asha/push-9999', open: 't2' }), none, 'the same as one that is not there');
  sessions.share({ name: 'asha' }, 'push-0001', ['ravi']);
  assert.equal((await ravi('read', { session: 'push-0001', open: 't2' })).body.session.how, 'shared');
  sessions.unshare({ name: 'asha' }, 'push-0001', ['ravi']);
  assert.deepEqual(await ravi('read', { session: 'push-0001', open: 't2' }), none);
  sessions.delete({ name: 'asha' }, 'push-0001');
  assert.deepEqual(await asha('read', { session: 'push-0001', open: 't2' }), none, 'deleted while open');
  assert.ok(app.events.day(new Date().toISOString().slice(0, 10)).some(e => e.what === 'session-read' && e.by === 'ravi' && e.session === 'asha/push-0001'), 'who read it is in the log');
});

test('one opened for a decision is read up to the turn it was opened to, and no further', async t => {
  const { asha, ravi, push, sessions } = await start(t);
  push('asha', 'open-0001', 6, A);
  sessions.openUpTo({ name: 'asha' }, 'open-0001', 4);
  const { body } = await ravi('read', { session: 'open-0001', glance: '1' });
  assert.deepEqual([body.session.how, /4 turns/.test(body.text), /secret|Push it/.test(JSON.stringify(body))], ['opened', true, false]);
  const past = await ravi('read', { session: 'open-0001', open: 't5' });
  assert.deepEqual([past.status, /t5 does not exist: this session has t1–t4/.test(past.body.error)], [400, true]);
  assert.match((await asha('read', { session: 'open-0001', open: 't5' })).body.text, /secret/, 'its owner reads all of it');
});

test('of two copies the one with more turns is read, the other is named, and either can be asked for', async t => {
  const { app, asha, ravi, mina, push } = await start(t);
  await sendItem(app, A, 'session', `${REC}/both-0001`, shared(upTo('both-0001', 4), 'Asha K'));
  await sendItem(app, A, 'record', sha(904), record(904, 1, 'Both', 3, ['t3/c1'], [], 'both-0001'));
  const one = await ravi('read', { session: 'both-0001', glance: '1' });
  assert.deepEqual([one.body.session, one.body.others, one.body.commits], [{ owner: REC, id: 'both-0001', how: 'commits', by: 'Asha K' }, [], [{ turn: 3, sha: sha(904) }]]);
  push('asha', 'both-0001', 3, A);
  assert.equal((await asha('read', { session: 'both-0001', open: 't1' })).body.session.how, 'commits');
  push('asha', 'both-0001', 5, A);
  const more = await asha('read', { session: 'both-0001', open: 't1' });
  assert.deepEqual([more.body.session.how, more.body.session.version, more.body.others], ['own', 2, [{ owner: REC, id: 'both-0001', how: 'commits', name: 'Look', turns: 4, by: 'Asha K' }]]);
  assert.match((await asha('read', { session: `${REC}/both-0001`, open: 't5' })).body.error, /has t1–t4/);
  assert.match((await asha('read', { session: 'both-0001', open: 't5', version: '1' })).body.error, /has t1–t3/);
  assert.match((await asha('read', { session: 'both-0001', open: 't1', version: '7' })).body.error, /no such version/);
  assert.deepEqual((await ravi('read', { session: 'both-0001', open: 't1' })).body.others, [], 'a private copy is not mentioned to others');
  assert.equal((await mina('read', { session: 'both-0001', open: 't1' })).status >= 403, true, 'nor is anything to who reads no repository');
  await sendItem(app, B, 'session', `${REC}/hush-0001`, shared(upTo('hush-0001', 2), 'Ravi K'));
  assert.deepEqual(await asha('read', { session: 'hush-0001', glance: '1' }), none, 'of a repository she cannot read');
});

test('asked for one repository, sessions of others are not there', async t => {
  const { asha, ravi, mina, push, app } = await start(t);
  push('ravi', 'here-0001', 2, A); push('ravi', 'here-0002', 3, B); push('ravi', 'here-0003', 1);
  await sendItem(app, B, 'session', `${REC}/there-0001`, shared(upTo('there-0001', 2), 'Ravi K'));
  assert.equal((await ravi('read', { session: 'here-0', open: 't1', repo: A })).body.session.id, 'here-0001', 'the others do not make it two');
  for (const session of ['here-0002', 'here-0003', 'there-0001']) {
    assert.equal((await ravi('read', { session, open: 't1' })).status, 200);
    assert.deepEqual(await ravi('read', { session, open: 't1', repo: A }), none);
  }
  assert.equal((await ravi('read', { session: 'there-0001', open: 't1', repo: B })).status, 200);
  for (const [who, repo] of [[asha, B], [mina, A]] as const) for (const session of ['here-0001', 'never-0001']) assert.equal((await who('read', { session, open: 't1', repo })).status, 403);
  assert.deepEqual(await asha('read', { session: 'here-0001', open: 't1', repo: A }), none, 'private to its owner, in a repository she reads');
});

test('a short id that fits several names them; a request that is not one is refused', async t => {
  const { asha, ravi, push } = await start(t);
  push('asha', 'many-0001', 1); push('asha', 'many-0002', 2); push('ravi', 'many-0003', 2);
  const many = await asha('read', { session: 'many', glance: '1' });
  assert.deepEqual([many.status, many.body.error], [409, 'more than one session you can read starts with many. Type more of it:\n  asha/many-0001  Look\n  asha/many-0002  Look']);
  assert.equal((await ravi('read', { session: 'many', glance: '1' })).status, 200, 'the others are not counted for him');
  assert.deepEqual(await asha('read', { session: 'man', glance: '1' }), none, 'at least four characters');
  for (const [query, says] of [[{}, /say glance=1, or open/], [{ glance: '1', open: 't1' }, /say glance=1, or open/], [{ open: 't1', from: 'x' }, /from is a whole number/], [{ open: 'zz' }, /"zz" is not a position/], [{ open: 't1', filter: 'nope' }, /No filter is named nope/]] as [Record<string, string>, RegExp][]) {
    const said = await asha('read', { session: 'many-0001', ...query });
    assert.equal(said.status, 400); assert.match(said.body.error, says);
  }
  assert.equal((await asha('read', { session: 'many-0001', open: 't1', filter: 'test-failures' })).status, 200);
});

test('a long reply goes on where it stopped, though the session has grown since', async t => {
  const { asha, app } = await start(t), long = Array.from({ length: 3000 }, (_, i) => `line ${i} of the reply, long enough to fill it`).join('\n');
  const file = (turns: string[]) => shareFile('long-0001', turns, { replies: [long, 'Short.'] });
  app.sessions.push('asha', 'long-0001', file(['Write it']));
  const first = (await asha('read', { session: 'long-0001', open: 't1' })).body.text;
  const next = JSON.parse(/continue: (\{.*?\})/.exec(first)![1]);
  assert.equal(next.capture, 'asha/long-0001');
  app.sessions.push('asha', 'long-0001', file(['Write it', 'Go on']));
  const { capture, ...rest } = next, second = (await asha('read', { session: capture, open: rest.open, at: String(rest.at), from: String(rest.from) })).body.text;
  const last = Number([...first.matchAll(/line (\d+) of/g)].at(-1)![1]);
  assert.match(second, new RegExp(`line ${last + 1} of`));
});

test('what the reader shows of each turn is what the web pages show', async t => {
  const { asha, app } = await start(t), file = upTo('same-0001', 6);
  app.sessions.push('asha', 'same-0001', file);
  for (const turn of readTurns(file)) {
    const { text } = (await asha('read', { session: 'same-0001', open: `t${turn.n}` })).body;
    for (const words of [turn.request, String(turn.reply)]) assert.ok(text.includes(words), `t${turn.n}: ${words}`);
  }
});

test('the reader: bytes are sent once, too much is refused, and what is open stays under the limit', async t => {
  const reader = sessionReader({ most: 60_000 });
  t.after(() => reader.close());
  let sent = 0;
  const read = (id: string, bytes: Uint8Array) => reader.read({ file: id, name: `asha/${id}`, bytes: () => { sent++; return bytes; }, request: { open: 't1' } });
  const a = shareFile('size-aaaa', ['Hello', randomBytes(10_000).toString('hex')]), b = shareFile('size-bbbb', ['Bye', randomBytes(10_000).toString('hex')]);
  assert.ok(zlib.gunzipSync(a).length > 30_000);
  assert.match(await read('a', a), /Hello/);
  assert.match(await read('a', a), /Hello/);
  assert.equal(sent, 1);
  assert.match(await read('b', b), /Bye/);
  await read('b', b);
  assert.equal(sent, 2);
  await read('a', a);
  assert.equal(sent, 3, 'closed to make room, so it is sent again');
  const pid = reader.process!.pid;
  await assert.rejects(read('bomb', zlib.gzipSync(Buffer.alloc(200_000_000))), /too large to read here: more than 0 MB unpacked\. Bring it to your laptop: wisdom server get asha\/bomb/);
  await assert.rejects(read('junk', Buffer.from('not one')), /cannot be unpacked/);
  await assert.rejects(read('text', zlib.gzipSync('{"kind":"other"}\n')), Error);
  await read('a', a);
  assert.deepEqual([reader.process!.pid, sent], [pid, 6], 'none of it closed what was open, or stopped the reader');
});

test('the reader: one that dies or takes too long fails that read only, and it rests when nobody reads', async t => {
  const reader = sessionReader({ idle: 400 }), bytes = upTo('dies-0001', 2);
  t.after(() => reader.close());
  const read = (r = reader) => r.read({ file: 'x', name: 'asha/dies-0001', bytes: () => bytes, request: { open: 't1' } });
  await read();
  // Killed while it waits for the bytes of one it does not hold: it cannot have answered yet.
  const dies = () => { reader.process!.kill('SIGKILL'); return bytes; };
  await assert.rejects(reader.read({ file: 'y', name: 'asha/dies-0001', bytes: dies, request: { open: 't1' } }), /the reader stopped/);
  assert.match(await read(), /Look/);
  await new Promise(resolve => setTimeout(resolve, 900));
  assert.equal(reader.process, undefined, 'its memory is given back');
  assert.match(await read(), /Look/);
  const hurried = sessionReader({ wait: 1 });
  t.after(() => hurried.close());
  await assert.rejects(read(hurried), /could not be read in 0\.001 seconds/);
});
