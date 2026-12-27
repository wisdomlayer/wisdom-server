import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { folderShelf } from '../src/shelf/folder.ts';
import { eventLog } from '../src/events.ts';
import { projectDecisions } from '../src/decisions.ts';
import { BadRequest, Refused } from '../src/team-data.ts';
import { tempDir } from '../../test/helpers/git.ts';

const REPO = 'repo-test-1234', OTHER = 'repo-other-567';
const SESSION = 'd49ef98a-0000-4000-8000-000000000001', PRIVATE = '91e3f03d-0000-4000-8000-000000000002';
const at = turn => [{ session: SESSION, turn }];
const point = (text, turn = 1, more = {}) => ({ text, sources: at(turn), ...more });
const status = (name, message?) => error => (assert.equal(error.name, name, error.stack), message && assert.match(error.message, message), true);

/** Every file under a folder, as one text. */
const everything = dir => readdirSync(dir).map(name => { const path = join(dir, name); return statSync(path).isDirectory() ? everything(path) : readFileSync(path, 'utf8'); }).join('\n');

/** Swaraj proposes, Priya owns, Ana is an Admin, Max reads another project only. */
function setup() {
  const dir = tempDir('we-decisions-'), shelf = folderShelf(dir);
  const all = Object.fromEntries([['swaraj', false, [REPO]], ['priya', false, [REPO]], ['ana', true, [REPO, OTHER]], ['max', false, [OTHER]]].map(([name, admin, repos]) => [name as string, { name, admin, repos } as any]));
  const people: any = { get: name => all[name], mayRead: (person, repo) => !!person?.repos.includes(repo), repoName: repo => repo };
  let clock = Date.parse('2026-12-24T10:00:00Z');
  const now = () => new Date(clock += 1000), events = eventLog(shelf, now);
  // The real ones come with the sources and with search: here a test says what is close.
  const near: { close: { number: number; points: number[] }[]; asked: any[] } = { close: [], asked: [] };
  const kept = projectDecisions(shelf, { people, events, now, closeTo: (_, text) => { near.asked.push(text); return near.close; } });
  const opens = source => SESSION.startsWith(source.session) ? { ...source, session: SESSION } : undefined;
  const decisions = { ...kept, propose: (person, repo, input) => kept.propose(person, repo, input, opens), redraft: (person, repo, number, input) => kept.redraft(person, repo, number, input, opens) };
  decisions.setFolders(all.ana, REPO, { '': ['ana'], sessions: ['priya'] });
  const propose = (title, points: any[] = [point(`${title} Yes.`)], more = {}) => decisions.propose(all.swaraj, REPO, { base: 0, folder: 'sessions', text: { title, points }, ...more });
  const approve = p => decisions.approve(all.priya, REPO, p.proposal, p.proposals.find(x => x.number === p.proposal).drafts.length);
  return { dir, shelf, people, all, events, near, decisions, propose, approve, decided: (title, points?, more?) => approve(propose(title, points, more)),
    numbers: (person, asked = {}) => (decisions.list(person, REPO, asked) as any).decisions.map(d => d.number), log: () => events.day('2026-12-24'), state: n => decisions.get(all.ana, REPO, n).state };
}

