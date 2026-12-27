// Decisions from the command line, against a real server, as an agent runs them: no terminal.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { runner } from './helpers/cli.ts';
import { recording, start as recorded, A } from './helpers/recorded.ts';

const HERS = 'd49ef98a-0000-4000-8000-000000000001';
/** Asha (an Admin) approves; Ravi proposes. sess-0001 went with commits, so both can open it. */
async function start(t) {
  const { app } = await recorded(t), url = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`;
  const as = async name => {
    const run = runner(url), { token } = app.people.addLaptop(name, 'decide');
    const login = await run(['login', url, '--with-token'], token);
    assert.equal(login.code, 0, login.out);
    const say = (args: string[], input?: string) => run([...args, ...(['decision', 'decisions'].includes(args[0]) && !args.includes('--all') ? ['--repo', 'acme/payments'] : [])], input);
    const ok = async (args: string[], says: RegExp | string, input?: string) => { const r = await say(args, input); assert.equal(r.code, 0, `${args.join(' ')}: ${r.out}`); if (typeof says === 'string') assert.equal(r.out, says); else assert.match(r.out, says); return r.out; };
    const no = async (args: string[], says: RegExp, input?: string) => { const r = await say(args, input); assert.equal(r.code, 1, `${args.join(' ')}: ${r.out}`); assert.match(r.out, says); return r.out; };
    return { ok, no, write: (name: string, text: string) => fs.writeFileSync(path.join(run.cwd, name), text), read: (name: string) => fs.readFileSync(path.join(run.cwd, name), 'utf8') };
  };
  const [asha, ravi] = await Promise.all([as('asha'), as('ravi')]);
  app.decisions.setFolders(app.people.get('asha')!, A, { '': ['asha'], sessions: [] });
  return { app, asha, ravi };
}
const PUSH = `---\nfolder: sessions\n---\n# How do sessions leave the laptop?\n\n- Only when the owner pushes them.\n  Why: watching live is a hassle\n  Source: sess-0001 t1\n- Possible secrets are replaced.\n  Source: sess-0001 t2\n`;

describe('decisions from the command line', { concurrency: 3 }, () => {
test('a decision from an empty draft to its second version, with a question on the way', async t => {
  const { asha, ravi } = await start(t);
  await ravi.ok(['decision', 'draft', 'push.md'], /^Written: push\.md/);
  await ravi.no(['decision', 'draft', 'push.md'], /there already\. Nothing was written/);
  await ravi.no(['decision', 'propose', 'push.md'], /^push\.md: line 2: name the folder/);
  ravi.write('push.md', PUSH);
  const sent = await ravi.ok(['decision', 'propose', 'push.md'], /^P-1, draft 1: a new decision, D-1; it holds once approved\.\npush\.md is now P-1: .*\nApproved by one of: asha$/);
  assert.doesNotMatch(sent, /you may/);
  assert.match(ravi.read('push.md'), /^---\ndecision: D-1\nproposal: P-1\nfolder: sessions\n---\n# How do sessions leave the laptop\?\n\n- \(1\) Only when/);

  await ravi.ok(['decisions'], /^No decisions here hold yet\./);
  await ravi.ok(['decision', 'D-1'], /is only proposed: nothing is decided yet/);
  await asha.ok(['whoami'], /Decisions waiting for you: 1/);
  await asha.ok(['decisions', '--waiting', '--all'], /^acme\/payments {2}D-1 .*\n.*proposed, not decided · sessions\n {6}P-1@1 {2}by ravi, .*\nRead one: wisdom server decision P-1 --repo/);
  await asha.ok(['decision', 'P-1'], /proposed, not decided · draft 1 of 1 · by ravi[^]*From: sess-000\/t1 {2}.*: "[^]*Close decisions looked at: none[^]*You may approve it: wisdom server decision approve P-1@1/);

  await asha.ok(['decision', 'ask', 'P-1', 'What', 'do', 'others', 'see?'], 'Asked ravi, as q1 on P-1.');
  await ravi.ok(['decisions', '--waiting'], /1 question without an answer, for you/);
  await ravi.ok(['decision', 'P-1'], /q1 {2}asha: What do others see\?\n {6}no answer yet[^]*Answer: wisdom server decision answer P-1 q1/);
  await ravi.ok(['decision', 'answer', 'P-1', 'q1', '--file', '-'], /^Answered q1 on P-1\./, 'The last version pushed.');
  await ravi.ok(['decisions', '--waiting'], 'Nothing waits for you.');
  ravi.write('push.md', `${ravi.read('push.md').trimEnd()}\n- Others see the last version pushed.\n  Source: P-1\n`);
  await ravi.ok(['decision', 'propose', 'push.md'], /^P-1, draft 2: /);

  await asha.no(['decision', 'approve', 'P-1'], /P-1@2 is the last one\. Nothing was approved/);
  await asha.no(['decision', 'approve', 'P-1@1'], /at draft 2 now/);
  await ravi.no(['decision', 'approve', 'P-1@2'], /only an owner/);
  await asha.ok(['decision', 'approve', 'P-1@2'], 'Approved P-1: D-1 is at version 1, and holds from now on.');
  await ravi.no(['decision', 'propose', 'push.md'], /P-1 was approved\. To propose it anew/);

  await ravi.ok(['decision', 'draft', 'D-1', 'change.md'], /Written/);
  assert.match(ravi.read('change.md'), /\n\n## What changed since\n$/);
  ravi.write('change.md', ravi.read('change.md').replace('Only when the owner pushes them.', 'Only when the owner pushes them, or when a commit takes them.').replace(/- \(2\)[^]*?(?=- \(3\))/, ''));
  await ravi.ok(['decision', 'propose', 'change.md'], /^P-2, draft 1: a change to D-1; its version 1 holds until this is approved/);
  const shown = await asha.ok(['decision', 'P-2'], /Changes D-1, written on its version 1: point 1 changed; point 2 removed\nWhat changed since: not said/);
  assert.match(shown, /CHANGED {2}\(1\) Only .*takes them\.[^]*Before: Only when the owner pushes them\.[^]*as it is \(3\)[^]*REMOVED {2}\(2\) Possible secrets/);
  await asha.ok(['decision', 'approve', 'P-2@1'], /D-1 is at version 2/);
  await ravi.ok(['decision', 'D-1'], /^D-1 {2}How do.*\ncurrent, version 2 · folder sessions · by ravi, approved by asha[^]*From: the questions on P-1[^]*version 2 .*P-2: point 1 changed; point 2 removed\n {2}version 1 /);
  await ravi.ok(['decision', 'D-1@1'], /version 1, an earlier one: version 2 came after[^]*Possible secrets/);
  await ravi.no(['decision', 'D-1@9'], /has no version 9/);
  assert.equal(JSON.parse(await ravi.ok(['decision', 'D-1', '--json'], /./)).versions.length, 2);
  await ravi.ok(['decisions'], /^D-1 {2}How do.*\n {6}current · version 2 · sessions · ravi/);
});

test('close decisions are shown and must be answered; replacing one is warned of and agreed to', async t => {
  const { asha, ravi } = await start(t), other = (title, text) => `# ${title}\n\n- ${text}\n  Source: sess-0001 t1\n`;
  ravi.write('push.md', PUSH);
  await ravi.ok(['decision', 'propose', 'push.md'], /P-1/);
  await asha.ok(['decision', 'approve', 'P-1@1'], /Approved/);
  ravi.write('live.md', other('When do sessions leave the laptop?', 'Sessions leave the laptop live, not only when the owner pushes them.'));
  const refused = await ravi.no(['decision', 'propose', 'live.md'], /D-1 is close to this[^]*D-1@1 {2}How do sessions leave the laptop\?\n {4}\(1\) Only[^]*Nothing was sent\.[^]*--unrelated D-1@1/);
  assert.doesNotMatch(refused, /P-2/);
  assert.equal(ravi.read('live.md'), other('When do sessions leave the laptop?', 'Sessions leave the laptop live, not only when the owner pushes them.'), 'the file is as it was');
  await ravi.no(['decision', 'propose', 'live.md', '--replaces', 'D-1'], /which version of D-1 you read/);
  await ravi.no(['decision', 'propose', 'live.md', '--replaces', 'D-1@1', '--unrelated', 'D-1@1'], /D-1 is there twice/);
  await ravi.no(['decision', 'propose', 'live.md', '--replaces', 'D-1@1'], /this replaces D-1 \("How do sessions leave the laptop\?", version 1, by ravi\), which then no longer holds\. Nothing was done\..*--yes/);
  await ravi.ok(['decision', 'propose', 'live.md', '--replaces', 'D-1@1', '--yes'], /P-2, draft 1: a new decision, D-2/);
  assert.match(ravi.read('live.md'), /## Links\n\n- replaces D-1\n/);

  // The next draft keeps what was said, and does not ask again.
  ravi.write('live.md', `${ravi.read('live.md')}\n## What changed since\n\nPeople asked for it.\n`);
  await ravi.ok(['decision', 'propose', 'live.md'], /P-2, draft 2/);
  await asha.ok(['decision', 'P-2'], /WARNING: once approved, D-1 \("How do sessions leave the laptop\?"\) no longer holds\. Read the other side: wisdom server decision D-1\nWhat changed since: People asked for it\.[^]*looked at:\n {2}replaces {8}D-1@1 {2}How do/);
  await asha.ok(['decisions', '--waiting'], /P-2@2 {2}by ravi, \S+\n {10}WOULD REPLACE D-1 {2}How do sessions leave the laptop\?/);
  await asha.ok(['decision', 'approve', 'P-2@2'], /D-2 is at version 1.*D-1 no longer holds\./);
  await ravi.ok(['decision', 'D-1'], /REPLACED by D-2: it no longer holds/);
  await ravi.ok(['decisions', '--state', 'replaced'], /REPLACED by D-2/);
  await asha.no(['decision', 'delete', 'D-2'], /deletes D-2.*D-1, which it replaced, may hold again\..*Nothing was done/);
  await asha.ok(['decision', 'delete', 'D-2', '--yes'], 'Deleted D-2. D-1 holds again.');
});

test('one written on an old version says what to do; two said twice at once are both told', async t => {
  const { asha, ravi } = await start(t);
  ravi.write('push.md', PUSH);
  await ravi.ok(['decision', 'propose', 'push.md'], /P-1/);
  await asha.ok(['decision', 'approve', 'P-1@1'], /Approved/);
  for (const n of [1, 2]) { await ravi.ok(['decision', 'draft', 'D-1', `${n}.md`], /Written/); ravi.write(`${n}.md`, ravi.read(`${n}.md`).replace('pushes them', `pushes them, way ${n}`)); await ravi.ok(['decision', 'propose', `${n}.md`], new RegExp(`P-${n + 1}, draft 1`)); }
  const both = await asha.no(['decision', 'approve', 'P-2@1', 'P-3@1'], /P-2: approved\. D-1 is at version 2\.\nP-3: not approved\. D-1 is at version 2 now/);
  assert.match(both, /1 of 2 not approved/);
  await asha.ok(['decision', 'P-3'], /WARNING: D-1 is at version 2 now\. This cannot .* Since then: version 2, point 1 changed\.[^]*You may turn it down: wisdom server decision turn-down P-3 "<reason>" {3}or ask ravi/);
  await asha.ok(['decisions', '--waiting'], /P-3@1 .* · needs a new draft: D-1 is at version 2 now/);
  await ravi.no(['decision', 'propose', '2.md'], /at version 2 now[^]*In the file, set version: 2/);
  ravi.write('2.md', ravi.read('2.md').replace('version: 1', 'version: 2'));
  await ravi.ok(['decision', 'propose', '2.md'], /P-3, draft 2/);
  await asha.no(['decision', 'turn-down', 'P-3'], /^Use: wisdom server decision turn-down/);
  await asha.ok(['decision', 'turn-down', 'P-3', 'One', 'way is enough'], 'Turned down P-3. D-1 stays at version 2.');
  await ravi.ok(['decision', 'D-1'], /P-3 {2}turned down by asha, .*: One way is enough/);
  await ravi.ok(['decision', 'draft', 'P-3'], /^---\ndecision: D-1\nversion: 2\nfolder: sessions\n---\n/);
  await ravi.ok(['decision', 'draft', 'D-1', 'again.md'], /Written/);
  ravi.write('again.md', ravi.read('again.md').replace('way 1', 'way 3'));
  await ravi.ok(['decision', 'propose', 'again.md'], /P-4/);
  await asha.no(['decision', 'take-back', 'P-4'], /only ravi/);
  await ravi.ok(['decision', 'take-back', 'P-4'], 'Took back P-4. D-1 stays at version 2.');
});

test('--check says what stands in the way and sends nothing; a conflict says where', async t => {
  const { app, asha, ravi } = await start(t);
  ravi.write('push.md', PUSH);
  await ravi.ok(['decision', 'propose', 'push.md', '--check'], 'Nothing stands in its way. Nothing was sent.');
  await ravi.ok(['decision', 'propose', 'push.md'], /P-1, draft 1/);
  await asha.ok(['decision', 'approve', 'P-1@1'], /Approved/);
  app.sessions.push('ravi', HERS, recording(HERS, 5, [['Only I should see it']]), { repo: A });
  const live = `# When do sessions leave the laptop?\n\n- Sessions leave the laptop live, not only when the owner pushes them.\n  Source: d49ef98a t1\n`;
  ravi.write('live.md', live);
  await ravi.ok(['decision', 'propose', 'live.md', '--check'], /^Close to it, and not said yet[^]*D-1@1 {2}How do[^]*only the points with the most words in common[^]*first turn up to the last one cited:\n {2}d49ef98a-\S+ up to t1: Only I should see it\n.*--open d49ef98a-\S+\/t1\nNothing was sent\.$/);
  assert.equal(ravi.read('live.md'), live);
  await asha.ok(['decisions', '--waiting'], 'Nothing waits for you.');
  await ravi.no(['decision', 'propose', 'live.md', '--conflicts-with', 'D-1@1'], /Say where they disagree/);
  const where = 'D-1@1=point 1, which says only by a push, never live';
  await ravi.ok(['decision', 'propose', 'live.md', '--conflicts-with', where, '--open', 'd49ef98a/t1', '--check'], 'Nothing stands in its way. Nothing was sent.');
  await ravi.ok(['decision', 'propose', 'live.md', '--conflicts-with', where, '--open', 'd49ef98a/t1'], /P-2, draft 1/);
  await asha.ok(['decision', 'P-2'], /Conflicts with: D-1 {2}How do[^]*conflicts-with {2}D-1@1 {2}How do.*\n +point 1, which says only by a push, never live/);
  ravi.write('live.md', ravi.read('live.md').replace('live, not', 'live, and not'));
  await ravi.ok(['decision', 'propose', 'live.md', '--check'], /Nothing stands/);
  await ravi.ok(['decision', 'propose', 'live.md'], /P-2, draft 2/);
  await asha.ok(['decision', 'P-2'], /never live/);
});

test('what one person proposed is listed, also what came to nothing', async t => {
  const { asha, ravi } = await start(t);
  ravi.write('push.md', PUSH);
  await ravi.ok(['decision', 'propose', 'push.md'], /P-1/);
  await asha.ok(['decision', 'turn-down', 'P-1', 'No'], /Turned down/);
  await asha.ok(['decisions', '--by', 'ravi'], /^D-1 {2}How do sessions leave the laptop\?\n {6}never approved · sessions\n {6}P-1 {2}by ravi: turned down, \S+$/);
  await ravi.ok(['decisions', '--by', 'asha'], /^asha proposed nothing here\./);
  await ravi.no(['decisions', '--by', 'asha', '--waiting'], /use one of them/);
  await ravi.no(['search', '--by', 'asha', '--level', 'decision'], /decisions --by asha/);
  await ravi.ok(['decisions', '--help'], /^Decisions: what the team has decided/);
});

test('the sessions it cites go with a proposal, once the person says so for each', async t => {
  const { app, asha, ravi } = await start(t), cite = s => `# Who sees it?\n\n- Only its owner.\n  Source: ${s} t1\n`;
  ravi.write('who.md', cite(HERS));
  await ravi.no(['decision', 'propose', 'who.md'], /Everyone who can read this project could then read:\n {2}d49ef98a-\S+ up to t1 \(not on the server yet, or not yours[^]*Nothing was done\. Ask the person first; once they agree, run it again with --open d49ef98a-0000-4000-8000-000000000001\/t1\./);
  await ravi.no(['decision', 'propose', 'who.md', '--yes'], /Nothing was done/);
  await ravi.no(['decision', 'propose', 'who.md', '--open', `${HERS}/t1`], /has to be pushed from the repository it was recorded in\. Nothing was proposed/);
  await ravi.no(['decision', 'propose', 'who.md', '--open', HERS], /--open names a session and the turn it goes up to/);
  app.sessions.push('ravi', HERS, recording(HERS, 5, [['Only I should see it'], ['And later']]), { repo: A });
  ravi.write('who.md', cite('d49ef98a'));
  await ravi.no(['decision', 'propose', 'who.md'], /up to t1: Only I should see it\n.*Nothing was done/);
  assert.doesNotMatch(await ravi.ok(['decision', 'propose', 'who.md', '--open', 'd49ef98a/t1'], /^P-1, draft 1/), /cannot open/);
  assert.match(await asha.ok(['decision', 'P-1'], /./), /From: d49ef98a\/t1 {2}ravi, .*: "Only I should see it"/);
  await asha.no(['links', 'd49ef98a/t2'], /nothing you can read here/);
  await ravi.ok(['sessions', '--in-decisions'], /^d49ef98a-\S+ .*Only I should see it {2}open to the project up to t1\n {4}P-1 \(proposed, D-1\) {2}Who sees it\? {2}t1$/);
  await asha.ok(['sessions', '--in-decisions'], 'No decision cites a session of yours yet.');
  await asha.ok(['decision', 'approve', 'P-1@1'], /Approved/);
  await ravi.ok(['sessions', '--in-decisions', '--search', 'who sees'], /D-1 {2}Who sees it/);
  await ravi.no(['delete', HERS], /D-1 cites it: what is decided stays, and nobody can open the source any more\./);
  // Asha changes another part of it, and is asked nothing of the turn that stays.
  await asha.ok(['decision', 'draft', 'D-1', 'who.md'], /Written/);
  asha.write('who.md', asha.read('who.md').replace('Who sees it?', 'Who sees a session?'));
  await asha.ok(['decision', 'propose', 'who.md'], /you may: wisdom server decision approve P-2@1/);
  await asha.ok(['decision', 'move', 'D-1', '--to', 'sessions'], 'D-1 is in the folder sessions.');
  await asha.ok(['decisions', '--folder', 'top'], /^No decisions here hold yet/);
});

test('an Admin makes folders and names who approves in each', async t => {
  const { app, asha, ravi } = await start(t);
  await ravi.ok(['decision', 'folders'], 'top  asha\nsessions  asha (as at the top)');
  await ravi.no(['decision', 'folder', 'x', '--owners', 'ravi'], /only an Admin/);
  await asha.ok(['decision', 'folder', 'sessions', '--owners', 'ravi,asha'], 'top  asha\nsessions  ravi, asha');
  await asha.ok(['decision', 'folder', 'plans', '--owners', ''], /^plans {2}asha \(as at the top\)$/m);
  await asha.ok(['decision', 'folder', 'plans', '--none'], 'top  asha\nsessions  ravi, asha');
  await asha.no(['decision', 'folder', 'plans', '--none'], /There is no folder plans/);
  await asha.no(['decision', 'folder', 'plans'], /^Use: .* --owners/);
  assert.deepEqual(app.decisions.folders(app.people.get('asha')!, A), { '': ['asha'], sessions: ['ravi', 'asha'] });
});

test('a command typed wrong says how it goes, and changes nothing', async t => {
  const { ravi } = await start(t);
  for (const [args, says] of [[['D3'], /^Use: wisdom server decision <D-3 \| P-7>/], [['approve', 'D-3@1'], /D-3@1 is not a proposal, such as P-7/], [['approve'], /^Use/], [['ask', 'P-1'], /^Use: .* ask <P-7> <question>/], [['answer', 'P-1', 'yes'], /^Use: .* answer/], [['move', 'D-1'], /--to <folder>/], [['P-9'], /no such proposal/], [['D-9'], /no such decision/], [['propose', 'none.md'], /none\.md/]] as [string[], RegExp][]) await ravi.no(['decision', ...args], says);
  await ravi.no(['decisions', 'secrets'], /search <words> --level decision/);
  await ravi.ok(['--help'], /decision approve <P-7@2>/);
});
});
