#!/usr/bin/env node
// Setting up people on the server's own machine, before anyone can sign in (the first Admin).
// In the image it is `wisdom-admin <command>` (Dockerfile). Later Admins use the API (/v1/people) or the dashboard.
//   node server/src/admin.ts add <name> [--admin] --github <username>   they sign in with GitHub
//   node server/src/admin.ts add <name> [--admin] [--repos <id,id|*>]   prints a new token, once
//   node server/src/admin.ts github                                     checks the GitHub App's setup
//   node server/src/admin.ts remove <name> [--to <name>[,<repo id>:<name>]]   --to: who owns their sessions now
//   node server/src/admin.ts list
//   node server/src/admin.ts backup                 makes a backup now, in WISDOM_BACKUP_DIR
//   node server/src/admin.ts backups                lists them
//   node server/src/admin.ts restore <backup|latest> --into <empty folder>
//   node server/src/admin.ts check                  is everything in the server's data whole?
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { folderShelf } from './shelf/folder.ts';
import { wisdomServer } from './app.ts';
import { backups, checkShelf } from './backup.ts';
import { githubFromEnv } from './hosts/github.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { admin: { type: 'boolean' }, repos: { type: 'string' }, github: { type: 'string' }, to: { type: 'string' }, into: { type: 'string' } } });
const NOT_SET_UP = 'GitHub is not set up: set WISDOM_PUBLIC_URL and WISDOM_GITHUB_OWNER, _CLIENT_ID, _CLIENT_SECRET and _PRIVATE_KEY (or _PRIVATE_KEY_FILE)';
const dataDir = path.resolve(process.env.WISDOM_SERVER_DATA ?? 'data');
const server = wisdomServer({ shelf: folderShelf(dataDir) });
const kept = () => {
  if (!process.env.WISDOM_BACKUP_DIR) throw new Error('Set WISDOM_BACKUP_DIR to the folder the backups are in');
  return backups(path.resolve(process.env.WISDOM_BACKUP_DIR));
};
/** Says whether a data folder is whole. */
function report(folder: string): void {
  const { wrong, people, sessions, repositories, items } = checkShelf(folderShelf(folder));
  console.log(`${people} people, ${sessions} sessions of their own, ${repositories} repositories with ${items} records, links and sessions.`);
  for (const line of wrong.slice(0, 50)) console.error(`  ${line}`);
  if (wrong.length) throw new Error(`NOT WHOLE: ${wrong.length} thing(s) wrong in ${folder}`);
  console.log('Everything is there, and every file is what it should be.');
}
const [command, name] = positionals;

try {
  if (command === 'github') {
    const host = githubFromEnv(process.env, fs.readFileSync);
    if (!host) throw new Error(NOT_SET_UP);
    const repos = await host.repositories();
    console.log(`The App is installed on ${repos.length} ${repos.length === 1 ? 'repository' : 'repositories'}.`);
    const answers = await host.readers(repos.map(r => r.id));
    for (const r of repos) console.log(`  ${r.name}: ${r.everyone ? 'open to everyone' : `${answers.get(r.id)?.readers.size ?? 0} people can read it`}; ${await host.wisdomId(r.name) ? 'in Wisdom team mode' : 'no wisdom-team.yaml'}`);
    if (!await host.seesMembers()) console.log('Members: the App may not see the organization\'s members, so people who read a repository through the organization (its owners, for one) are shut out. Give it Organization permissions, Members: read-only, then accept that where it is installed (GITHUB.md)');
    if (repos.length) await host.pulls(repos[0].name, { state: 'open', page: 1, per: 10 }).then(() => console.log('It may read pull requests.'), error => console.log(`Pull requests: ${error.message}`));
    if (repos.length) await host.checks(repos[0].name, ['0'.repeat(40)]).then(() => console.log('It may read checks.'), error => console.log(`Checks: ${error.message}`));
    console.log(host.calls ? `GitHub should call: ${process.env.WISDOM_PUBLIC_URL!.replace(/\/+$/, '')}/v1/host/events` : 'No webhook secret: this server asks GitHub about changes every 10 seconds while a project is open.');
    console.log(`Its callback address must be exactly: ${process.env.WISDOM_PUBLIC_URL!.replace(/\/+$/, '')}/v1/sign-in/host/back`);
  } else if (command === 'add' && name && values.github) {
    const host = githubFromEnv(process.env, fs.readFileSync);
    if (!host) throw new Error(NOT_SET_UP);
    const github = await host.account(values.github);
    if (!github) throw new Error(`GitHub has no account called ${values.github}`);
    server.people.addFromHost(name, { admin: !!values.admin, github }, 'admin-command');
    console.log(`${name}${values.admin ? ' (Admin)' : ''} signs in at ${process.env.WISDOM_PUBLIC_URL} as ${github.login} on GitHub.`);
  } else if (command === 'add' && name) {
    const repos = (values.repos ?? '').split(',').map(s => s.trim()).filter(Boolean);
    const { token } = server.people.add(name, { admin: !!values.admin, repos }, 'admin-command');
    console.log(`${name}${values.admin ? ' (Admin)' : ''} can read: ${repos.join(', ') || 'no repository yet'}`);
    console.log(`Token, shown once: ${token}`);
    console.log(`On their laptop: wisdom server login <server-url> --with-token`);
  } else if (command === 'remove' && name) {
    const out = server.departure.remove(name, { to: (values.to ?? '').split(','), by: 'admin-command' });
    console.log(out.removed ? `Removed ${name}.` : `Nobody called ${name}.`);
    for (const [owner, n] of Object.entries(out.owners)) console.log(`${owner} now owns ${n.sessions} of their sessions (${n.unshared} not shared with anyone before).`);
  } else if (command === 'list') {
    for (const p of server.people.list()) console.log(`${p.name}${p.admin ? ' (Admin)' : ''}  ${p.repos.join(', ') || '-'}`);
  } else if (command === 'backup') {
    const made = await kept().make(server.shelf, { days: Number(process.env.WISDOM_BACKUP_DAYS || 14) });
    console.log(`Backup ${made.name}: ${made.keys} files, ${(made.size / 1e6).toFixed(1)} MB.${made.expired ? ` ${made.expired} old ones dropped.` : ''}`);
  } else if (command === 'backups') {
    console.log(kept().names().join('\n') || 'No backups yet.');
  } else if (command === 'restore' && name && values.into) {
    const into = path.resolve(values.into), { at, keys } = kept().restore(name, into);
    console.log(`Restored the backup of ${at} into ${into}: ${keys} files.`);
    report(into);
    wisdomServer({ shelf: folderShelf(into) }).people.endSignIns('admin-command');
    console.log(`Everyone signs in again. What happened after ${at} is not in it. Before the server starts: remove again whoever was removed since (remove <name> --to <name>). After: see "Restoring" in SETUP.md.`);
  } else if (command === 'check') {
    report(dataDir);
  } else {
    console.log('Use: github · add <name> [--admin] (--github <username> | --repos <id,id|*>) · remove <name> [--to <name>[,<repo id>:<name>]] · list · backup · backups · restore <backup|latest> --into <empty folder> · check');
    process.exitCode = 1;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