test('one decision, start to end: refused for a close one, asked about, answered, approved as it was read', () => {
  const { decisions, propose, approve, decided, near, log, numbers, all: { swaraj, priya } } = setup();
  decided('How do sessions leave the laptop?', [point('A session can be watched live.'), point('Possible secrets are replaced by default.', 31)]);
  const shared = decided('How are sessions shared?', [point('By name.'), point('A shared session can be watched.')]);
  near.close = [{ number: shared.number, points: [2] }];

  const change: any = { decision: 1, base: 1, text: { title: 'How do sessions leave the laptop?', points: [point('Only when the owner pushes.', 30, { id: 1, why: 'Live brings hassle.' }), point('Possible secrets are replaced by default.', 31, { id: 2 })] } };
  assert.throws(() => decisions.propose(swaraj, REPO, change), error => {
    status('Refused', /D-2 is close to this/)(error);
    assert.deepEqual((error as Refused).detail, { close: [{ number: 2, version: 1, title: 'How are sessions shared?', points: [{ id: 2, text: 'A shared session can be watched.' }] }] });
    return true;
  });
  assert.deepEqual(near.asked.at(-1).points.map(p => p.id), [1], 'only what is new is compared');
  assert.equal(log().at(-1)!.what, 'decision-close');

  change.considered = [{ decision: 2, version: 1, as: 'relies-on' }];
  const sent = decisions.propose(swaraj, REPO, change);
  assert.equal(sent.proposal, 3);
  assert.equal(sent.state, 'current');
  assert.equal(sent.versions.length, 1);
  assert.deepEqual(sent.proposals.at(-1)!.difference, { added: [], changed: [1], removed: [] });
  assert.deepEqual(sent.proposals.at(-1)!.drafts[0].links, [{ type: 'relies-on', to: 'D-2' }]);

  decisions.ask(priya, REPO, 3, 'What do people I shared with see?');
  assert.throws(() => decisions.redraft(swaraj, REPO, 3, { ...change, text: { ...change.text, points: [...change.text.points, { text: 'They see the last version pushed.', sources: [{ proposal: 3 }] }] } }), status('BadRequest', /no question was answered/));
  decisions.answer(swaraj, REPO, 3, 'q1', 'The last version I pushed.');
  const second = decisions.redraft(swaraj, REPO, 3, { ...change, text: { ...change.text, points: [...change.text.points, { text: 'They see the last version pushed.', sources: [{ proposal: 3 }] }] } });
  assert.equal(second.proposals.at(-1)!.drafts.length, 2);

  const done = approve(second), v2 = done.versions[1];
  assert.deepEqual([v2.n, v2.proposal, v2.by, v2.approvedBy, v2.unanswered], [2, 3, 'swaraj', 'priya', undefined]);
  assert.deepEqual(v2.difference, { added: [3], changed: [1], removed: [] });
  assert.deepEqual(v2.points[1], done.versions[0].points[1], 'a point left alone keeps its number, words and source');
  assert.equal(done.proposals.at(-1)!.state, 'approved');
  assert.deepEqual(numbers(priya), [1, 2]);
  assert.deepEqual(log().at(-1), { ...log().at(-1), what: 'decision-approve', by: 'priya', repo: REPO, decision: 1, proposal: 3, draft: 2, version: 2, added: [3], changed: [1], removed: [] });
});

test('of two proposals on one version, one wins', () => {
  const { decisions, decided, approve, all: { swaraj } } = setup();
  const d = decided('How long is it kept?');
  const change = text => decisions.propose(swaraj, REPO, { decision: d.number, base: 1, text: { title: 'How long is it kept?', points: [point(text, 2, { id: 1 })] } });
  const a = change('A year.'), b = change('A month.');
  assert.equal(b.proposals.filter(p => p.state === 'open').length, 2, 'the answer shows the other one');
  approve(a);
  assert.throws(() => approve(b), error => status('Refused', /at version 2 now/)(error) && (error as Refused).detail!.current === 2);
  assert.equal(decisions.get(swaraj, REPO, d.number).versions.length, 2);
  const again = decisions.redraft(swaraj, REPO, b.proposal, { base: 2, text: { title: 'How long is it kept?', points: [point('A month.', 2, { id: 1 })] }, changed: 'It says a year now.' });
  assert.equal(approve(again).versions[2].points[0].text, 'A month.');
});

test('of two new decisions close to each other, the second has to say what it is to the first', () => {
  const { decisions, propose, approve, near, all: { swaraj } } = setup();
  const a = propose('Are sessions live?'), b = propose('Can a session be followed?');
  approve(a);
  near.close = [{ number: a.number, points: [1] }];
  assert.throws(() => approve(b), status('Refused', /D-1 is close/));
  const input = as => ({ base: 0, text: { title: 'Can a session be followed?', points: [point('No.', 1, { id: 1 })] }, considered: [{ decision: 1, version: 1, as }] });
  assert.deepEqual(approve(decisions.redraft(swaraj, REPO, b.proposal, input('unrelated') as any)).versions[0].links, []);
  // A newer version of the first is looked at anew, by the next one close to it.
  near.close = [];
  approve(decisions.propose(swaraj, REPO, { decision: 1, base: 1, text: { title: 'Are sessions live?', points: [point('Never.', 1, { id: 1 })] } }));
  near.close = [{ number: 1, points: [1] }];
  assert.throws(() => propose('And who follows it?', undefined, { considered: [{ decision: 1, version: 1, as: 'unrelated' }] }), status('Refused', /D-1/));
});

