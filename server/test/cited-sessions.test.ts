// The sessions a decision cites go with it, each up to the last turn cited, and a person's
// list of sessions that decisions cite.
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { A, REC, recording, start } from '../../test/helpers/recorded.ts';

const ONE = '5e0b1c2d-0000-4000-8000-000000000002', HERS = '91e3f03d-0000-4000-8000-000000000003';
const TURNS: Parameters<typeof recording>[2] = [['A quokka asked this'], ['Then a wombat did', { says: 'It is a numbat.' }], ['A platypus, privately']];
const from = (...sources) => ({ text: 'Refund once.', sources: sources.map(([session, turn]) => ({ session, turn })) });
const AT = `repos/${A}`;

/** Asha owns the top; Ravi has a private session of three turns; Mina reads nothing here. */
async function setup(t) {
  const { app } = await start(t);
  app.httpServer.keepAliveTimeout = 120_000;  // git runs in this process too: see helpers/git.ts
  const base = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1`;
  const as = name => {
    const { token } = app.people.addLaptop(name, 'decide');
    return async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any; text: string }> => {
      const res = await fetch(`${base}/${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }), text = await res.text();
      return { status: res.status, body: /json/.test(res.headers.get('content-type')!) ? JSON.parse(text) : undefined, text };
    };
  };
  app.decisions.setFolders(app.people.get('asha')!, A, { '': ['asha'] });
  app.sessions.push('ravi', ONE, recording(ONE, 5, TURNS), { repo: A, name: 'My own words for it' });
  app.sessions.setAttributes({ name: 'ravi' }, ONE, { tags: ['secret-tag'] });
  const ravi = as('ravi'), propose = (title, points, more = {}) => ravi('POST', `${AT}/proposals`, { base: 0, text: { title, points }, ...more });
  const files = (owner = 'ravi', id = ONE) => { try { return readdirSync(join(app.shelf.root, 'sessions', owner, id)).filter(f => f.endsWith('.wisdom-share')).length; } catch { return 0; } };
  return { app, asha: as('asha'), ravi, mina: as('mina'), propose, files };
}

