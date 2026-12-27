import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { gitText, newRepo, objectsOf, shareFile, tempDir } from '../../test/helpers/git.ts';

const A = 'repo-aaaa-1111', B = 'repo-bbbb-2222';

async function start(t) {
  const app = createApp(tempDir('we-hand-'));
  app.httpServer.keepAliveTimeout = 120_000;  // git runs in this process too: see helpers/git.ts
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const join = (name, options) => {
    const { token } = app.people.add(name, options);
    return async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
      const res = await fetch(`http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json() as any };
    };
  };
  const people = { asha: join('asha', { admin: true, repos: ['*'] }), ravi: join('ravi', { repos: [A, B] }), priya: join('priya', { repos: [A] }) };
  const push = (id, text, repo = A, owner = 'ravi') => app.sessions.push(owner, id, shareFile(id, [text, 'And then?']), { repo });
  return { app, join, push, ...people };
}

test('a handoff moves whole sessions to a new owner, once they accept', async t => {
  const { app, push, asha, ravi, priya } = await start(t);
  push('sess-0001', 'Match payouts'); push('sess-0002', 'Why month end is late');
  const group = app.groups.create('ravi', { name: 'Secret group' });
  app.groups.file('ravi', 'sess-0001', group.id);
  const offer = await ravi('POST', '/handoffs', { to: 'priya', name: 'Payouts', note: 'Start with sess-0001', sessions: ['sess-0001', 'sess-0002'] });
  assert.equal(offer.status, 200);
  const at = `/handoffs/${offer.body.id}`;

  // Waiting: names and the note, nothing more; still the giver's. Nobody else knows of it.
  assert.equal((await priya('GET', '/me')).body.handoffsWaiting, 1);
  const before = (await priya('GET', at)).body;
  assert.deepEqual([before.name, before.note, before.items.map(i => [i.name, i.canRead])], ['Payouts', 'Start with sess-0001', [['Match payouts', false], ['Why month end is late', false]]]);
  assert.equal((await priya('GET', '/sessions/ravi/sess-0001/turns')).status, 404);
  assert.equal((await asha('GET', at)).status, 404, 'an Admin neither');
  assert.deepEqual((await asha('GET', '/handoffs')).body.handoffs, []);
  assert.equal((await ravi('POST', `${at}/accept`)).status, 409, 'not by the giver');
  assert.equal((await priya('POST', `${at}/withdraw`)).status, 409);
  assert.equal((await priya('PATCH', at, { addSection: 'Early' })).status, 409);

  const done = await priya('POST', `${at}/accept`);
  assert.deepEqual([done.body.state, done.body.items.length, done.body.items[0].owner, done.body.items[0].recordedBy], ['accepted', 2, 'priya', 'ravi']);
  assert.equal((await priya('GET', '/me')).body.handoffsWaiting, 0);
  assert.equal((await priya('GET', '/sessions/priya/sess-0002/turns')).body.turns.length, 2, 'every turn');
  assert.equal((await priya('GET', '/sessions/priya/sess-0001')).body.group, null);
  assert.deepEqual((await ravi('GET', '/sessions')).body.sessions, []);
  assert.equal((await ravi('GET', '/groups')).body.groups[0].sessions, 0);

  // The giver reads on, changes nothing, until the new owner stops it.
  assert.equal((await ravi('GET', '/sessions/priya/sess-0001')).status, 200);
  assert.equal((await ravi('PATCH', '/sessions/sess-0001', { name: 'Mine' })).status, 404);
  await priya('POST', '/sessions/sess-0001/unshare', { with: ['ravi'] });
  await priya('PATCH', '/sessions/sess-0001', { name: 'New private name' });
  const after = (await ravi('GET', at)).body;
  assert.deepEqual(after.items.find(i => i.id === 'sess-0001'), { owner: 'priya', id: 'sess-0001', name: null, recordedBy: 'ravi', canRead: false, section: null });
  assert.equal((await priya('POST', `${at}/accept`)).status, 409, 'once');
});

test('who and what can be offered', async t => {
  const { push, ravi, priya } = await start(t);
  push('sess-0001', 'One'); push('sess-0002', 'Two', B); push('sess-0003', 'Hers', A, 'priya');
  const offer = (body?: object) => ravi('POST', '/handoffs', { to: 'priya', sessions: ['sess-0001'], ...body });
  assert.equal((await offer({ to: 'nobody' })).status, 400);
  assert.equal((await offer({ to: 'ravi' })).status, 400);
  assert.equal((await offer({ sessions: [] })).status, 400);
  assert.equal((await offer({ sessions: ['sess-0003'] })).status, 404, 'only one\'s own');
  const unreadable = await offer({ sessions: ['sess-0001', 'sess-0002'] });
  assert.equal(unreadable.status, 409);
  assert.match(unreadable.body.error, /priya cannot read repo-bbbb-2222/);
  const first = await offer();
  assert.equal(first.body.name, 'One', 'named after its work when it has no name');
  assert.equal((await offer()).status, 409, 'not twice at once');
  assert.equal((await ravi('POST', `/handoffs/${first.body.id}/withdraw`)).body.state, 'withdrawn');
  const second = await offer();
  assert.equal((await priya('POST', `/handoffs/${second.body.id}/decline`)).body.state, 'declined');
  assert.equal((await priya('POST', `/handoffs/${second.body.id}/accept`)).status, 409);
  assert.equal((await ravi('GET', '/sessions')).body.sessions.length, 2, 'nothing moved');
  for (const id of ['h-00000000', 'x', '..%2Fpeople']) assert.equal((await ravi('GET', `/handoffs/${id}`)).status, 404);
});

test('access lost while it waits: it cannot be accepted', async t => {
  const { app, push, asha, ravi, priya } = await start(t);
  push('sess-0001', 'One');
  const { id } = (await ravi('POST', '/handoffs', { to: 'priya', sessions: ['sess-0001'] })).body;
  await asha('PATCH', '/people/priya', { repos: [] });
  assert.equal((await priya('POST', `/handoffs/${id}/accept`)).status, 409);
  assert.equal(app.sessions.ownedBy('ravi').length, 1);
});

test('the new owner sorts the work into sections; only they can', async t => {
  const { push, ravi, priya } = await start(t);
  push('sess-0001', 'One'); push('sess-0002', 'Two');
  const { id } = (await ravi('POST', '/handoffs', { to: 'priya', sessions: ['sess-0001', 'sess-0002'] })).body, at = `/handoffs/${id}`;
  await priya('POST', `${at}/accept`);
  const x = (await priya('PATCH', at, { addSection: 'Ask finance' })).body.sections[0].id;
  assert.equal((await priya('PATCH', at, { addSection: 'ask FINANCE' })).status, 400);
  assert.equal((await priya('PATCH', at, { addSection: '<b>' })).status, 400);
  assert.equal((await ravi('PATCH', at, { addSection: 'His' })).status, 409);
  const sections = r => Object.fromEntries(r.body.items.map(i => [i.id, i.section]));
  assert.deepEqual(sections(await priya('PATCH', at, { move: { session: 'sess-0001', section: x } })), { 'sess-0001': x, 'sess-0002': null });
  assert.equal((await priya('PATCH', at, { move: { session: 'sess-0009', section: x } })).status, 404);
  assert.equal((await priya('PATCH', at, { move: { session: 'sess-0002', section: 'x-none' } })).status, 404);
  assert.equal((await priya('PATCH', at, { renameSection: { id: x, name: 'Finance' } })).body.sections[0].name, 'Finance');
  assert.deepEqual(sections(await priya('PATCH', at, { removeSection: x })), { 'sess-0001': null, 'sess-0002': null });
  assert.equal((await priya('PATCH', at, {})).status, 400);
});

test('stopped anywhere while accepting: nothing lost, and accepting again finishes it', async t => {
  for (let stopAt = 1; ; stopAt++) {
    const { app, push } = await start(t);
    push('sess-0001', 'One'); push('sess-0001', 'One'); push('sess-0002', 'Two');
    push('sess-0002', 'Hers already', A, 'priya');
    const priya = app.people.get('priya'), { id } = app.handoffs.offer(app.people.get('ravi')!, { to: 'priya', sessions: ['sess-0001', 'sess-0002'] });
    const kept = { put: app.shelf.put, write: app.shelf.write, delete: app.shelf.delete };
    let steps = 0, stopped = false;
    for (const k of Object.keys(kept)) app.shelf[k] = function (...args) { if (++steps === stopAt) { stopped = true; throw new TypeError('stopped'); } return kept[k].apply(this, args); };
    try { app.handoffs.accept(priya!, id); } catch (error) { if (!stopped) throw error; }
    Object.assign(app.shelf, kept);
    if (!stopped) { assert.ok(stopAt > 8); break; }
    if (app.handoffs.get(priya!, id).state === 'accepting') assert.throws(() => app.handoffs.close(app.people.get('ravi')!, id, 'withdrawn'), /being accepted/);
    const done = app.handoffs.get(priya!, id).state === 'accepted' ? app.handoffs.get(priya!, id) : app.handoffs.accept(priya!, id);
    assert.deepEqual(done.items.map(i => [i.id, i.name]), [['sess-0001', 'One'], ['sess-0002-2', 'Two']], `stopped at step ${stopAt}`);
    assert.equal(app.sessions.ownedBy('priya').length, 3);
    assert.deepEqual(app.shelf.list('sessions/ravi'), []);
  }
});

test('removing a person: offers end, their work arrives as a handoff, and earlier ones are not counted', async t => {
  const { app, join, push, asha, ravi, priya } = await start(t);
  for (const n of [1, 2, 3]) push(`sess-000${n}`, `Work ${n}`);
  const early = (await ravi('POST', '/handoffs', { to: 'priya', name: 'Early', sessions: ['sess-0001'] })).body.id;
  await priya('POST', `/handoffs/${early}/accept`);
  const open = (await ravi('POST', '/handoffs', { to: 'priya', name: 'Open', sessions: ['sess-0002'] })).body.id;

  const out = await asha('DELETE', '/people/ravi?to=priya');
  assert.equal(out.body.sessions, 2, 'the two that were still theirs');
  assert.equal((await priya('GET', `/handoffs/${open}`)).body.state, 'withdrawn');
  const mine = (await priya('GET', '/handoffs')).body.handoffs;
  assert.deepEqual(mine.map(h => [h.name, h.state]).sort(), [['Early', 'accepted'], ['Open', 'withdrawn'], ["ravi's work", 'accepted']]);
  const work = (await priya('GET', `/handoffs/${mine.find(h => h.name === "ravi's work").id}`)).body;
  assert.deepEqual(work.items.map(i => i.id), ['sess-0002', 'sess-0003']);
  assert.equal((await priya('PATCH', `/handoffs/${work.id}`, { addSection: 'First' })).status, 200);

  // Someone new under the same name sees none of it, and can be handed work of their own.
  const again = join('ravi', { repos: [A] });
  assert.deepEqual((await again('GET', '/handoffs')).body.handoffs, []);
  assert.equal((await again('GET', `/handoffs/${early}`)).status, 404);
  assert.deepEqual((await again('GET', '/sessions?scope=shared')).body.sessions, []);
  await asha('DELETE', '/people/priya?to=asha');
  assert.deepEqual(app.shelf.children('handoffs').length, 1, 'only the one Asha received is left');
});

test('a whole project in one step: everything of theirs there, the unseen only when they say so', async t => {
  const { app, push, ravi, priya } = await start(t);
  push('sess-0001', 'Shared'); push('sess-0002', 'Never seen'); push('sess-0003', 'Went with a commit'); push('sess-0004', 'Other project', B); push('sess-0005', 'Offered already');
  await ravi('POST', '/sessions/sess-0001/share', { with: ['asha'] }); await ravi('POST', '/sessions/sess-0005/share', { with: ['asha'] });
  await sendSession(app, 'sess-0003');
  const other = (await ravi('POST', '/handoffs', { to: 'priya', sessions: ['sess-0005'] })).body;
  assert.equal(other.project, undefined);
  const ready = (await ravi('GET', '/handoffs/ready')).body.sessions;
  assert.deepEqual(Object.fromEntries(ready.map(s => [s.id, s.unseen])), { 'sess-0001': false, 'sess-0002': true, 'sess-0003': false, 'sess-0004': true });

  assert.equal((await ravi('POST', '/handoffs', { to: 'priya', project: A, sessions: ['sess-0001'] })).status, 400);
  assert.match((await ravi('POST', '/handoffs', { to: 'asha', project: B })).body.error, /besides 1 that nobody else has seen/);
  const whole = (await ravi('POST', '/handoffs', { to: 'priya', project: A })).body;
  assert.deepEqual([whole.items.map(i => i.id).sort(), whole.leftOut, whole.project.repo], [['sess-0001', 'sess-0003'], [{ id: 'sess-0002', name: 'Never seen' }], A]);
  const seen = (await priya('GET', `/handoffs/${whole.id}`)).body;
  assert.equal(JSON.stringify(seen).includes('Never seen'), false, 'what was left out is for the giver only');
  await ravi('POST', `/handoffs/${whole.id}/withdraw`);
  const all = (await ravi('POST', '/handoffs', { to: 'priya', project: A, unseen: true })).body;
  assert.deepEqual([all.sessions, all.leftOut], [3, []]);
  assert.deepEqual((await priya('GET', `/handoffs/${all.id}/pulls`)).body, { groups: [], pulls: {}, silent: null }, 'no code host: nothing to sort by');
});

async function sendSession(app, id) {
  const repo = newRepo(), blob = gitText(repo, ['hash-object', '-w', '--stdin'], Buffer.from('{}'));
  const version = gitText(repo, ['commit-tree', gitText(repo, ['mktree'], `100644 blob ${blob}\tmeta.json\n`), '-m', 'v']);
  app.team.receive(A, objectsOf(repo, [version]), 'ravi');
  await app.team.send(A, [{ kind: 'session', id: `rec-1/${id}`, version }], [], 'ravi');
}