test('an owner approves the draft they read, and may leave questions open', () => {
  const { decisions, propose, all: { swaraj, priya, ana } } = setup();
  const p = propose('Is it encrypted?');
  decisions.redraft(swaraj, REPO, p.proposal, { base: 0, text: { title: 'Is it encrypted?', points: [point('Always.', 2, { id: 1 })] } });
  assert.throws(() => decisions.approve(priya, REPO, p.proposal, 1), error => status('Refused', /at draft 2 now/)(error) && (error as Refused).detail!.draft === 2);
  assert.throws(() => decisions.approve(swaraj, REPO, p.proposal, 2), status('Forbidden', /only an owner of the folder sessions .*priya/));
  assert.throws(() => decisions.approve(ana, REPO, p.proposal, 2), status('Forbidden'), 'the owners of the top count only where a folder has none');
  decisions.ask(swaraj, REPO, p.proposal, 'With which key?');
  assert.equal(decisions.approve(priya, REPO, p.proposal, 2).versions[0].unanswered, 1);
  assert.throws(() => decisions.approve(priya, REPO, p.proposal, 2), status('Refused', /was approved/));
});

test('numbers of decisions, proposals and points are never given twice', () => {
  const { decisions, propose, decided, approve, all: { swaraj, ana } } = setup();
  const text = points => ({ title: 'What is logged?', points });
  const d = decided('What is logged?', [point('Names.'), point('Times.')]);
  const change = (base, points) => decisions.propose(swaraj, REPO, { decision: d.number, base, text: text(points) });
  assert.deepEqual(approve(change(1, [point('Names.', 1, { id: 1 })])).versions[1].difference, { added: [], changed: [], removed: [2] });
  assert.throws(() => change(2, [point('Names.', 1, { id: 1 }), point('Times.', 1, { id: 2 })]), status('BadRequest', /no point 2/));
  // Point 3 was only ever in a draft; it is not given to another one either.
  const p = change(2, [point('Names.', 1, { id: 1 }), point('Places.')]);
  const redone = decisions.redraft(swaraj, REPO, p.proposal, { base: 2, text: text([point('Names.', 1, { id: 1 }), point('Reasons.')]) });
  assert.deepEqual(approve(redone).versions[2].points.map(x => x.id), [1, 4]);

  decisions.delete(ana, REPO, d.number);
  assert.throws(() => decisions.get(ana, REPO, d.number), status('NotFound'));
  const next = propose('What is counted?');
  assert.deepEqual([next.number, next.proposal], [2, 4]);
});

test('what was replaced stays replaced, and holds again when its replacement is deleted', () => {
  const { decisions, decided, state, numbers, all: { swaraj, ana } } = setup();
  const by = to => ({ considered: [{ decision: to, version: 1, as: 'replaces' }] });
  decided('Which store?');
  const second = decided('Which store now?', undefined, by(1));
  assert.deepEqual(second.versions[0].difference.replaces, ['D-1']);
  decided('Which store at last?', undefined, by(2));
  assert.deepEqual([1, 2, 3].map(state), ['replaced', 'replaced', 'current']);
  assert.equal(decisions.get(swaraj, REPO, 1).replacedBy, 'D-2');
  assert.deepEqual(numbers(swaraj), [3]);
  assert.deepEqual(numbers(swaraj, { state: 'replaced' }), [1, 2]);
  assert.throws(() => decided('Which store, again?', undefined, by(1)), status('Refused', /D-1 was already replaced by D-2/));
  assert.deepEqual(decisions.delete(ana, REPO, 3), { deleted: 'D-3', restores: ['D-2'] });
  assert.deepEqual([1, 2].map(state), ['replaced', 'current']);
});

