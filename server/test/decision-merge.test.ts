// Approving the code approves its decision: what a merged pull request does to the proposals that go with it.
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { fakeGitHub } from '../../test/helpers/fake-github.ts';
import { shareFile, tempDir } from '../../test/helpers/git.ts';

const A = 'repo-aaaa-1111', SESSION = 'd49ef98a-0000-4000-8000-000000000001', sha = n => String(n).padStart(40, 'a');
const later = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

/** Asha owns every folder and Priya `server`; Ravi proposes, and made pull request 7. Max is on the team and cannot read the project. */
async function start(t) {
  const gh = await fakeGitHub(t), names = ['asha', 'ravi', 'priya', 'max'];
  names.forEach((name, i) => gh.user(name, 101 + i));
  const pull = { number: 7, title: 'Push only', state: 'OPEN', author: 'ravi', commits: [{ sha: sha(2), message: 'Two' }], reviews: [] as any[], mergedBy: 'ravi', mergedAt: undefined as string | undefined };
  const repo = gh.repo('acme/payments', 1, { readers: ['asha', 'ravi', 'priya'], repoId: A, branches: { main: [{ sha: sha(1), message: 'One' }] }, pulls: [pull] });
  const app = createApp(tempDir('we-merge-'), { host: gh.host(), publicUrl: 'http://127.0.0.1', live: { soon: 10 } });
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const base = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}/v1`;
  names.forEach((name, i) => app.people.addFromHost(name, { admin: name === 'asha', github: { id: 101 + i, login: name } }, 'setup'));
  await app.access.connect('acme/payments', 'asha');
  app.decisions.setFolders(app.people.get('asha')!, A, { '': ['asha'], server: ['priya'] });
  const as = name => {
    const headers = { authorization: `Bearer ${app.people.addLaptop(name, 'test').token}` };
    return async (method: string, at: string, body?: unknown) => { const res = await fetch(`${base}/repos/${A}${at}`, { method, headers, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json() as any }; };
  };
  for (const name of ['ravi', 'asha']) app.sessions.push(name, SESSION, shareFile(SESSION), { repo: A });
  const draft = (title, more: any = {}) => ({ base: 0, folder: 'server', open: [{ session: SESSION, turn: 1 }], text: { title, points: [{ text: `${title} Yes.`, sources: [{ session: SESSION, turn: 1 }] }], links: [{ type: 'carried-out-by', to: '#7' }], ...more } });
  const ravi = as('ravi'), asha = as('asha'), propose = async (title, more = {}, who = ravi) => { const out = await who('POST', '/proposals', draft(title, more)); assert.equal(out.status, 200, JSON.stringify(out.body)); return out.body; };
  const proposal = async (n = 1) => (await asha('GET', `/proposals/${n}`)).body.proposals.find(p => p.number === n);
  /** GitHub says that it is merged. */
  const merge = async (more = {}) => { Object.assign(pull, { state: 'MERGED', mergedAt: later(60) }, more); const [headers, body] = gh.call('pull_request', { repository: { id: 1 } }); assert.equal((await fetch(`${base}/host/events`, { method: 'POST', headers, body })).status, 200); };
  const settled = async (n = 1) => { for (let i = 0; i < 200; i++) { const p = await proposal(n); if (p.state !== 'open' || p.unmoved) return p; await new Promise(r => setTimeout(r, 15)); } assert.fail('nothing came of it'); };
  return { gh, app, repo, pull, asha, ravi, priya: as('priya'), draft, propose, proposal, merge, settled };
}
const why = p => [p.state, p.unmoved?.at(-1)?.why];

describe('a proposal and the pull request it goes with', { concurrency: 4 }, () => {
test('merged, it is approved in the name of the owner who approved the code', async t => {
  const { app, asha, propose, merge, settled, proposal } = await start(t), heard: any[] = [];
  await propose('Who may push?');
  app.events.on(e => heard.push(e));
  await app.commits!.pullEnded(A, 7);
  assert.deepEqual(why(await proposal()), ['open', undefined], 'the pull request is open still');
  await merge({ mergedBy: 'max', reviews: [{ by: 'asha', at: later(5) }, { by: 'max', at: later(6) }, { by: 'nobody-here', at: later(7) }, { by: 'priya', at: later(8) }] });
  assert.equal((await settled()).state, 'approved');
  const [v] = (await asha('GET', '/decisions/1')).body.versions;
  assert.deepEqual([v.approvedBy, v.by, v.pull, v.proposal], ['priya', 'ravi', 7, 1], 'Priya owns the folder; Asha does not, as it has an owner of its own');
  assert.deepEqual(heard.filter(e => e.what === 'decision-approve').map(e => [e.by, e.pull]), [['priya', 7]]);
});

test('approved by others only, it stays open and says why, once', async t => {
  const { app, asha, propose, merge, settled } = await start(t), heard: any[] = [];
  await propose('Who may push?');
  app.events.on(e => heard.push(e.what));
  await merge({ reviews: [{ by: 'asha', at: later(5) }, { by: 'priya', at: later(6), state: 'CHANGES_REQUESTED' }] });
  assert.deepEqual(why(await settled()), ['open', 'merged, approved only by asha, who does not approve in this folder']);
  await merge(); await merge();
  await new Promise(r => setTimeout(r, 200));
  assert.equal(heard.filter(w => w === 'decision-unmoved').length, 1);
  assert.deepEqual(app.decisions.pullsAwaited(A), [], 'not asked for again');
  assert.equal((await asha('POST', '/proposals/1/approve', { draft: 1 })).status, 403);
});

test('a draft sent after the approval is not what was approved', async t => {
  const { ravi, priya, draft, propose, merge, settled } = await start(t);
  await propose('Who may push?');
  await merge({ reviews: [{ by: 'priya', at: later(-5) }] });
  assert.deepEqual(why(await settled()), ['open', 'merged, but priya approved it before this draft was sent']);
  assert.equal((await ravi('PUT', '/proposals/1', draft('Who may push now?'))).status, 200);
  assert.equal((await priya('POST', '/proposals/1/approve', { draft: 2 })).body.versions[0].pull, undefined, 'an owner still approves by hand');
});

test('an owner who merges their own counts; someone who is no owner does not, and closing approves nothing', async t => {
  const { pull, asha, propose, merge, settled } = await start(t);
  await propose('Who may push?', { points: [{ text: 'Anyone.', sources: [{ session: SESSION, turn: 1 }] }] });
  await merge();
  assert.deepEqual(why(await settled()), ['open', 'merged with no approval by an owner of this folder']);
  Object.assign(pull, { author: 'asha', mergedBy: 'asha', reviews: [] });
  const at = await asha('POST', '/proposals', { base: 0, folder: '', open: [{ session: SESSION, turn: 1 }], text: { title: 'Which day is it?', points: [{ text: 'Monday.', sources: [{ session: SESSION, turn: 1 }] }], links: [{ type: 'carried-out-by', to: '#7' }] } });
  assert.equal(at.status, 200, JSON.stringify(at.body));
  await merge();
  assert.equal((await settled(2)).state, 'approved');
  const closed = await start(t);
  await closed.propose('Who may push?');
  await closed.merge({ state: 'CLOSED', reviews: [{ by: 'priya', at: later(5) }] });
  assert.deepEqual(why(await closed.settled()), ['open', 'was closed without merging']);
  await closed.merge({ state: 'MERGED' });
  for (let i = 0; i < 100 && (await closed.proposal()).state === 'open'; i++) await new Promise(r => setTimeout(r, 15));
  assert.equal((await closed.proposal()).state, 'approved', 'opened again and merged');
});

test('someone else\'s pull request approves nothing, whoever approved it', async t => {
  const { propose, merge, settled } = await start(t);
  await propose('Who may push?');
  await merge({ author: 'asha', reviews: [{ by: 'priya', at: later(5) }] });
  assert.deepEqual(why(await settled()), ['open', 'is not ravi\'s, who proposed this']);
});

test('what would be refused by hand is refused here too, and a pull request of an earlier version approves no change to it', async t => {
  const { app, ravi, priya, draft, propose, merge, settled, proposal } = await start(t);
  await propose('Who may push?');
  await priya('POST', '/proposals/1/approve', { draft: 1 });
  const change = (text, links) => ravi('POST', '/proposals', { ...draft('Who may push?'), folder: undefined, decision: 1, base: 1, text: { title: 'Who may push?', points: [{ id: 1, text, sources: [{ session: SESSION, turn: 1 }] }], links } });
  assert.equal((await change('Nobody.', [{ type: 'carried-out-by', to: '#7' }])).status, 200);
  assert.deepEqual(app.decisions.pullsAwaited(A), [], '#7 carried out version 1');
  await ravi('POST', '/proposals/2/take-back');
  await change('Only on Mondays.', [{ type: 'carried-out-by', to: '#8' }]);
  await change('Only on Tuesdays.', []);
  await priya('POST', '/proposals/4/approve', { draft: 1 });
  app.decisions.pullEnded(A, { number: 8, state: 'merged', at: later(9), author: 'ravi', approvals: [{ by: 'priya', at: later(5) }] });
  assert.match((await proposal(3)).unmoved[0].why, /^merged, but D-1 is at version 2 now/);
});

test('GitHub silent, nothing is lost: it is asked again when somebody looks', async t => {
  const { gh, app, asha, propose, merge, proposal, settled } = await start(t);
  await propose('Who may push?');
  const said = t.mock.method(console, 'error', () => {}), pause = () => new Promise(r => setTimeout(r, 100));
  gh.down = true;
  await merge({ reviews: [{ by: 'priya', at: later(5) }] });
  // Until it asked in vain, and has stopped asking: back any sooner, GitHub would answer that first time.
  const vain = () => said.mock.calls.some(c => /asking how the pull requests of .* ended failed/.test(String(c.arguments[0])));
  for (let i = 0, calls = -1; i < 100 && !(vain() && calls === gh.calls.length); i++) { calls = gh.calls.length; await pause(); }
  assert.ok(vain(), 'it asked in vain');
  gh.down = false;
  assert.equal((await proposal()).state, 'open');
  assert.deepEqual(app.decisions.pullsAwaited(A), [7]);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 });
  await asha('GET', '/decisions');
  t.mock.timers.reset();
  assert.equal((await settled()).state, 'approved');
});
});
