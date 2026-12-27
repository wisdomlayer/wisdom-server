// Bringing in what a team decided already, from the command line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/src/app.ts';
import { readImport } from '../src/decision-import.ts';
import { tempDir } from './helpers/git.ts';
import { runner } from './helpers/cli.ts';

const REPO = 'repo-aaaa-1111';
const FILE = `---
folder: sessions
---
# How do sessions leave the laptop?

- Only by a push.
  Why: live is a hassle
  Source: note "session of 2026-12-13"
- Possible secrets are replaced.

---
folder: sessions
---
# When do sessions leave the laptop?

- Only by a push of its owner.

---
folder: top
---
# Which cloud?

- Azure.

# Left out

- Build one feature at a time
  Why: how we work, not how the product is
`;

test('rules a team has come in from one file: sent, read as one page, changed, approved once', async t => {
  const app = createApp(tempDir('we-bring-'));
  await new Promise<void>(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.httpServer.close(resolve)));
  const url = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`, run = runner(url), { token } = app.people.add('asha', { admin: true, repos: [REPO] });
  app.decisions.setFolders(app.people.get('asha')!, REPO, { '': ['asha'], sessions: [] });
  fs.writeFileSync(path.join(run.cwd, 'wisdom-team.yaml'), `version: 1\nrepoId: ${REPO}\nserver: ${url}\n`);
  (await import('node:child_process')).execFileSync('git', ['init', '-q'], { cwd: run.cwd });
  await run(['login', url, '--with-token'], token);
  const file = path.join(run.cwd, 'rules.md'), says = async (args: string[], what: RegExp | string, code = 0) => { const r = await run(args); assert.equal(r.code, code, r.out); if (typeof what === 'string') assert.equal(r.out, what); else assert.match(r.out, what); return r.out; };

  fs.writeFileSync(file, FILE.replace('folder: sessions', 'folder: nowhere'));
  await says(['decision', 'import', 'rules.md'], /decision 1: there is no folder nowhere/, 1);
  fs.writeFileSync(file, FILE);
  const id = /^Import (i-\w{8}), draft 1: 3 decisions\. .*\nrules\.md is now i-\w{8}: .*\n2 decisions are close to another/.exec(await says(['decision', 'import', 'rules.md'], /./))![1];
  assert.deepEqual({ ...readImport(fs.readFileSync(file, 'utf8')), id: undefined }, { ...readImport(FILE), id: undefined }, 'the file says what it said');
  await says(['decisions', '--waiting'], new RegExp(`^${id}@1 {2}3 decisions to bring in, by asha.*\\nRead one: wisdom server decision ${id}$`));
  await says(['decision', id], /3 decisions in 2 folders · draft 1[^]*\nsessions\n {2}1\. How do[^]*From: session of 2026-12-13[^]*From: no source recorded[^]*CLOSE TO 2 here, "When do[^]*\ntop\n {2}3\. Which cloud\?[^]*Left out\n {2}- Build one[^]*approve all of it: .*@1$/);

  // Two that are one: the second is taken out, and the file sent again is the next draft.
  const text = fs.readFileSync(file, 'utf8'), from = text.indexOf('---\nfolder: sessions', text.indexOf('How do'));
  fs.writeFileSync(file, text.slice(0, from) + text.slice(text.indexOf('---\nfolder: top')));
  await says(['decision', 'import', 'rules.md'], new RegExp(`^Import ${id}, draft 2: 2 decisions\\.`));
  await says(['decision', 'approve', id], /@2 is the last one\. Nothing was approved/, 1);
  await says(['decision', 'approve', `${id}@1`], /at draft 2 now/, 1);
  await says(['decision', 'approve', `${id}@2`], `Approved ${id}: 2 decisions made, D-1 to D-2.`);
  await says(['decision', id], /was approved by asha, .* It made 2 decisions: D-1 to D-2\.$/);
  await says(['decision', 'D-1'], /From: session of 2026-12-13 \(not linked to a turn\)[^]*no source recorded[^]*brought in from elsewhere/);
  await says(['decision', 'draft', id], /was approved: change its decisions one by one/, 1);

  fs.writeFileSync(file, FILE);
  const again = /^Import (i-\w{8}), draft 1: 3 decisions, 2 of them here already/.exec(await says(['decision', 'import', 'rules.md'], /./))![1];
  await says(['decision', 'draft', again], new RegExp(`^---\\nimport: ${again}\\n---\\n\\n---\\nfolder: sessions`));
  await says(['decision', 'take-back', again], `Took back ${again}, words and all.`);
  await says(['decisions', '--waiting'], 'Nothing waits for you.');
});

test('a mistake in the file is named by its line in it', () => {
  for (const [text, says] of [['', /^line 1: each decision starts/], ['# Q?\n\n- a\n', /^line 1: each decision starts/], [FILE.replace('- Azure.', 'Azure.'), /^line 23: this line has no place/], [FILE.replace('  Why: how we work, not how the product is\n', ''), /left out: say why/], [FILE.replace('folder: top', 'decision: D-3'), /^line 18: .*no number yet/], ['---\nfolder: a\n# Q?\n', /^line 1: /], [`${FILE}\n---\nfolder: top\n---\n# Q?\n\n- a\n`, /^line 30: what was left out comes at the end/]] as [string, RegExp][])
    assert.throws(() => readImport(text), (e: Error) => says.test(e.message) || assert.fail(e.message));
});