test('two decisions cannot replace each other', () => {
  const { decisions, decided, approve, state, all: { swaraj } } = setup();
  decided('A?'); decided('B?');
  const replace = (decision, title, other) => decisions.propose(swaraj, REPO, { decision, base: 1, text: { title, points: [point(`${title} Yes.`, 1, { id: 1 })], links: [{ type: 'replaces', to: `D-${other}` }] } });
  const a = replace(1, 'A?', 2), b = replace(2, 'B?', 1);
  approve(a);
  assert.throws(() => approve(b), status('Refused', /D-2 was replaced by D-1/));
  assert.throws(() => replace(2, 'B?', 1), status('Refused', /D-2 was replaced by D-1/));
  assert.throws(() => replace(1, 'A?', 1), status('BadRequest', /no link to itself/));
  assert.deepEqual([1, 2].map(state), ['current', 'replaced']);
});

test('deleted words are in no file, the log included', () => {
  const { dir, decisions, decided, propose, all: { swaraj, priya, ana } } = setup();
  const d = decided('Is quokka1 used?', [point('quokka2', 1, { why: 'quokka3' })], { changed: 'quokka4' });
  const p = decisions.propose(swaraj, REPO, { decision: d.number, base: 1, text: { title: 'quokka5', points: [point('quokka6')], turnedDown: ['quokka7'], alsoKnownAs: ['quokka8'] } });
  decisions.ask(priya, REPO, p.proposal, 'quokka9');
  decisions.answer(swaraj, REPO, p.proposal, 'q1', 'quokka10');
  decisions.turnDown(priya, REPO, p.proposal, 'quokka11');
  assert.match(everything(dir), /quokka/);
  assert.throws(() => decisions.delete(priya, REPO, d.number), status('Forbidden'));
  decisions.delete(ana, REPO, d.number);
  assert.doesNotMatch(everything(dir), /quokka/);
  assert.match(everything(dir), /decision-turn-down/);
  assert.equal(propose('What else?').number, 2);
});

test('a write that fails leaves the decision as it was', () => {
  const { shelf, propose, approve, decisions, log, all: { priya } } = setup();
  const p = propose('Does it stop halfway?'), before = decisions.get(priya, REPO, p.number), events = log().length, write = shelf.write;
  shelf.write = () => { throw new Error('disk full'); };
  assert.throws(() => approve(p), /disk full/);
  shelf.write = write;
  assert.deepEqual(decisions.get(priya, REPO, p.number), before);
  assert.equal(log().length, events, 'and nothing says it happened');
  assert.equal(approve(p).state, 'current');
});

test('a change made meanwhile is seen: the approval is asked again, on the new draft', () => {
  const { shelf, propose, decisions, all: { swaraj, priya } } = setup();
  const p = propose('Who wins?'), write = shelf.write;
  shelf.write = (...args) => {
    shelf.write = write;
    decisions.redraft(swaraj, REPO, p.proposal, { base: 0, text: { title: 'Who wins?', points: [point('The last one.', 1, { id: 1 })] } });
    return write.apply(shelf, args);
  };
  assert.throws(() => decisions.approve(priya, REPO, p.proposal, 1), status('Refused', /at draft 2 now/));
  assert.equal(decisions.get(priya, REPO, p.number).versions.length, 0);
});

test('to someone without the project nothing in it exists, an owner who lost it included', () => {
  const { decisions, propose, people, all: { max, priya, ana } } = setup();
  const p = propose('Who may see this?');
  const said = work => { try { work(); } catch (error) { return `${(error as Error).name}: ${(error as Error).message}`; } return 'answered'; };
  const never = said(() => decisions.get(ana, REPO, 99));
  assert.equal(never, 'NotFound: no such decision');
  for (const work of [
    () => decisions.get(max, REPO, p.number), () => decisions.list(max, REPO), () => decisions.ofProposal(max, REPO, p.proposal), () => decisions.folders(max, REPO),
    () => decisions.propose(max, REPO, { base: 0, text: { title: 'x', points: [point('x')] } }), () => decisions.redraft(max, REPO, p.proposal, {}), () => decisions.ask(max, REPO, p.proposal, 'x'),
    () => decisions.answer(max, REPO, p.proposal, 'q1', 'x'), () => decisions.approve(max, REPO, p.proposal, 1), () => decisions.turnDown(max, REPO, p.proposal, 'x'),
    () => decisions.takeBack(max, REPO, p.proposal), () => decisions.move(max, REPO, p.number, ''), () => decisions.delete(max, REPO, p.number), () => decisions.setFolders(max, REPO, {}),
    () => decisions.list(ana, '../people'),
  ]) assert.equal(said(work), never, String(work));
  people.get('priya').repos = [];
  assert.equal(said(() => decisions.approve(priya, REPO, p.proposal, 1)), never);
});

