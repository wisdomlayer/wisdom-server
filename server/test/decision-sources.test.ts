// Sources and links of decisions, against sessions as Wisdom records them (test/helpers/recorded.ts).
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { A, B, KEY, names, recording, refs, start } from '../../test/helpers/recorded.ts';

const ID = '74387cab-0000-4000-8000-000000000001', PRIVATE = '5e0b1c2d-0000-4000-8000-000000000002';
const everything = dir => readdirSync(dir).map(name => { const path = join(dir, name); return statSync(path).isDirectory() ? everything(path) : readFileSync(path, 'utf8'); }).join('\n');
const from = (...sources) => ({ text: 'Refund once.', sources: sources.map(([session, turn]) => ({ session, turn })) });

/** Ravi proposes, Asha (an Admin) and Ravi own the top; sess-0001 went with commits, and Ravi has a private one. */
async function setup(t) {
  const { app, gh } = await start(t), base = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1`;
  const as = name => {
    const { token } = app.people.addLaptop(name, 'decide');
    return async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any; text: string }> => {
      const res = await fetch(`${base}/${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }), text = await res.text();
      return { status: res.status, body: JSON.parse(text), text };
    };
  };
  const asha = as('asha'), ravi = as('ravi'), mina = as('mina');
  await asha('PUT', `repos/${A}/decision-folders`, { folders: { '': ['asha', 'ravi'] } });
  app.sessions.push('ravi', PRIVATE, recording(PRIVATE, 5, [['A quokka asked this'], ['Then a wombat did', { says: 'It is a numbat.' }]]), { repo: A });
  const propose = (title, point, more: any = {}) => { const { decision, base = 0, considered = [], ...text } = more; return ravi('POST', `repos/${A}/proposals`, { decision, base, considered, open: [{ session: PRIVATE, turn: 2 }], text: { title, points: [point], ...text } }); };
  const decide = async (title, point, more = {}) => { const out = await propose(title, point, more); assert.equal(out.status, 200, out.text); assert.equal((await ravi('POST', `repos/${A}/proposals/${out.body.proposal}/approve`, { draft: 1 })).status, 200); return out.body.number; };
  return { app, gh, asha, ravi, mina, propose, decide, get: async (who, n) => (await who('GET', `repos/${A}/decisions/${n}`)).body };
}

test('a source is a turn the proposer can open; the start of its session\'s id is enough, and the whole of it is kept', async t => {
  const { app, asha, propose } = await setup(t);
  assert.equal((await propose('No such session?', from(['99999999-aaaa', 1]))).status, 409);
  const beyond = await propose('No such turn?', from(['sess-0001', 3]));
  assert.deepEqual([beyond.status, /not on the server, or not yours to read: t3 of session sess-000/.test(beyond.body.error)], [409, true]);
  const notHers = await asha('POST', `repos/${A}/proposals`, { base: 0, text: { title: 'Not hers?', points: [from([PRIVATE, 2])] } });
  const never = await asha('POST', `repos/${A}/proposals`, { base: 0, text: { title: 'Not hers?', points: [from([PRIVATE.replace('0002', '0009'), 2])] } });
  assert.deepEqual([notHers.status, notHers.text.replaceAll('0002', '0009')], [409, never.text], 'a private session and none at all: the same answer');

  const ok = await propose('Which turn?', from(['5e0b1c2d', 2], [PRIVATE, 2], ['sess-0001', 1]));
  assert.deepEqual(ok.body.proposals[0].drafts[0].points[0].sources, [{ session: PRIVATE, turn: 2 }, { session: 'sess-0001', turn: 1 }], 'each once');
  app.sessions.push('ravi', '5e0b1c2d-other', recording('5e0b1c2d-other', 6, [['Another']]), { repo: A });
  const two = await propose('Which one?', from(['5e0b1c2d', 1]));
  assert.deepEqual([two.status, /could be .*write more of it/.test(two.body.error)], [400, true]);
});

test('a session of another project stays closed: each reader sees the turns they can open, and of the others nothing', async t => {
  const { app, asha, ravi, mina, propose, get } = await setup(t);
  app.sessions.push('ravi', PRIVATE, recording(PRIVATE, 5, [['A quokka asked this'], ['Then a wombat did', { says: 'It is a numbat.' }], ['Elsewhere']]), { repo: B });
  const sent = (await propose('Who asked?', from([PRIVATE, 2], ['sess-0001', 1]))).body;
  assert.deepEqual(sent.ownersCannotOpen, [{ owner: 'asha', turns: [{ session: PRIVATE, turn: 2 }] }], 'the proposer is told');

  const [first, second] = (await get(ravi, 1)).turns;
  assert.deepEqual([first.request, first.by, first.open], ['Then a wombat did', 'ravi', { owner: 'ravi', id: PRIVATE }]);
  assert.deepEqual([second.request, second.by, second.open.recorder, !!second.at], ['Add a key per refund', 'Ravi K', 'recorder-1', true]);
  const hers = await asha('GET', `repos/${A}/proposals/1`);
  assert.deepEqual(hers.body.turns.map(x => x.session), ['sess-0001']);
  for (const at of ['decisions/1', 'decisions?state=all', 'decisions-export']) assert.doesNotMatch((await asha('GET', `repos/${A}/${at}`)).text, /wombat|quokka|numbat/, at);
  assert.equal((await mina('GET', `repos/${A}/decisions/1`)).status, 404);
  assert.deepEqual(app.events.day(app.events.days().at(-1)!).filter(e => e.what === 'search').at(-1)!.read, ['recorder-1/sess-0001'], 'what was read of whose session is in the log');
  assert.equal((await ravi('GET', `sessions/ravi/${PRIVATE}`)).body.opened, undefined);
});

