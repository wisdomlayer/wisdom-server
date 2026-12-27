// Decisions among search results, and the check for close ones, over HTTP.
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { A, B, recording, start } from '../../test/helpers/recorded.ts';

const ID = '74387cab-0000-4000-8000-000000000001';
const LEAVE = { title: 'How do sessions leave the laptop?', alsoKnownAs: ['live sharing'], turnedDown: ['Sending every keystroke'] };
const point = (text: string, id?: number) => ({ ...(id ? { id } : {}), text, sources: [{ session: ID, turn: 1 }] });

/** Ravi proposes and approves; Asha reads the same project; Mina reads none. */
async function setup(t) {
  const { app } = await start(t), base = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1`;
  const as = name => {
    const { token } = app.people.addLaptop(name, 'decide');
    return async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
      const res = await fetch(`${base}/${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
  };
  const asha = as('asha'), ravi = as('ravi'), mina = as('mina');
  app.sessions.push('ravi', ID, recording(ID, 5, [['Stop the live sharing of sessions, it is a hassle', { says: 'Live sharing is gone.' }]]), { repo: A });
  for (const repo of [A, B]) app.decisions.setFolders({ ...app.people.get('ravi')!, admin: true }, repo, { '': ['ravi'] });
  const propose = (text, points, more = {}, repo = A) => ravi('POST', `repos/${repo}/proposals`, { base: 0, text: { ...text, points }, open: [{ session: ID, turn: 1 }], ...more });
  const approve = (p: number, draft = 1, repo = A) => ravi('POST', `repos/${repo}/proposals/${p}/approve`, { draft });
  const decide = async (text, points, more = {}, repo = A) => { const out = await propose(text, points, more, repo); assert.equal(out.status, 200, JSON.stringify(out.body)); assert.equal((await approve(out.body.proposal, 1, repo)).status, 200); return out.body.number; };
  const find = async (who, q: Record<string, string>) => (await who('GET', `search?${new URLSearchParams(q)}`)).body, decided = found => found.items.filter(i => i.level === 'decision').map(i => [i.ref, i.state, i.proposal]);
  return { app, asha, ravi, mina, propose, approve, decide, find, decided };
}

test('a decision is found first, by its words and its other names, with its state', async t => {
  const { asha, ravi, decide, find } = await setup(t);
  await decide(LEAVE, [point('Only when the owner pushes. Nothing is sent live.'), point('Possible secrets are replaced by default.')]);
  const live = await find(asha, { q: 'live sharing', repo: A });
  assert.deepEqual([live.items[0].level, live.items[0].ref, live.items[0].state, live.items[0].title, live.items[0].by], ['decision', 'D-1', 'current', LEAVE.title, 'ravi']);
  assert.deepEqual([live.items[0].snippet.where, live.items[0].snippet.text], ['also called', 'live sharing']);
  assert.ok((await find(ravi, { q: 'live sharing', repo: A })).items.some(i => i.level === 'session'), 'the turn it came from is there too, for who can read it');
  const secrets = (await find(asha, { q: 'are secrets replaced?' })).items[0];
  assert.deepEqual([secrets.ref, secrets.snippet.where, /replaced by default/.test(secrets.snippet.text)], ['D-1', 'says', true]);
  assert.equal((await find(asha, { q: 'keystroke' })).items[0].snippet.where, 'turned down');
  assert.deepEqual((await find(asha, { q: 'what does D-1 say', repo: A })).items[0].ref, 'D-1', 'named outright');

  assert.deepEqual((await find(asha, { q: 'live sharing', level: 'decision' })).items.map(i => i.ref), ['D-1']);
  assert.deepEqual((await find(asha, { q: 'live sharing', level: 'turn' })).items.filter(i => i.level === 'decision'), []);
  assert.deepEqual([(await find(asha, { q: 'live', by: 'mina', level: 'decision' })).total, (await find(asha, { q: 'live', by: 'ravi', level: 'decision' })).total, (await find(asha, { q: 'live', file: 'src', level: 'decision' })).total], [0, 1, 0]);
  assert.equal((await asha('GET', 'search?level=decision&by=ravi')).status, 400);
});