test('a decision made by a newer server is refused, never half read', () => {
  const { shelf, decisions, decided, all: { swaraj } } = setup();
  decided('Which format?'); decided('Another?');
  const key = `decisions/${REPO}/1.json`, { bytes, stamp } = shelf.read(key);
  shelf.write(key, Buffer.from(JSON.stringify({ ...JSON.parse(bytes!.toString('utf8')), format: 2 })), stamp);
  for (const work of [() => decisions.get(swaraj, REPO, 1), () => decisions.list(swaraj, REPO)]) assert.throws(work, status('Refused', /made by a newer server/));
});

test('the proposer changes and takes back; an owner turns down, with a reason; all three endings are final', () => {
  const { decisions, propose, state, all: { swaraj, priya } } = setup();
  const a = propose('One?'), b = propose('Two?');
  for (const work of [() => decisions.redraft(priya, REPO, a.proposal, {}), () => decisions.takeBack(priya, REPO, a.proposal), () => decisions.turnDown(swaraj, REPO, a.proposal, 'no')]) assert.throws(work, status('Forbidden'));
  decisions.ask(priya, REPO, a.proposal, 'Why?');
  assert.throws(() => decisions.answer(priya, REPO, a.proposal, 'q1', 'x'), status('Forbidden', /only swaraj/));
  assert.throws(() => decisions.answer(swaraj, REPO, a.proposal, 'q2', 'x'), status('NotFound'));
  assert.throws(() => decisions.turnDown(priya, REPO, a.proposal, ' '), status('BadRequest', /reason is missing/));
  assert.equal(state(1), 'proposed');
  assert.deepEqual(decisions.turnDown(priya, REPO, a.proposal, 'Too early.').proposals[0].ended!.reason, 'Too early.');
  decisions.takeBack(swaraj, REPO, b.proposal);
  assert.deepEqual([1, 2].map(state), ['never', 'never']);
  assert.throws(() => decisions.takeBack(swaraj, REPO, a.proposal), status('Refused', /was turned down/));
  assert.throws(() => decisions.ask(priya, REPO, b.proposal, 'x'), status('Refused', /was taken back/));
  assert.throws(() => decisions.propose(swaraj, REPO, { decision: 1, base: 0, text: { title: 'One?', points: [point('x')] } }), status('Refused', /not approved/));
});

test('a leaver\'s open proposals are taken back, and folders left without an owner are named', () => {
  const { decisions, propose, decided, log, all: { ana, priya } } = setup();
  const kept = decided('Approved already?'), open = propose('Still open?');
  assert.deepEqual(decisions.leaving('swaraj'), { proposals: 1, unowned: [] });
  decisions.leave('swaraj', 'ana');
  assert.equal(decisions.get(ana, REPO, open.number).proposals[0].state, 'taken-back');
  const { versions } = decisions.get(ana, REPO, kept.number);
  assert.equal(versions[0].by, 'swaraj');
  assert.deepEqual(decisions.leaving('priya').unowned, [], 'the top has an owner, who counts from now on');
  decisions.leave('priya', 'ana');
  assert.deepEqual(decisions.leaving('ana').unowned.map(f => f.folder), ['', 'sessions']);
  decisions.leave('ana', 'ana');
  const events = log().length;
  decisions.leave('ana', 'ana');
  assert.equal(log().length, events, 'asking again changes nothing');
  assert.throws(() => decisions.approve(priya, REPO, propose('And now?').proposal, 1), status('Refused', /nobody owns .* an Admin names who does/));
});