test('a deleted session leaves no word in the decision, and what was approved stays', async t => {
  const { app, ravi, decide, get } = await setup(t);
  const n = await decide('Is it kept?', from([PRIVATE, 2]));
  assert.equal((await get(ravi, n)).turns.length, 1);
  assert.equal((await ravi('DELETE', `sessions/${PRIVATE}`)).status, 200);
  const after = await get(ravi, n);
  assert.deepEqual([after.state, after.turns, after.versions[0].points[0].sources], ['current', [], [{ session: PRIVATE, turn: 2 }]]);
  assert.doesNotMatch(everything(join(app.shelf.root, 'decisions')) + everything(join(app.shelf.root, 'events')), /wombat|quokka|numbat/);
  // A point left as it was is not asked for its source again.
  const change = await ravi('POST', `repos/${A}/proposals`, { decision: n, base: 1, text: { title: 'Is it kept?', points: [{ id: 1, ...from([PRIVATE, 2]) }, from(['sess-0001', 1])] } });
  assert.equal(change.status, 200, change.text);
});

test('a source stays right when its session gets another owner', async t => {
  const { app, asha, decide, get } = await setup(t);
  const n = await decide('Whose is it now?', from([PRIVATE, 2]));
  app.departure.remove('ravi', { to: ['asha'], by: 'setup' });
  const [turn] = (await get(asha, n)).turns;
  assert.deepEqual([turn.request, turn.by, turn.open.owner], ['Then a wombat did', 'ravi', 'asha'], 'who asked it is still who asked it');
});

test('a decision leads to its turns, what it replaced, what replaced it, and what carries it out', async t => {
  const { gh, asha, ravi, mina, propose, decide, get } = await setup(t), links = async (who, of, repo?) => (await who('GET', `links?${new URLSearchParams({ of, ...(repo ? { repo } : {}) })}`));
  await decide('Which key?', from(['sess-0001', 1]));
  const two = await decide('Which key now?', from(['sess-0001', 2], [PRIVATE, 1]), { considered: [{ decision: 1, version: 1, as: 'replaces' }], links: [{ type: 'carried-out-by', to: '#12' }, { type: 'carried-out-by', to: '#77' }] });
  const found = (await links(ravi, `D-${two}`, A)).body;
  assert.deepEqual([found.item.level, found.item.ref, found.item.title, found.item.state, found.item.by], ['decision', 'D-2', 'Which key now?', 'current', 'ravi']);
  assert.deepEqual([names(found.down), names(found.up), refs(found.earlier), refs(found.later)], [['turn sess-0001/t2', `turn ${PRIVATE}/t1`], ['pull #12', 'pull #77'], ['D-1'], []]);
  assert.deepEqual([found.up.items[0].title, found.up.items[0].state, found.up.items[1].title], ['Refund once', 'merged', 'Pull request #77']);
  assert.deepEqual(names((await links(asha, 'd-2')).body.down), ['turn sess-0001/t2', `turn ${PRIVATE}/t1`], 'the session came with it; found without naming the project');
  const old = (await links(ravi, 'D-1')).body;
  assert.deepEqual([old.item.state, refs(old.later)], ['replaced', ['D-2']]);
  assert.deepEqual([(await links(mina, 'D-1')).status, (await links(ravi, 'D-9')).status], [403, 404]);

  // The other side of a link, and a proposal that would replace this one: a warning to whoever reads it.
  await decide('Who sends it?', from(['sess-0001', 1]), { considered: [{ decision: 2, version: 1, as: 'relies-on' }] });
  await propose('Which key at last?', from(['sess-0001', 1]), { considered: [{ decision: 2, version: 1, as: 'replaces' }, { decision: 3, version: 1, as: 'unrelated' }] });
  assert.deepEqual((await get(asha, 2)).linkedFrom, [{ type: 'relies-on', from: 'D-3', title: 'Who sends it?' }, { type: 'replaces', from: 'D-4', title: 'Which key at last?', proposal: 4 }]);
  await asha('DELETE', `repos/${A}/decisions/1`);
  assert.deepEqual(refs((await links(ravi, 'D-2')).body.earlier), [], 'deleted: not there any more');
  gh.down = true;
  assert.equal((await get(ravi, 2)).turns.length, 2);
});
