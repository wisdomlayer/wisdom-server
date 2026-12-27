import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { installSkills, refreshSkills } from '../src/skills.ts';
import { gitText, newRepo } from './helpers/git.ts';

test('setup gives Claude Code and Codex this package\'s skills, kept out of git', () => {
  const repo = newRepo();
  const source = fs.readFileSync(new URL('../skills/session-intent/SKILL.md', import.meta.url), 'utf8');

  assert.deepEqual(installSkills(repo), ['pr-intent', 'session-intent', 'wisdom-decisions', 'wisdom-handoff', 'wisdom-projects', 'wisdom-search', 'wisdom-sessions', 'wisdom-team'].flatMap(n => [`added in .claude/skills/${n}/`, `added in .agents/skills/${n}/`]));
  for (const place of ['.claude', '.agents']) assert.equal(fs.readFileSync(path.join(repo, place, 'skills', 'session-intent', 'SKILL.md'), 'utf8'), source);
  assert.equal(gitText(repo, ['status', '--porcelain']), '', 'nothing for git to commit');

  fs.writeFileSync(path.join(repo, '.claude', 'skills', 'session-intent', 'SKILL.md'), 'old');
  assert.deepEqual(installSkills(repo).slice(2, 4), ['updated in .claude/skills/session-intent/', 'already in .agents/skills/session-intent/']);
  const exclude = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter(l => l === '/.claude/skills/session-intent/').length, 1, 'excluded once');
});

test('after an upgrade the skills are brought up to date where setup put them, and nowhere else', () => {
  const repo = newRepo(), at = (place: string, name: string) => path.join(repo, place, 'skills', name, 'SKILL.md'), inner = path.join(repo, 'src', 'deep');
  fs.mkdirSync(inner, { recursive: true });
  assert.deepEqual(refreshSkills(repo), [], 'no setup here: nothing is put here');
  assert.equal(fs.existsSync(path.join(repo, '.claude')), false);

  installSkills(repo);
  assert.deepEqual(refreshSkills(inner), [], 'the same version');
  const now = fs.readFileSync(at('.claude', 'wisdom-search'), 'utf8'), exclude = path.join(repo, '.git', 'info', 'exclude');
  fs.writeFileSync(at('.claude', 'wisdom-search'), 'old');
  // Taken out by the person, and one that the version before did not have.
  fs.rmSync(path.dirname(at('.claude', 'wisdom-team')), { recursive: true });
  for (const place of ['.claude', '.agents']) fs.rmSync(path.dirname(at(place, 'wisdom-handoff')), { recursive: true });
  fs.writeFileSync(exclude, fs.readFileSync(exclude, 'utf8').split('\n').filter(l => !l.includes('wisdom-handoff')).join('\n'));
  assert.deepEqual(refreshSkills(inner), ['wisdom-handoff', 'wisdom-search']);
  assert.equal(fs.readFileSync(at('.claude', 'wisdom-search'), 'utf8'), now);
  assert.deepEqual([fs.existsSync(at('.claude', 'wisdom-team')), fs.existsSync(at('.agents', 'wisdom-handoff'))], [false, true]);
  assert.equal(gitText(repo, ['status', '--porcelain']), '', 'nothing for git to commit');

  fs.writeFileSync(at('.claude', 'wisdom-search'), 'the team\'s own words');
  gitText(repo, ['add', '-f', at('.claude', 'wisdom-search')]);
  assert.deepEqual(refreshSkills(repo), [], 'git tracks it: the team\'s to change');
});

test('a skill of the repository\'s own with the same name is never written over, added to or hidden from git', () => {
  const repo = newRepo(), folder = (place: string, name: string) => path.join(repo, place, 'skills', name), at = (place: string, name: string) => path.join(folder(place, name), 'SKILL.md');
  const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const exclude = () => fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
  write(at('.claude', 'pr-intent'), 'ours at Acme, not committed yet');
  write(at('.claude', 'session-intent'), 'ours at Acme, committed');
  gitText(repo, ['add', at('.claude', 'session-intent')]);
  write(path.join(folder('.agents', 'wisdom-team'), 'notes.md'), 'a folder of theirs with no SKILL.md');

  const check = (when: string) => {
    assert.equal(fs.readFileSync(at('.claude', 'pr-intent'), 'utf8'), 'ours at Acme, not committed yet', when);
    assert.equal(fs.readFileSync(at('.claude', 'session-intent'), 'utf8'), 'ours at Acme, committed', when);
    assert.deepEqual(fs.readdirSync(folder('.agents', 'wisdom-team')), ['notes.md'], when);
    assert.doesNotMatch(exclude(), /\.claude\/skills\/(pr|session)-intent|\.agents\/skills\/wisdom-team/, when);
  };
  const said = installSkills(repo);
  check('setup');
  assert.deepEqual(said.filter(s => s.startsWith('left')).map(s => /in (\S+)\/:/.exec(s)?.[1]), ['.claude/skills/pr-intent', '.claude/skills/session-intent', '.agents/skills/wisdom-team']);
  assert.equal(said.filter(s => s.startsWith('added')).length, 13, 'the rest is installed');
  assert.match(gitText(repo, ['status', '--porcelain', '-uall']), /\?\? \.claude\/skills\/pr-intent\/SKILL\.md/, 'git still shows it, to be committed');

  assert.deepEqual(refreshSkills(repo), []);
  check('a later command');
  installSkills(repo);
  check('setup again');
});

test('in a second worktree ours are kept up to date and theirs are left alone', () => {
  const repo = newRepo(), tree = `${repo}-second`;
  gitText(repo, ['commit', '-q', '--allow-empty', '-m', 'first']);
  gitText(repo, ['worktree', 'add', '-q', tree]);
  const at = (name: string) => path.join(tree, '.claude', 'skills', name, 'SKILL.md');
  fs.mkdirSync(path.dirname(at('pr-intent')), { recursive: true });
  fs.writeFileSync(at('pr-intent'), 'theirs');
  installSkills(tree);
  assert.equal(fs.readFileSync(at('pr-intent'), 'utf8'), 'theirs');
  assert.equal(gitText(tree, ['status', '--porcelain', '-uall']).trim(), '?? .claude/skills/pr-intent/SKILL.md', 'only theirs is for git to commit');
  fs.writeFileSync(at('wisdom-search'), 'old');
  assert.deepEqual(refreshSkills(tree), ['wisdom-search']);
  assert.equal(fs.readFileSync(at('pr-intent'), 'utf8'), 'theirs');
});

test('a skill of theirs with one of our names does not mean that setup was run', () => {
  const repo = newRepo(), folder = path.join(repo, '.claude', 'skills', 'pr-intent');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'SKILL.md'), 'theirs');
  assert.deepEqual(refreshSkills(repo), []);
  assert.deepEqual(fs.readdirSync(path.join(repo, '.claude', 'skills')), ['pr-intent'], 'nothing of ours is put beside it');
});