test('folders: an Admin names them, owners can read the project, and one in use stays', () => {
  const { decisions, decided, propose, numbers, all: { ana, priya } } = setup();
  const set = folders => decisions.setFolders(ana, REPO, folders);
  assert.throws(() => decisions.setFolders(priya, REPO, {}), status('Forbidden'));
  assert.throws(() => set({ sessions: ['max'] }), status('BadRequest', /max cannot own/));
  assert.throws(() => set({ sessions: ['nobody'] }), status('BadRequest', /nobody by that name/));
  for (const name of ['Sessions', 'a/b', '..', 'x'.repeat(41)]) assert.throws(() => set({ [name]: [] }), status('BadRequest', /not a folder name/));
  assert.throws(() => propose('Where?', undefined, { folder: 'constructor' }), status('BadRequest', /no folder constructor/));
  const d = decided('Where?');
  assert.throws(() => set({ '': ['ana'] }), status('Refused', /still holds D-1/));
  assert.throws(() => decisions.move(priya, REPO, d.number, ''), status('Forbidden', /move something there/));
  set({ '': ['ana'], sessions: ['priya'], safety: ['priya', 'priya'] });
  assert.deepEqual(decisions.folders(priya, REPO).safety, ['priya']);
  assert.equal(decisions.move(priya, REPO, d.number, 'safety').folder, 'safety');
  assert.deepEqual(numbers(priya, { folder: 'sessions' }), []);
  assert.deepEqual(Object.keys(set({ safety: [] })), ['', 'safety']);
});

test('what is sent is checked, and a refusal says which limit', () => {
  const { decisions, propose, decided, numbers, all: { swaraj, ana } } = setup();
  const bad = (message, points?, text = {}, more = {}) => assert.throws(() => decisions.propose(swaraj, REPO, { base: 0, text: { title: 'Which?', points: points ?? [point('This.')], ...text }, ...more } as any), status('BadRequest', message));
  bad(/title is missing/, undefined, { title: ' ' });
  bad(/title is longer than 120/, undefined, { title: 'x'.repeat(121) });
  bad(/at least one point/, []);
  bad(/points: at most 20/, Array(21).fill(point('x')));
  bad(/longer than 500/, [point('x'.repeat(501))]);
  bad(/reason of a new point is longer than 2000/, [point('x', 1, { why: 'x'.repeat(2001) })]);
  bad(/has no source/, [{ text: 'x' }]);
  bad(/t4 of session 91e3f03d, which is not on the server or not yours/, [{ text: 'x', sources: [{ session: PRIVATE, turn: 4 }] }]);
  assert.deepEqual(propose('Short?', [{ text: 'x', sources: [{ session: 'd49ef98a', turn: 1 }, ...at(1)] }]).proposals[0].drafts[0].points[0].sources, at(1), 'the start of an id is kept as the whole of it');
  decisions.delete(ana, REPO, 1);
  bad(/is a note/, [{ text: 'x', sources: [{ note: 'session of 2026-12-13' }] }]);
  bad(/a source is a session/, [{ text: 'x', sources: [{ session: '../../people', turn: 1 }] }]);
  bad(/is not text/, [{ text: 5, sources: at(1) }]);
  bad(/no point 7/, [point('x', 1, { id: 7 })]);
  bad(/there is no D-9/, undefined, { links: [{ type: 'relies-on', to: 'D-9' }] });
  bad(/a pull request, such as #12/, undefined, { links: [{ type: 'carried-out-by', to: 'D-1' }] });
  bad(/other names: at most 20/, undefined, { alsoKnownAs: Array(21).fill('x') });
  bad(/which version/, undefined, {}, { base: undefined });
  bad(/there is no folder/, undefined, {}, { folder: 'nowhere' });
  for (const nothing of [undefined, null, {}, { text: 'x' }]) assert.throws(() => decisions.propose(swaraj, REPO, nothing as any), error => error instanceof BadRequest);
  assert.deepEqual(numbers(swaraj, { state: 'all' }), [], 'nothing of it was kept');

  assert.equal(propose('Ten?', Array.from({ length: 10 }, (_, i) => point(`${i}`))).split, undefined);
  assert.equal(propose('Eleven?', Array.from({ length: 11 }, (_, i) => point(`${i}`))).split, true);
  const d = decided('Same?');
  assert.throws(() => decisions.propose(swaraj, REPO, { decision: d.number, base: 1, text: { title: d.versions[0].title, points: d.versions[0].points } }), status('BadRequest', /says already/));
  const unapproved = propose('Not yet?');
  bad(/never approved, so there is nothing to replace/, undefined, { links: [{ type: 'replaces', to: `D-${unapproved.number}` }] });
});
