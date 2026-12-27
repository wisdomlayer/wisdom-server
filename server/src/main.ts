#!/usr/bin/env node
// Starts the Wisdom server. WISDOM_SERVER_DATA: the shelf's folder (default ./data);
// PORT (default 8787); HOST (default 127.0.0.1; 0.0.0.0 in the container). Signing in with GitHub:
// WISDOM_PUBLIC_URL and WISDOM_GITHUB_OWNER, _CLIENT_ID, _CLIENT_SECRET, _PRIVATE_KEY, and for
// GitHub's calls _WEBHOOK_SECRET (hosts/github.ts). WISDOM_BACKUP_DIR: a folder for daily backups,
// on another disk; WISDOM_BACKUP_DAYS: how long each is kept (default 14).
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.ts';
import { dailyBackups } from './backup.ts';
import { githubFromEnv } from './hosts/github.ts';
import { folderShelf } from './shelf/folder.ts';

const dataDir = path.resolve(process.env.WISDOM_SERVER_DATA ?? 'data');
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';
const SWEEP_EVERY = 60 * 60 * 1000;
/** What the admin command is called: here, and in the image (Dockerfile). */
const ADMIN = import.meta.url.endsWith('.ts') ? 'node server/src/admin.ts' : 'wisdom-admin';

let github;
try { github = githubFromEnv(process.env, fs.readFileSync); } catch (error) { console.error((error as Error).message); process.exit(1); }
let daily;
if (process.env.WISDOM_BACKUP_DIR) {
  const folder = path.resolve(process.env.WISDOM_BACKUP_DIR), days = Number(process.env.WISDOM_BACKUP_DAYS || 14);
  const inside = path.relative(dataDir, folder);
  if (!inside || !(inside.startsWith('..') || path.isAbsolute(inside))) { console.error('WISDOM_BACKUP_DIR is inside the server\'s data folder: choose one outside it, on another disk'); process.exit(1); }
  if (!(days >= 1)) { console.error('WISDOM_BACKUP_DAYS is a number of days, 1 or more'); process.exit(1); }
  daily = dailyBackups(folderShelf(dataDir), folder, { days });
}
const app = createApp(dataDir, { host: github, publicUrl: process.env.WISDOM_PUBLIC_URL, backupState: daily?.state });

async function sweepAll() {
  try { app.failures.expire(); } catch (error) { console.error('taking out old failed requests failed:', (error as Error).message); }
  for (const repo of app.team.repos()) {
    try { await app.team.sweep(repo); } catch (error) { console.error(`sweep of ${repo} failed:`, (error as Error).message); }
  }
}

app.httpServer.listen(port, host, () => {
  console.log(`Wisdom server on http://${host}:${port}, data in ${dataDir}. People sign in with ${github ? 'GitHub' : 'tokens'}.`);
  if (!app.people.list().length) console.log(`Nobody is set up yet. Add the first Admin: ${ADMIN} add <name> --admin ` + (github ? '--github <username>' : '--repos "*"'));
});
app.access.fresh().then(() => app.search.warm()).catch(error => console.error('reading sessions for search failed:', (error as Error).message));
const timer = setInterval(sweepAll, SWEEP_EVERY);
timer.unref();
if (daily) {
  daily.look();
  setInterval(daily.look, 10 * 60 * 1000).unref();
} else console.log('No backups: set WISDOM_BACKUP_DIR to a folder on another disk.');

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { app.httpServer.close(() => process.exit(0)); });
