import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { folderShelf } from '../src/shelf/folder.ts';
import { shareFile, tempDir } from '../../test/helpers/git.ts';
import { KNOWN } from './data/close-decisions.ts';

const REPO = 'repo-aaaa-1111', AT = `/v1/repos/${REPO}`, SESSION = 'd49ef98a-0000-4000-8000-000000000001';
const everything = dir => readdirSync(dir).map(name => { const path = join(dir, name); return statSync(path).isDirectory() ? everything(path) : readFileSync(path, 'utf8'); }).join('\n');
/** This project's own rules as an agent would group them: some with a turn, some with only a day, some with nothing. */
const GO = [{ session: SESSION, turn: 1 }];  // its sender agreed that this session goes with it
const OURS = KNOWN.map(({ n, title, points, aka }) => ({ title, folder: n % 2 ? 'server' : 'sessions', alsoKnownAs: aka, points: points.map((text, i) => ({ text, sources: [[{ session: 'd49ef98a', turn: 1 }], [{ note: 'session of 2026-12-13' }], undefined][(n + i) % 3] })) }));

/** Asha is an Admin and sends; Priya owns both folders, Ravi one; Max has no access. */
async function start(t) {
  const dir = tempDir('we-import-'), app = createApp(dir);
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const base = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`;
  const join = (name, options) => {
    const { token } = app.people.add(name, options);
    return async (method: string, at: string, body?: unknown): Promise<{ status: number; body: any; text: string }> => {
      const res = await fetch(base + at, { method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }), text = await res.text();
      return { status: res.status, body: JSON.parse(text), text };
    };
  };
  const asha = join('asha', { admin: true, repos: [REPO] }), priya = join('priya', { repos: [REPO] }), ravi = join('ravi', { repos: [REPO] }), max = join('max', { repos: ['repo-other-222'] });
  app.sessions.push('asha', SESSION, shareFile(SESSION), { repo: REPO });
  await asha('PUT', `${AT}/decision-folders`, { folders: { '': ['asha'], server: ['priya'], sessions: ['priya', 'ravi'] } });
  return { app, dir, asha, priya, ravi, max };
}

test('what a team has decided comes in with one approval; brought in again it adds nothing', async t => {
  const { asha, priya, ravi } = await start(t), waiting = async who => (await who('GET', '/v1/me')).body.decisionsWaiting;
  const sent = await asha('POST', `${AT}/decision-imports`, { open: GO, decisions: OURS, leftOut: [{ text: 'Build one feature at a time', why: 'How we work, not how the product is' }] });
  assert.equal(sent.status, 200, sent.text);
  const { id } = sent.body, at = `${AT}/decision-imports/${id}`;
  assert.deepEqual([sent.body.state, sent.body.draft, sent.body.mayApprove, sent.body.decisions.length, sent.body.leftOut.length], ['open', 1, false, 20, 1]);
  assert.deepEqual([await waiting(priya), await waiting(ravi)], [1, 0], 'it waits for who owns every folder in it');
  assert.deepEqual((await priya('GET', `${AT}/decisions?state=all`)).body.decisions, [], 'nothing holds yet');
  const near = (await priya('GET', at)).body.decisions.flatMap((d, n) => d.close.map(c => [n + 1, c.item]));
  assert.ok(near.length && near.length <= 10 && near.every(([a, b]) => near.some(([c, d]) => c === b && d === a)), 'near ones in it are named by their place, in pairs');

  assert.equal((await ravi('POST', `${at}/approve`, { draft: 1 })).status, 403, 'owns one folder of two');
  const done = await priya('POST', `${at}/approve`, { draft: 1 });
  assert.deepEqual([done.status, done.body.state, done.body.made.length, done.body.made[0], done.body.decisions, done.body.leftOut], [200, 'approved', 20, 'D-1', [], []]);
  const all = (await priya('GET', `${AT}/decisions`)).body.decisions;
  assert.deepEqual([all.length, all[0].version.by, all[0].version.approvedBy, all[0].version.import, all[0].version.points[0].sources], [20, 'asha', 'priya', id, [{ note: 'session of 2026-12-13' }]]);
  assert.deepEqual(all.flatMap(d => d.version.points.flatMap(p => p.sources)).find(s => s.session), { session: SESSION, turn: 1 }, 'a turn is kept under its whole id');
  assert.deepEqual([(await priya('POST', `${at}/approve`, { draft: 1 })).status, await waiting(priya)], [409, 0], 'once');

  const again = await asha('POST', `${AT}/decision-imports`, { open: GO, decisions: [...OURS, { title: 'Which mascot?', folder: 'server', points: [{ text: 'A quokka.' }] }] });
  assert.deepEqual([again.body.decisions[0].already, again.body.decisions[20].already], ['D-1', undefined]);
  const second = await priya('POST', `${AT}/decision-imports/${again.body.id}/approve`, { draft: 1 });
  assert.deepEqual(second.body.made, ['D-21'], 'only what is new');
  assert.equal((await priya('GET', `${AT}/decisions`)).body.decisions.length, 21);
});

test('the owner has the grouping changed, and approves only the draft they read', async t => {
  const { asha, priya, ravi } = await start(t), one = (title, text, folder = 'server') => ({ title, folder, points: [{ text }] });
  const { id } = (await asha('POST', `${AT}/decision-imports`, { decisions: [one('One?', 'First.'), one('Two?', 'Second.')] })).body, at = `${AT}/decision-imports/${id}`;
  const read = (await priya('GET', at)).body;
  assert.equal((await ravi('PUT', at, read)).status, 403);
  const changed = await priya('PUT', at, { ...read, decisions: [{ ...read.decisions[0], points: [...read.decisions[0].points, ...read.decisions[1].points] }] });
  assert.deepEqual([changed.status, changed.body.draft, changed.body.decisions[0].points.map(p => p.id)], [200, 2, [1, 2]], 'what was read can be sent back');
  const old = await priya('POST', `${at}/approve`, { draft: 1 });
  assert.deepEqual([old.status, old.body.detail], [409, { draft: 2 }]);
  assert.deepEqual((await priya('POST', `${at}/approve`, { draft: 2 })).body.made, ['D-1']);
  // A point brought in without a source stays as it is; changed, it needs one like any other.
  const change = points => asha('POST', `${AT}/proposals`, { decision: 1, base: 1, text: { title: 'One?', points }, open: GO }), kept = { id: 1, text: 'First.' }, turn = [{ session: SESSION, turn: 1 }];
  assert.equal((await change([kept, { id: 2, text: 'Second, changed.' }])).status, 400);
  assert.equal((await change([kept, { id: 2, text: 'Second, changed.', sources: turn }])).status, 200);
});

test('an import that stops halfway is finished by approving again, with no decision twice', async t => {
  const { app, dir, asha } = await start(t), admin = app.people.get('asha')!, priya = app.people.get('priya')!;
  for (let stopAt = 1; stopAt <= 8; stopAt++) {
    const { id } = (await asha('POST', `${AT}/decision-imports`, { decisions: [1, 2, 3].map(n => ({ title: `Round ${stopAt}, question ${n}?`, folder: 'server', points: [{ text: `Answer ${stopAt}.${n}` }] })) })).body;
    let writes = 0, stopped = false;
    const write = app.shelf.write;
    app.shelf.write = function (...args) { if (++writes === stopAt) { stopped = true; throw new Error('stopped'); } return write.apply(this, args); };
    try { app.decisions.imports.approve(priya, REPO, id, 1); } catch (error) { if ((error as Error).message !== 'stopped') throw error; }
    app.shelf.write = write;
    if (stopped) app.decisions.imports.approve(priya, REPO, id, 1);
    const mine = app.decisions.toFind(admin, REPO).filter(x => x.d.versions[0].title.startsWith(`Round ${stopAt},`));
    assert.deepEqual(mine.map(x => x.d.versions.length), [1, 1, 1], `stopped at write ${stopAt}`);
    assert.equal(app.decisions.imports.get(admin, REPO, id).state, 'approved');
  }
  const numbers = app.decisions.toFind(admin, REPO).map(x => x.d.number);
  assert.deepEqual([numbers.length, new Set(numbers).size], [24, 24]);
  assert.equal(folderShelf(dir).children(`decisions/${REPO}/imports`).length, 8);
});

test('a decision of a half approved import is not deleted: finishing it would bring it back', async t => {
  const { app, dir, asha, priya } = await start(t), one = (title, text) => ({ title, folder: 'server', points: [{ text }] });
  const { id } = (await asha('POST', `${AT}/decision-imports`, { decisions: [one('Is it a quokka?', 'A quokka.'), one('Or a wombat?', 'No.')] })).body, at = `${AT}/decision-imports/${id}`;
  const write = app.shelf.write;
  app.shelf.write = function (...args) { if (args[0].endsWith('/2.json')) throw new Error('stopped'); return write.apply(this, args); };
  await priya('POST', `${at}/approve`, { draft: 1 });
  app.shelf.write = write;
  assert.equal((await priya('GET', at)).body.state, 'approving');
  assert.equal((await priya('GET', '/v1/me')).body.decisionsWaiting, 1, 'it still waits');
  assert.equal((await priya('PUT', at, { decisions: [one('Other?', 'Yes.')] })).status, 409);
  const refused = await asha('DELETE', `${AT}/decisions/1`);
  assert.deepEqual([refused.status, refused.body.error.includes(id)], [409, true]);
  assert.deepEqual((await priya('POST', `${at}/approve`, { draft: 1 })).body.made, ['D-1', 'D-2']);
  assert.equal((await asha('DELETE', `${AT}/decisions/1`)).status, 200);
  assert.doesNotMatch(everything(dir), /quokka/);
});

test('one brought in is found by its words, leads to its turn, and is live for its owner; a private turn is no source', async t => {
  const { app, asha, priya } = await start(t), heard: any[] = [];
  const PRIVATE = 'd49ef98a-0000-4000-8000-000000000002';
  app.sessions.push('priya', PRIVATE, shareFile(PRIVATE), { repo: REPO });
  const send = (title, session) => asha('POST', `${AT}/decision-imports`, { open: GO, decisions: [{ title, folder: 'server', points: [{ text: 'A quokka.', sources: [{ session, turn: 1 }] }] }] });
  const never = await send('Whose?', 'd49ef98a-0000-4000-8000-000000000009'), hers = await send('Whose?', PRIVATE);
  assert.deepEqual([hers.status, hers.text.replaceAll('0002', '0009')], [409, never.text], 'a private session and none at all: the same answer');
  app.events.on(e => heard.push(e));
  const { id } = (await send('Which mascot?', SESSION)).body;
  await priya('POST', `${AT}/decision-imports/${id}/approve`, { draft: 1 });
  assert.deepEqual(heard.filter(e => e.what.startsWith('decision-import')).map(e => [e.what, e.with]), [['decision-import', ['priya']], ['decision-import-approve', ['priya']]]);
  const found = await priya('GET', '/v1/search?q=quokka&level=decision');
  assert.match(found.text, /"ref":"D-1"/);
  const turns = async who => { const { body } = await who('GET', `/v1/links?of=D-1&repo=${REPO}`); return [body.item.by, body.down.total]; };
  assert.deepEqual([await turns(asha), await turns(priya)], [['asha', 1], ['asha', 1]], 'the session came with it, for everyone in the project');
});

test('an import made by a newer server is left alone', async t => {
  const { dir, asha } = await start(t), { id } = (await asha('POST', `${AT}/decision-imports`, { decisions: [{ title: 'One?', folder: 'server', points: [{ text: 'Yes.' }] }] })).body;
  const file = join(dir, 'decisions', REPO, 'imports', `${id}.json`), newer = readFileSync(file, 'utf8').replace('"format": 1', '"format": 2');
  writeFileSync(file, newer);
  for (const [method, end] of [['GET', ''], ['PUT', ''], ['DELETE', ''], ['POST', '/approve']]) assert.equal((await asha(method, `${AT}/decision-imports/${id}${end}`, method === 'GET' ? undefined : { draft: 1, decisions: [{ title: 'Two?', folder: 'server', points: [{ text: 'x' }] }] })).status, 409, method);
  assert.equal(readFileSync(file, 'utf8'), newer);
  assert.equal((await asha('GET', '/v1/me')).status, 200);
});

test('an import says who said what it cites, to those who can open it', async t => {
  const { asha, priya } = await start(t), body = { open: GO, decisions: [{ title: 'Which mascot?', folder: 'server', points: [{ text: 'A quokka.', sources: [{ session: 'd49ef98a', turn: 1 }] }, { text: 'It smiles.', sources: [{ note: 'said on a walk' }] }] }] };
  const { id } = (await asha('POST', `${AT}/decision-imports`, body)).body, { turns } = (await priya('GET', `${AT}/decision-imports/${id}`)).body;
  assert.deepEqual(turns.map(x => [x.session, x.turn, x.by, !!x.request]), [[SESSION, 1, 'asha', true]]);
  assert.equal((await asha('DELETE', `/v1/sessions/${SESSION}`)).status, 200);
  assert.deepEqual((await priya('GET', `${AT}/decision-imports/${id}`)).body.turns, []);
});

test('words of an import are gone when it is taken out, or when what it made is deleted', async t => {
  const { dir, asha, priya } = await start(t), body = { decisions: [{ title: 'Is it a quokka?', folder: 'server', points: [{ text: 'A quokka.' }] }], leftOut: [{ text: 'A quokka too', why: 'quokka' }] };
  const send = async () => `${AT}/decision-imports/${(await asha('POST', `${AT}/decision-imports`, body)).body.id}`;
  const first = await send();
  assert.equal((await priya('DELETE', first)).status, 403);
  assert.equal((await asha('DELETE', first)).status, 200);
  assert.doesNotMatch(everything(dir), /quokka/);
  const second = await send();
  await priya('POST', `${second}/approve`, { draft: 1 });
  assert.equal((await asha('DELETE', second)).status, 409);
  await asha('DELETE', `${AT}/decisions/1`);
  assert.doesNotMatch(everything(dir), /quokka/);
});

test('an import is checked like a draft, says where it is wrong, and is seen by nobody without the project', async t => {
  const { asha, priya, max } = await start(t), post = (body, who = asha) => who('POST', `${AT}/decision-imports`, body), one = { title: 'One?', folder: 'server', points: [{ text: 'Yes.' }] };
  for (const [message, body] of [[/say which decisions/, {}], [/say which decisions/, null], [/at most 200/, { decisions: Array(201).fill(one) }], [/decision 2: there is no folder nowhere/, { decisions: [one, { ...one, folder: 'nowhere' }] }], 
    [/decision 2 is the same as decision 1/, { decisions: [one, { ...one, title: 'one? ' }] }], [/decision 1: .*by a proposal, afterwards/, { decisions: [{ ...one, links: [{ type: 'relies-on', to: 'D-1' }] }] }], [/decision 1: /, { decisions: [null] }], [/a text and a why/, { decisions: [one], leftOut: [{ text: 'x' }] }]] as [RegExp, unknown][]) {
    const out = await post(body);
    assert.deepEqual([out.status, message.test(out.body.error)], [400, true], out.text);
  }
  const beyond = await post({ decisions: [{ ...one, points: [{ text: 'x', sources: [{ session: SESSION, turn: 9 }] }] }] });
  assert.deepEqual([beyond.status, beyond.body.detail.sessions], [409, { missing: [{ session: SESSION, turn: 9 }] }]);
  assert.equal((await post({ decisions: [one] }, priya)).status, 403, 'an Admin sends it');
  const { id } = (await post({ decisions: [one] })).body, never = (await asha('GET', `${AT}/decisions/99`)).text;
  assert.deepEqual((await priya('GET', `${AT}/decision-imports`)).body.imports.map(i => [i.id, i.decisions, i.mayApprove]), [[id, 1, true]]);
  for (const [method, at] of [['GET', ''], ['POST', ''], ['GET', `/${id}`], ['PUT', `/${id}`], ['DELETE', `/${id}`], ['POST', `/${id}/approve`]]) { const out = await max(method, `${AT}/decision-imports${at}`, method === 'GET' ? undefined : {}); assert.deepEqual([out.status, out.text], [404, never], `${method} ${at}`); }
  assert.equal((await asha('GET', `${AT}/decision-imports/i-00000000`)).status, 404);
});