describe('sessions with a decision', { concurrency: 4 }, () => {
test('nothing is sent until the proposer says that the session may go, up to that turn', async t => {
  const { app, asha, ravi, propose, files } = await setup(t), heard: any[] = [];
  app.events.on(e => heard.push(e));
  const refused = await propose('Which?', [from([ONE.slice(0, 8), 1], [ONE, 2], ['sess-0001', 1])]);
  assert.deepEqual([refused.status, refused.body.detail], [409, { sessions: { toOpen: [{ session: ONE, turn: 2, name: 'My own words for it' }] } }], 'once, at its last turn; what went with commits is there already');
  assert.equal((await propose('Which?', [from([ONE, 2])], { open: [{ session: ONE, turn: 1 }] })).status, 409, 'agreed to less than it needs');
  assert.equal((await propose('Which?', [from([ONE, 2])], { open: 'all' })).status, 400);
  assert.deepEqual([(await asha('GET', `sessions/ravi/${ONE}`)).status, (await ravi('GET', `${AT}/decisions?state=all`)).body.decisions, heard.length, files()], [404, [], 0, 1]);

  const sent = await propose('Which?', [from([ONE, 2])], { open: [{ session: ONE, turn: 3 }] });
  assert.deepEqual([sent.status, sent.body.ownersCannotOpen], [200, undefined]);
  assert.deepEqual(heard.filter(e => e.what === 'session-open').map(e => [e.by, e.session, e.turn]), [['ravi', `ravi/${ONE}`, 2]], 'only as far as it is cited');
});

test('everyone in the project reads it up to that turn, and nothing after it or of what its owner says of it', async t => {
  const { asha, ravi, mina, propose } = await setup(t), at = `sessions/ravi/${ONE}`;
  await propose('Which?', [from([ONE, 2])], { open: [{ session: ONE, turn: 2 }] });
  const s = (await asha('GET', at)).body;
  assert.deepEqual([s.name, s.tags, s.intent, s.sharedWith, s.recorded.turns, s.opened.turn, s.versions, s.recordedBy], ['A quokka asked this', [], null, [], 2, 2, 1, 'ravi']);
  assert.deepEqual((await asha('GET', `${at}/turns`)).body.turns.map(x => x.request), ['A quokka asked this', 'Then a wombat did']);
  assert.deepEqual([(await asha('GET', `${at}/turns/2`)).body.reply, (await asha('GET', `${at}/turns/3`)).status, (await asha('GET', `${at}/file?version=2`)).status], ['It is a numbat.', 404, 404]);
  assert.deepEqual((await asha('GET', `${AT}/decisions/1`)).body.turns.map(x => [x.request, x.open]), [['Then a wombat did', { owner: 'ravi', id: ONE }]]);
  const found = await asha('GET', 'search?q=wombat'), hidden = await asha('GET', 'search?q=platypus');
  assert.ok(found.body.total > 0);
  assert.equal(hidden.body.total, 0);
  for (const path of [at, `${at}/turns`, 'search?q=quokka', `links?of=${ONE}`]) assert.doesNotMatch((await asha('GET', path)).text, /platypus|own words|secret-tag/, path);
  for (const [method, end, body] of [['POST', '/share', { with: ['mina'] }], ['PATCH', '', { name: 'x' }], ['DELETE', '']] as const) assert.equal((await asha(method, `sessions/${ONE}${end}`, body)).status, 404, method);
  assert.deepEqual((await asha('GET', 'sessions?scope=shared')).body.sessions, [], 'nobody shared it with Asha');
  for (const path of [at, `${at}/turns`, `${at}/file`]) assert.ok([403, 404].includes((await mina('GET', path)).status), path);
  const own = (await ravi('GET', at)).body;
  assert.deepEqual([own.name, own.recorded.turns, own.opened.turn], ['My own words for it', 3, 2], 'its owner sees all of it, and what is open');
});

test('the file everyone may read holds no word of what came later', async t => {
  const { app, propose } = await setup(t);
  await propose('Which?', [from([ONE, 2])], { open: [{ session: ONE, turn: 2 }] });
  const text = zlib.gunzipSync(app.sessions.version({ name: 'asha' }, 'ravi', ONE).bytes).toString();
  assert.match(text, /wombat/);
  assert.doesNotMatch(text, /platypus/);
});

test('it opens further when a later turn is cited, never less; and closes when it is deleted', async t => {
  const { asha, ravi, propose, files } = await setup(t), at = `sessions/ravi/${ONE}`, open = async () => (await asha('GET', at)).body.recorded?.turns;
  await propose('Which?', [from([ONE, 1])], { open: [{ session: ONE, turn: 1 }] });
  assert.deepEqual([await open(), files()], [1, 2]);
  assert.equal((await ravi('PUT', `${AT}/proposals/1`, { base: 0, text: { title: 'Which?', points: [from([ONE, 2])] } })).status, 409, 'a later turn is asked for again');
  assert.equal((await ravi('PUT', `${AT}/proposals/1`, { base: 0, text: { title: 'Which?', points: [from([ONE, 2])] }, open: [{ session: ONE, turn: 2 }] })).status, 200);
  assert.deepEqual([await open(), files()], [2, 2], 'the shorter one is gone');
  assert.equal((await propose('Again?', [from([ONE, 1])])).status, 200, 'open already: nothing to ask');
  assert.equal(await open(), 2);
  assert.equal((await propose('All of it?', [from([ONE, 3])], { open: [{ session: ONE, turn: 3 }] })).status, 200);
  assert.deepEqual([await open(), files()], [3, 1], 'the whole of it is the version itself');
  await ravi('DELETE', `sessions/${ONE}`);
  assert.deepEqual([(await asha('GET', at)).status, files(), (await asha('GET', 'search?q=wombat')).body.total, (await asha('GET', `${AT}/decisions/1`)).body.turns], [404, 0, 0, []]);
});

test('a push afterwards opens nothing more, and takes out what was replaced since', async t => {
  const { app, asha, propose, files } = await setup(t), at = `sessions/ravi/${ONE}/turns/2`;
  await propose('Which?', [from([ONE, 2])], { open: [{ session: ONE, turn: 2 }] });
  const kept = turns => { const bytes = recording(ONE, 5, turns), [head, ...rest] = zlib.gunzipSync(bytes).toString().split('\n'); return zlib.gzipSync([JSON.stringify({ ...JSON.parse(head), keptFindings: 1 }), ...rest].join('\n')); };
  app.sessions.push('ravi', ONE, recording(ONE, 5, [TURNS[0], ['Then a wombat did', { says: 'It is a [replaced].' }], TURNS[2], ['A bilby']]), { repo: A });
  assert.equal((await asha('GET', at)).body.reply, 'It is a [replaced].');
  assert.deepEqual([(await asha('GET', `sessions/ravi/${ONE}/turns`)).body.turns.length, files()], [2, 3]);
  app.sessions.push('ravi', ONE, kept([...TURNS, ['A bilby'], ['A dingo']]), { repo: A });
  assert.equal((await asha('GET', at)).body.reply, 'It is a [replaced].', 'never from a push that kept its secrets');
  const refused = await propose('More?', [from([ONE, 5])], { open: [{ session: ONE, turn: 5 }] });
  assert.deepEqual([refused.status, refused.body.detail.sessions.secrets?.map(s => s.turn), refused.body.detail.sessions.toOpen], [409, [5], undefined]);
});

test('someone else\'s session is for its owner to open; one that nobody here can read is only missing', async t => {
  const { app, asha, ravi, propose } = await setup(t);
  app.sessions.push('asha', HERS, recording(HERS, 6, TURNS), { repo: A });
  assert.deepEqual((await propose('Hers?', [from([HERS, 1])], { open: [{ session: HERS, turn: 1 }] })).body.detail.sessions, { missing: [{ session: HERS, turn: 1 }] });
  await asha('POST', `sessions/${HERS}/share`, { with: ['ravi'] });
  const refused = await propose('Hers?', [from([HERS, 1])], { open: [{ session: HERS, turn: 1 }] });
  assert.deepEqual([refused.status, refused.body.detail.sessions.others], [409, [{ session: HERS, turn: 1, name: 'A quokka asked this', owner: 'asha' }]]);
  await asha('POST', 'sessions/copy', { sessions: [HERS], to: ['ravi'] });
  assert.equal((await propose('Hers?', [from([HERS, 1])], { open: [{ session: HERS, turn: 1 }] })).status, 200, 'a copy is Ravi\'s own');
  assert.equal((await ravi('GET', `${AT}/decisions/1`)).body.turns[0].open.owner, 'ravi');
});

test('a refusal for another reason comes first, and opens nothing', async t => {
  const { app, asha, ravi, propose } = await setup(t), open = [{ session: ONE, turn: 1 }];
  const words = [{ text: 'Sessions leave the laptop only when the owner pushes them.', sources: [{ session: 'sess-0001', turn: 1 }] }];
  await propose('How do sessions leave the laptop?', words);
  await asha('POST', `${AT}/proposals/1/approve`, { draft: 1 });
  const close = await propose('When do sessions leave the laptop?', [{ ...words[0], sources: [{ session: ONE, turn: 1 }] }]);
  assert.deepEqual(Object.keys(close.body.detail), ['close'], 'so that the person is asked about sessions once, when all else is right');
  await propose('When do sessions leave the laptop?', [{ ...words[0], sources: [{ session: ONE, turn: 1 }] }], { open });
  assert.equal(app.sessions.get({ name: 'ravi' }, 'ravi', ONE).opened, undefined);
  assert.equal((await asha('GET', `sessions/ravi/${ONE}`)).status, 404);
  assert.equal((await ravi('GET', 'me')).status, 200);
});

test('what is open stays open under a new owner', async t => {
  const { app, asha, ravi, propose, files } = await setup(t);
  await propose('Which?', [from([ONE, 2])], { open: [{ session: ONE, turn: 2 }] });
  app.sessions.transfer('ravi', ONE, 'asha', 'asha');
  assert.deepEqual([files(), files('asha'), (await ravi('GET', `sessions/asha/${ONE}/turns`)).body.turns.length], [0, 2, 2]);
  assert.equal((await asha('GET', `sessions/asha/${ONE}/turns`)).body.turns.length, 3);
});

test('in your decisions: private ones and those in commits, with what cites them now', async t => {
  const { app, asha, ravi, mina, propose } = await setup(t), list = async who => (await who('GET', 'sessions?scope=decisions')).body.sessions;
  assert.deepEqual(await list(ravi), []);
  await propose('Which?', [from([ONE, 2], ['sess-0001', 1]), from([ONE, 1])], { open: [{ session: ONE, turn: 2 }] });
  const [mine, went] = await list(ravi);
  assert.deepEqual([mine.id, mine.name, mine.repoName, mine.open, mine.opened.turn], [ONE, 'My own words for it', 'acme/payments', { owner: 'ravi', id: ONE }, 2]);
  assert.deepEqual(mine.decisions, [{ repo: A, repoName: 'acme/payments', number: 1, proposal: 1, title: 'Which?', turns: [1, 2] }]);
  assert.deepEqual([went.id, went.open, went.decisions[0].turns], ['sess-0001', { repo: A, recorder: REC, id: 'sess-0001' }, [1]]);
  assert.deepEqual([await list(asha), (await mina('GET', 'sessions?scope=decisions')).body.sessions ?? []], [[], []], 'only one\'s own');

  await asha('POST', `${AT}/proposals/1/approve`, { draft: 1 });
  assert.equal((await list(ravi))[0].decisions[0].proposal, undefined, 'decided now');
  await ravi('POST', `${AT}/proposals`, { decision: 1, base: 1, text: { title: 'Which?', points: [{ id: 1, ...from(['sess-0001', 1]) }] } });
  assert.deepEqual((await list(ravi)).find(s => s.id === 'sess-0001').decisions.map(d => [d.number, d.proposal]), [[1, undefined], [1, 2]], 'and the change to it that cites the same session');
  await asha('POST', `${AT}/proposals/2/approve`, { draft: 1 });
  assert.deepEqual((await list(ravi)).map(s => s.id), ['sess-0001'], 'what it no longer rests on is not there');
});
});
