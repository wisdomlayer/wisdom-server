// The skills this package gives a project's coding agents: copied where Claude Code
// (.claude/skills/) and Codex (.agents/skills/) look. Kept out of git, as Wisdom keeps its own
// reading skill (`wisdom connect`): each person's setup puts them there. A line in git's info/exclude
// is also how one of ours is told from a skill of theirs with the same name, which is never touched.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills');
const PLACES = ['.claude/skills', '.agents/skills'];

/** Installs or refreshes each skill; returns one line per place saying what happened. */
export function installSkills(project: string): string[] {
  const said: string[] = [];
  for (const name of fs.readdirSync(SOURCE).sort()) {
    const text = fs.readFileSync(path.join(SOURCE, name, 'SKILL.md'), 'utf8');
    for (const place of PLACES) {
      const file = path.join(project, place, name, 'SKILL.md');
      if (theirs(project, place, name, text)) { said.push(`left as it is in ${place}/${name}/: you have one of your own with this name, so ours is not there. To have both, rename yours and run setup again`); continue; }
      const was = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (was !== text) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      }
      said.push(`${was === null ? 'added in' : was === text ? 'already in' : 'updated in'} ${place}/${name}/`);
      ignore(project, `${place}/${name}/`);
    }
  }
  return said;
}

/**
 * After an upgrade the copies are those of the version before, and tell agents of commands as they
 * were. So every command brings them up to date where setup put them, and nowhere else: one that was
 * taken out since stays out, and one that git tracks is the team's to change. Returns the names.
 */
export function refreshSkills(from: string): string[] {
  const project = projectAbove(from);
  if (!project) return [];
  const put = excluded(project), names = new Set<string>(), all = fs.readdirSync(SOURCE).sort();
  for (const place of PLACES) {
    // Setup was run here: one of ours is there, not only one of theirs with the same name.
    if (!all.some(name => put?.includes(`/${place}/${name}/`) && fs.existsSync(path.join(project, place, name, 'SKILL.md')))) continue;
    for (const name of all) {
      const text = fs.readFileSync(path.join(SOURCE, name, 'SKILL.md'), 'utf8'), file = path.join(project, place, name, 'SKILL.md'), was = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (was === text || (was === null && (!put || put.includes(`/${place}/${name}/`))) || theirs(project, place, name, text)) continue;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      ignore(project, `${place}/${name}/`);
      names.add(name);
    }
  }
  return [...names];
}

/** Without asking git, since every command looks. */
function projectAbove(from: string): string | undefined {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    if (dir === path.dirname(dir)) return undefined;
  }
}
/** Is this skill's folder the repository's own: git tracks it, or something is in it that setup did not put there? One that is word for word ours is ours. */
function theirs(project: string, place: string, name: string, ours: string): boolean {
  const folder = path.join(project, place, name), file = path.join(folder, 'SKILL.md');
  if (!fs.existsSync(folder) || !fs.readdirSync(folder).length) return false;
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === ours) return false;
  return !excluded(project)?.includes(`/${place}/${name}/`) || tracked(project, folder);
}
const tracked = (project: string, file: string) => spawnSync('git', ['ls-files', '--error-unmatch', '--', file], { cwd: project, stdio: 'ignore', windowsHide: true }).status === 0;
/** Git's info/exclude. A second worktree has a file for its .git, which leads to the folder all of them share. */
function excludeFile(project: string): string {
  let git = path.join(project, '.git');
  if (fs.statSync(git).isFile()) {
    git = path.resolve(project, /^gitdir: (.+)$/m.exec(fs.readFileSync(git, 'utf8'))![1].trim());
    const shared = path.join(git, 'commondir');  // not there in a submodule
    if (fs.existsSync(shared)) git = path.resolve(git, fs.readFileSync(shared, 'utf8').trim());
  }
  return path.join(git, 'info', 'exclude');
}
/** Its lines; undefined where there is none. */
function excluded(project: string): string[] | undefined {
  try { return fs.readFileSync(excludeFile(project), 'utf8').split(/\r?\n/); } catch { return undefined; }
}

/** Keeps a path out of git through info/exclude, which is never committed. */
function ignore(project: string, entry: string): void {
  const file = excludeFile(project);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).includes(`/${entry}`)) return;
  fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}/${entry}\n`);
}
