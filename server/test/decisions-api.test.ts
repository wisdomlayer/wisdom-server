import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { createApp } from '../src/app.ts';
import { backups } from '../src/backup.ts';
import { shareFile, tempDir } from '../../test/helpers/git.ts';

const REPO = 'repo-aaaa-1111', OTHER = 'repo-bbbb-2222', AT = `/v1/repos/${REPO}`;
const SESSION = 'd49ef98a-0000-4000-8000-000000000001';
const point = (text, id?: number) => ({ ...(id ? { id } : {}), text, sources: [{ session: SESSION, turn: 30 }] });
const until = async (what: () => unknown, why: string) => { for (let i = 0; i < 200; i++) { if (await what()) return; await wait(15); } assert.fail(why); };

/** Asha is an Admin, Swaraj proposes, Priya owns the folder sessions, Max is on another project. */
async function start(t) {
  const app = createApp(tempDir('we-decide-'), { live: { soon: 40 } });
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const base = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`;
  const calls = (headers: Record<string, string>) => async (method: string, at: string, body?: unknown): Promise<{ status: number; body: any; text: string }> => {
    const res = await fetch(base + at, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
  };
  const join = (name, options) => {
    const { token } = app.people.add(name, options), headers = { authorization: `Bearer ${token}` };
    /** What arrives on their open connection. */
    const listen = async (project?: string) => {
      const got: string[] = [], res = await fetch(`${base}/v1/live${project ? `?project=${project}` : ''}`, { headers });
      (async () => { let text = ''; for await (const part of res.body!) { text += Buffer.from(part).toString(); for (let i; (i = text.indexOf('\n\n')) >= 0; text = text.slice(i + 2)) if (text.startsWith('data: ')) got.push(Object.keys(JSON.parse(text.slice(6, i)))[0]); } })().catch(() => {});
      return got;
    };
    return Object.assign(calls(headers), { token, listen, waiting: async () => (await calls(headers)('GET', '/v1/me')).body.decisionsWaiting });
  };
  const asha = join('asha', { admin: true, repos: [REPO, OTHER] }), swaraj = join('swaraj', { repos: [REPO] }), priya = join('priya', { repos: [REPO] }), max = join('max', { repos: [OTHER] });
  // The session every point here names, on the server for all who read the project.
  app.sessions.push('swaraj', SESSION, shareFile(SESSION, Array.from({ length: 30 }, (_, i) => `Request ${i + 1}`)), { repo: REPO });
  app.sessions.share(app.people.get('swaraj')!, SESSION, ['asha', 'priya']);
  assert.equal((await asha('PUT', `${AT}/decision-folders`, { folders: { '': ['asha'], sessions: ['priya'] } })).status, 200);
  const propose = async (title, points = [point(`${title} Yes.`)], more = {}) => { const out = await swaraj('POST', `${AT}/proposals`, { base: 0, folder: 'sessions', text: { title, points }, open: [{ session: SESSION, turn: 30 }], ...more }); assert.equal(out.status, 200, out.text); return out.body; };
  return { app, base, calls, asha, swaraj, priya, max, propose };
}

test('what waits for a person is listed over every project, as many as are counted', async t => {
  const { asha, swaraj, priya, max, propose } = await start(t), list = async who => (await who('GET', '/v1/decisions-waiting')).body.waiting, brief = w => w.map(x => [x.repo, x.proposals.map(p => [p.number, p.decision, p.base, p.version, p.mayApprove, p.unanswered]), x.imports.length]);
  await propose('How do sessions leave the laptop?');
  assert.deepEqual(brief(await list(priya)), [[REPO, [[1, 1, 0, 0, true, 0]], 0]]);
  assert.deepEqual([await list(swaraj), await list(asha), await list(max)], [[], [], []]);
  await priya('POST', `${AT}/proposals/1/approve`, { draft: 1 });
  // Two changes written on version 1: once one is approved, the other needs a new draft, and still waits.
  for (const text of ['Only by a push.', 'Never.']) assert.equal((await swaraj('POST', `${AT}/proposals`, { decision: 1, base: 1, text: { title: 'How do sessions leave the laptop?', points: [point(text, 1)] } })).status, 200);
  await priya('POST', `${AT}/proposals/2/approve`, { draft: 1 });
  assert.deepEqual(brief(await list(priya)), [[REPO, [[3, 1, 1, 2, true, 0]], 0]]);
  await priya('POST', `${AT}/proposals/3/questions`, { text: 'Never at all?' });
  assert.deepEqual(brief(await list(swaraj)), [[REPO, [[3, 1, 1, 2, false, 1]], 0]], 'theirs to answer, not to approve');
  // Another project, and an import in each.
  for (const [repo, folder] of [[REPO, 'sessions'], [OTHER, '']]) {
    if (repo === OTHER) await asha('PUT', `/v1/repos/${OTHER}/decision-folders`, { folders: { '': ['asha', 'max'] } });
    assert.equal((await asha('POST', `/v1/repos/${repo}/decision-imports`, { decisions: [{ title: 'Which mascot?', folder, points: [{ text: 'A quokka.' }] }] })).status, 200);
  }
  assert.deepEqual([brief(await list(priya)), brief(await list(max)), brief(await list(asha))], [[[REPO, [[3, 1, 1, 2, true, 1]], 1]], [[OTHER, [], 1]], [[OTHER, [], 1]]]);
  assert.deepEqual([await priya.waiting(), await swaraj.waiting(), await max.waiting()], [2, 1, 1]);
});

test('a decision, start to end, over HTTP: the owner approves with the CLI\'s token', async t => {
  const { swaraj, priya, asha, propose } = await start(t);
  await propose('How do sessions leave the laptop?', [point('They can be watched live.'), point('Secrets are replaced.')]);
  assert.deepEqual([await priya.waiting(), await swaraj.waiting(), await asha.waiting()], [1, 0, 0]);
  const first = await priya('POST', `${AT}/proposals/1/approve`, { draft: 1 });
  assert.deepEqual([first.status, first.body.state, first.body.mayApprove, first.body.versions[0].approvedBy], [200, 'current', true, 'priya']);

  const text = { title: 'How do sessions leave the laptop?', points: [point('Only when the owner pushes.', 1), point('Secrets are replaced.', 2)] };
  assert.equal((await swaraj('POST', `${AT}/proposals`, { decision: 1, base: 1, text })).body.proposal, 2);
  assert.equal((await priya('POST', `${AT}/proposals/2/questions`, { text: 'What do people I shared with see?' })).status, 200);
  assert.equal(await swaraj.waiting(), 1);
  assert.equal((await swaraj('PUT', `${AT}/proposals/2/questions/q1`, { answer: 'The last version pushed.' })).status, 200);
  assert.equal(await swaraj.waiting(), 0);
  const redone = await swaraj('PUT', `${AT}/proposals/2`, { base: 1, text: { ...text, points: [...text.points, { text: 'They see the last version pushed.', sources: [{ proposal: 2 }] }] } });
  assert.deepEqual(redone.body.proposals[1].difference, { added: [3], changed: [1], removed: [] });

  const old = await priya('POST', `${AT}/proposals/2/approve`, { draft: 1 });
  assert.deepEqual([old.status, old.body.detail], [409, { draft: 2 }], 'what is needed to ask again comes along');
  assert.match(old.body.reason, /at draft 2 now/);
  assert.equal((await swaraj('POST', `${AT}/proposals/2/approve`, { draft: 2 })).status, 403, 'not an owner');
  assert.equal((await priya('POST', `${AT}/proposals/2/approve`, { draft: 2 })).body.versions.length, 2);
  assert.equal(await priya.waiting(), 0);
  assert.equal((await swaraj('GET', `${AT}/proposals/2`)).body.number, 1);
  assert.equal((await swaraj('GET', `${AT}/decisions/1`)).body.mayApprove, false);
});

test('an owner turns down with the CLI\'s token, and approves on the dashboard; a CI token does neither', async t => {
  const { asha, swaraj, priya, propose, base, calls } = await start(t);
  await propose('One?'); await propose('Two?'); await propose('Three?');
  assert.equal((await priya('POST', `${AT}/proposals/1/turn-down`, {})).status, 400, 'a reason is needed');
  const down = await priya('POST', `${AT}/proposals/1/turn-down`, { reason: 'Too early.' });
  assert.deepEqual([down.status, down.body.state, down.body.proposals[0].ended.reason], [200, 'never', 'Too early.']);

  const signed = await fetch(`${base}/v1/sign-in`, { method: 'POST', body: JSON.stringify({ token: priya.token }) });
  const cookie = signed.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await calls({ cookie })('POST', `${AT}/proposals/2/approve`, { draft: 1 })).status, 403, 'a change another site makes the browser send');
  assert.equal((await calls({ cookie, 'x-wisdom-dashboard': '1' })('POST', `${AT}/proposals/2/approve`, { draft: 1 })).status, 200);

  const job = calls({ authorization: `Bearer ${(await asha('POST', '/v1/ci', { repo: REPO })).body.token}` });
  for (const [method, at, body] of [['GET', '/decisions'], ['POST', '/proposals', {}], ['POST', '/proposals/3/approve', { draft: 1 }], ['POST', '/proposals/3/turn-down', { reason: 'x' }]] as [string, string, unknown?][]) assert.equal((await job(method, AT + at, body)).status, 403, at);
  assert.equal((await swaraj('POST', `${AT}/proposals/3/take-back`)).body.state, 'never');
});

test('to someone without the project every call answers as for a decision that never was', async t => {
  const { asha, max, propose } = await start(t);
  await propose('Is it a quokka?');
  const text = { title: 'x', points: [point('x')] }, never = await asha('GET', `${AT}/decisions/99`);
  assert.equal(never.status, 404);
  for (const [method, at, body] of [
    ['GET', '/decisions'], ['GET', '/decisions?state=all'], ['GET', '/decisions/1'], ['DELETE', '/decisions/1'], ['POST', '/decisions/1/move', { folder: '' }], ['GET', '/decisions-export'],
    ['GET', '/decision-folders'], ['PUT', '/decision-folders', { folders: {} }], ['POST', '/proposals', { base: 0, text }], ['GET', '/proposals/1'], ['PUT', '/proposals/1', { base: 0, text }],
    ['POST', '/proposals/1/questions', { text: 'x' }], ['PUT', '/proposals/1/questions/q1', { answer: 'x' }], ['POST', '/proposals/1/approve', { draft: 1 }], ['POST', '/proposals/approve', { proposals: [{ number: 1, draft: 1 }] }],
    ['POST', '/proposals/1/turn-down', { reason: 'x' }], ['POST', '/proposals/1/take-back'],
  ] as [string, string, unknown?][]) {
    const out = await max(method, AT + at, body);
    assert.deepEqual([out.status, out.text], [404, never.text], `${method} ${at}`);
  }
  assert.equal(await max.waiting(), 0);
});

test('a list says what holds and what is open, and with its mark only whether that changed', async t => {
  const { asha, swaraj, priya, propose } = await start(t);
  await propose('One?'); await propose('Two?');
  await priya('POST', `${AT}/proposals/1/approve`, { draft: 1 });
  await priya('POST', `${AT}/proposals/2/questions`, { text: 'Why?' });
  const now = (await swaraj('GET', `${AT}/decisions`)).body;
  assert.deepEqual(now.decisions.map(d => [d.number, d.state, d.version.title, d.open.length]), [[1, 'current', 'One?', 0]]);
  const all = (await priya('GET', `${AT}/decisions?state=all&folder=sessions`)).body.decisions;
  assert.deepEqual([all[1].state, all[1].mayApprove, all[1].version], ['proposed', true, undefined]);
  assert.deepEqual([all[1].open[0].title, all[1].open[0].questions, all[1].open[0].unanswered], ['Two?', 1, 1]);
  assert.deepEqual((await swaraj('GET', `${AT}/decisions?folder=`)).body.decisions, [], 'the top holds none');
  assert.equal((await swaraj('GET', `${AT}/decisions?state=open`)).status, 400);

  const same = async (query = '', who = swaraj) => (await who('GET', `${AT}/decisions?mark=${now.mark}${query}`)).body.unchanged;
  assert.equal(await same(), true);
  assert.equal(await same('&state=all'), undefined, 'another question');
  assert.equal(await same('', priya), undefined, 'another person, who may do more');
  await asha('PUT', `${AT}/decision-folders`, { folders: { '': ['asha'], sessions: ['priya', 'swaraj'] } });
  assert.equal(await same(), undefined, 'who approves has changed');
});

test('several are approved at once, and one that is refused stops no other', async t => {
  const { priya, swaraj, propose } = await start(t);
  for (const title of ['One?', 'Two?', 'Three?']) await propose(title);
  await swaraj('PUT', `${AT}/proposals/2`, { base: 0, text: { title: 'Two?', points: [point('No.', 1)] } });
  const { status, body } = await priya('POST', `${AT}/proposals/approve`, { proposals: [{ number: 1, draft: 1 }, { number: 2, draft: 1 }, { number: 9, draft: 1 }, null, { number: 3, draft: 1 }] });
  assert.equal(status, 200);
  assert.deepEqual(body.proposals.map(p => p.error ? [p.error.replace(/:.*/, ''), p.detail] : [p.proposal, p.decision, p.version]), [[1, 1, 1], ['P-2 is at draft 2 now', { draft: 2 }], ['no such proposal', undefined], ['no such proposal', undefined], [3, 3, 1]]);
  assert.equal((await priya('POST', `${AT}/proposals/approve`, {})).status, 400);
  for (const [method, at] of [['POST', '/proposals'], ['PUT', '/proposals/2'], ['POST', '/proposals/2/questions'], ['POST', '/proposals/2/approve']]) assert.ok([400, 403, 409].includes((await swaraj(method, AT + at, null)).status), `${at}, sent nothing`);
});

test('open pages are told: the project\'s, and those of the people it waits for', async t => {
  const { asha, swaraj, priya, max, propose } = await start(t);
  await wait(100);
  const page = await asha.listen(REPO), owner = await priya.listen(), proposer = await swaraj.listen(), other = await max.listen(REPO);
  const told = async (what, ...lists) => { for (const got of lists) { await until(() => got.length, what); } await wait(80); for (const got of [page, owner, proposer, other]) got.length = 0; };
  await propose('Live?');
  await until(() => page.includes('project') && owner.includes('yours'), 'a proposal');
  assert.deepEqual(other, [], 'nothing to someone who cannot read it');
  await told('a proposal', page, owner);
  await priya('POST', `${AT}/proposals/1/questions`, { text: 'Why?' });
  await told('a question', page, proposer);
  await priya('POST', `${AT}/proposals/1/approve`, { draft: 1 });
  await told('an approval', page, owner, proposer);
  await asha('DELETE', `${AT}/decisions/1`);
  await told('a deletion', page, owner, proposer);
});

test('when someone leaves, their proposals are taken back, and an Admin hears which folders nobody owns', async t => {
  const { app, asha, swaraj, priya, propose } = await start(t);
  await propose('One?'); await propose('Two?');
  await priya('POST', `${AT}/proposals/1/approve`, { draft: 1 });
  assert.deepEqual((await asha('GET', '/v1/people/swaraj/departure')).body.decisions, { proposals: 1, unowned: [] });
  assert.equal((await asha('DELETE', '/v1/people/swaraj?to=asha')).body.unowned, undefined);
  assert.equal((await swaraj('GET', `${AT}/decisions`)).status, 401);
  const { body } = await priya('GET', `${AT}/decisions?state=all`);
  assert.deepEqual(body.decisions.map(d => [d.state, d.open.length]), [['current', 0], ['never', 0]]);
  assert.equal(body.decisions[0].version.by, 'swaraj', 'what was approved keeps their name');
  const event = app.events.day(app.events.days().at(-1)!).find(e => e.what === 'decision-take-back')!;
  assert.deepEqual([event.by, event.name, event.left], ['asha', 'swaraj', true]);

  await asha('PUT', `${AT}/decision-folders`, { folders: { sessions: ['priya'] } });
  const unowned = [{ repo: REPO, repoName: app.people.repoName(REPO), folder: 'sessions' }];
  assert.deepEqual((await asha('GET', '/v1/people/priya/departure')).body.decisions, { proposals: 0, unowned });
  assert.deepEqual((await asha('DELETE', '/v1/people/priya')).body.unowned, unowned);
  assert.deepEqual((await asha('GET', `${AT}/decision-folders`)).body.folders, { '': [], sessions: [] });
});

test('decisions made by a newer server stop a removal before it starts, and leave the dashboard working', async t => {
  const { app, asha, priya, propose } = await start(t);
  await propose('One?');
  const key = `decisions/${REPO}/1.json`, { bytes, stamp } = app.shelf.read(key);
  app.shelf.write(key, Buffer.from(JSON.stringify({ ...JSON.parse(bytes!.toString('utf8')), format: 2 })), stamp);
  assert.equal(await priya.waiting(), 0);
  assert.equal((await priya('GET', `${AT}/decisions/1`)).status, 409);
  assert.equal((await asha('DELETE', '/v1/people/priya')).status, 409);
  assert.equal((await priya('GET', '/v1/me')).status, 200, 'still on the team');
});

test('an export is every document, and a backup brings the same decisions back', async t => {
  const { app, priya, propose } = await start(t);
  await propose('One?'); await propose('Two?');
  await priya('POST', `${AT}/proposals/1/approve`, { draft: 1 });
  const out = (await priya('GET', `${AT}/decisions-export`)).body;
  assert.deepEqual(out.folders, { '': ['asha'], sessions: ['priya'] });
  assert.deepEqual(out.decisions.map(d => [d.format, d.number, d.versions.length, d.proposals.length]), [[1, 1, 1, 1], [1, 2, 0, 1]]);

  const kept = backups(path.join(tempDir('we-backup-'), 'kept')), into = tempDir('we-back-');
  await kept.make(app.shelf);
  kept.restore('latest', into);
  const again = createApp(into), who = again.people.get('priya')!;
  assert.deepEqual(again.decisions.export(who, REPO), out);
  assert.equal(again.decisions.get(who, REPO, 1).state, 'current');
});