test('what is only proposed is found as that, and never as decided', async t => {
  const { asha, ravi, propose, approve, decide, find, decided } = await setup(t);
  await decide(LEAVE, [point('Only when the owner pushes.')]);
  assert.equal((await propose(LEAVE, [point('Continuously, like a broadcast.', 1)], { decision: 1, base: 1 })).status, 200);
  assert.deepEqual(decided(await find(asha, { q: 'broadcast' })), [['D-1', 'proposed', 2]]);
  assert.deepEqual(decided(await find(asha, { q: 'how do sessions leave the laptop' })), [['D-1', 'current', undefined], ['D-1', 'proposed', 2]], 'what holds comes first');
  await approve(2);
  assert.deepEqual(decided(await find(asha, { q: 'broadcast' })), [['D-1', 'current', undefined]]);
  assert.deepEqual(decided(await find(asha, { q: 'owner pushes' })), [], 'what it said before is not what it says');
  await propose({ title: 'Is there a quokka?' }, [point('A quokka, yes.')]);
  assert.deepEqual(decided(await find(asha, { q: 'quokka' })), [['D-2', 'proposed', 3]]);
  await ravi('POST', `repos/${A}/proposals/3/turn-down`, { reason: 'No.' });
  assert.deepEqual(decided(await find(asha, { q: 'quokka' })), []);
});

test('a decision that was replaced or deleted is not found, nor by anyone without the project', async t => {
  const { app, asha, ravi, mina, decide, find, decided } = await setup(t);
  await decide({ title: 'Which mascot?' }, [point('A quokka.')]);
  await decide({ title: 'Which mascot now?' }, [point('A wombat.')], { considered: [{ decision: 1, version: 1, as: 'replaces' }] });
  assert.deepEqual([decided(await find(asha, { q: 'quokka' })), decided(await find(asha, { q: 'mascot' }))], [[], [['D-2', 'current', undefined]]]);
  await decide({ title: 'Which secret mascot?' }, [point('A numbat.')], {}, B);
  assert.deepEqual([decided(await find(ravi, { q: 'numbat' })), (await find(asha, { q: 'numbat' })).total, (await find(asha, { q: 'numbat' })).nowhere], [[['D-1', 'current', undefined]], 0, ['numbat']]);
  assert.equal((await mina('GET', 'search?q=mascot')).status, 403);
  app.decisions.delete({ ...app.people.get('ravi')!, admin: true }, A, 2);
  assert.deepEqual([decided(await find(asha, { q: 'wombat' })), decided(await find(asha, { q: 'quokka' }))], [[], [['D-1', 'current', undefined]]], 'and what it had replaced holds again');
});

test('leaving out a close decision is refused, with what is needed to answer; and once more when it is approved', async t => {
  const { ravi, propose, approve, decide } = await setup(t);
  await decide(LEAVE, [point('Only when the owner pushes. Nothing is sent live.'), point('Possible secrets are replaced by default.')]);
  const watch = { title: 'Can a teammate watch a session while it is recorded?' }, points = [point('Yes, a shared session is sent live.')];
  const refused = await propose(watch, points);
  assert.deepEqual([refused.status, refused.body.detail], [409, { close: [{ number: 1, version: 1, title: LEAVE.title, points: [{ id: 1, text: 'Only when the owner pushes. Nothing is sent live.' }] }] }]);
  assert.equal((await propose(watch, points, { considered: [{ decision: 1, version: 2, as: 'unrelated' }] })).status, 409, 'a version nobody could have read');
  const sent = await propose(watch, points, { considered: [{ decision: 1, version: 1, as: 'conflicts-with' }] });
  assert.deepEqual([sent.status, sent.body.proposals[0].drafts[0].links], [200, [{ type: 'conflicts-with', to: 'D-1' }]]);

  // D-1 changes meanwhile: whoever proposed looks at it again, and then an owner may still approve.
  assert.equal((await propose(LEAVE, [point('Only by a push. Nothing at all is sent live.', 1), point('Possible secrets are replaced by default.', 2)], { decision: 1, base: 1 })).status, 200);
  await approve(sent.body.proposal + 1);
  const late = await approve(sent.body.proposal);
  assert.deepEqual([late.status, late.body.detail.close[0].version], [409, 2]);
  assert.equal((await ravi('PUT', `repos/${A}/proposals/${sent.body.proposal}`, { base: 0, text: { ...watch, points }, considered: [{ decision: 1, version: 2, as: 'conflicts-with' }] })).status, 200);
  assert.equal((await approve(sent.body.proposal, 2)).status, 200);
  assert.equal((await propose({ title: 'Which font?' }, [point('The system one.')])).status, 200, 'nothing close, nothing asked');
});
