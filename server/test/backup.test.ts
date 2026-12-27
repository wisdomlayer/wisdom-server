import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.ts';
import { backups, checkShelf, dailyBackups } from '../src/backup.ts';
import { folderShelf } from '../src/shelf/folder.ts';
import { commitFiles, newRepo, objectsOf, shareFile, tempDir } from '../../test/helpers/git.ts';

const REPO = 'repo-aaaa-1111', DAY = 24 * 60 * 60 * 1000;
const quiet = { log() {}, error() {} };

/** A server with a bit of everything on it. */
async function filled() {
  const data = tempDir('we-data-'), folder = path.join(tempDir('we-backup-'), 'kept'), app = createApp(data), repo = newRepo();
  const tokens = Object.fromEntries(['asha', 'ravi'].map(name => [name, app.people.add(name, { admin: name === 'asha', repos: [REPO] }).token]));
  for (const id of ['s-one', 's-two']) app.sessions.push('asha', id, shareFile(id), { repo: REPO });
  app.sessions.share(app.people.get('asha')!, 's-one', ['ravi']);
  const version = commitFiles(repo, { 'record.json': '{"commit":"abc"}' });
  app.team.receive(REPO, objectsOf(repo, [version]), 'asha');
  await app.team.send(REPO, [{ kind: 'record', id: 'abc', version }], [], 'asha');
  return { data, folder, app, repo, tokens, version, kept: backups(folder) };
}
const bytesIn = (folder: string) => fs.readdirSync(path.join(folder, 'bytes'), { recursive: true, encoding: 'utf8' }).filter(f => /[0-9a-f]{64}$/.test(f)).length;

test('a backup, restored into an empty folder, is the same server: people, sessions, shares, team data', async () => {
  const { folder, app, tokens, version, kept, data } = await filled();
  const made = await kept.make(app.shelf);
  assert.equal(made.keys, app.shelf.keys('').length);

  const into = tempDir('we-back-');
  assert.equal(kept.restore('latest', into).keys, made.keys);
  for (const key of app.shelf.keys('')) assert.ok(folderShelf(into).get(key)!.equals(folderShelf(data).get(key)!), key);
  assert.deepEqual(checkShelf(folderShelf(into)), { people: 2, sessions: 2, repositories: 1, items: 1, wrong: [] });

  const again = createApp(into), ravi = again.people.who(tokens.ravi);
  assert.deepEqual(again.sessions.list(ravi!, 'shared').map(s => s.id), ['s-one']);
  assert.ok(again.sessions.version(ravi!, 'asha', 's-one').bytes.equals(shareFile('s-one')));
  assert.deepEqual(again.team.index(REPO), { 'record:abc': version });
  assert.throws(() => kept.restore('latest', into), /not empty/);
});

test('the next backup costs only what is new; what was deleted goes when the last backup with it expires', async () => {
  let clock = Date.parse('2026-12-01T03:00:00Z');
  const { folder, app } = await filled(), kept = backups(folder, { now: () => clock });
  await kept.make(app.shelf, { days: 3 });
  const before = bytesIn(folder);
  clock += DAY;
  await kept.make(app.shelf, { days: 3 });
  assert.equal(bytesIn(folder), before, 'nothing new, nothing more');

  const gone = shareFile('s-two');
  app.sessions.delete(app.people.get('asha')!, 's-two');
  const holds = () => fs.readdirSync(path.join(folder, 'bytes'), { recursive: true }).some(f => { const at = path.join(folder, 'bytes', f); return fs.statSync(at).isFile() && fs.readFileSync(at).equals(gone); });
  for (let day = 2; day <= 4; day++) { clock += DAY; await kept.make(app.shelf, { days: 3 }); assert.ok(holds(), `day ${day}`); }
  clock += DAY;
  await kept.make(app.shelf, { days: 3 });
  assert.equal(holds(), false);
  assert.equal(kept.names().length, 4);

  clock += 100 * DAY;  // the server was off: the old ones go only once there is a new one
  assert.equal((await kept.make(app.shelf, { days: 3 })).expired, 4);
  assert.equal(kept.names().length, 1);
});

test('backups made while people work are each whole', async t => {
  const { app, folder, kept, repo } = await filled();
  let busy = true, n = 0, parent;
  const work = (async () => {
    while (busy) {
      n++;
      app.sessions.push('asha', `s-${n}-live`, shareFile(`s-${n}-live`), { repo: REPO });
      if (n % 3 === 0 && (n - 1) % 4) app.sessions.delete(app.people.get('asha')!, `s-${n - 1}-live`);
      if (n % 4 === 0) app.sessions.transfer('asha', `s-${n}-live`, 'ravi', 'asha');
      if (n % 10 === 0) {
        parent = commitFiles(repo, { 'r.json': String(n) }, parent);
        app.team.receive(REPO, objectsOf(repo, [parent]), 'asha');
        await app.team.send(REPO, [{ kind: 'record', id: 'live', version: parent }], [], 'asha');
        await app.team.sweep(REPO);
      }
      await new Promise(resolve => setTimeout(resolve, 2));
    }
  })();
  try {
    for (let i = 0; i < 5 || (n <= 20 && i < 200); i++) {  // a fast disk makes five before much has changed
      const { name } = await kept.make(app.shelf), into = tempDir('we-live-');
      kept.restore(name, into);
      assert.deepEqual(checkShelf(folderShelf(into)).wrong, []);
    }
  } finally { busy = false; await work; }
  assert.ok(n > 20, `${n} changes while backing up`);
  assert.equal(bytesIn(folder) > 0, true);
});

test('something changing between the two readings: read again, and never half of it', async () => {
  const { app, kept } = await filled();
  let readings = 0;
  const shelf = { ...app.shelf, keys(prefix) {
    const keys = app.shelf.keys(prefix);
    // As from another program: after the second reading began, a session changes hands.
    if (++readings === 2) app.sessions.transfer('asha', 's-two', 'ravi', 'asha');
    return keys;
  } };
  await kept.make(shelf);
  const into = tempDir('we-half-');
  kept.restore('latest', into);
  const back = createApp(into);
  assert.deepEqual(checkShelf(back.shelf).wrong, []);
  assert.deepEqual(back.sessions.ownedBy('ravi').map(s => s.id), ['s-two']);
  assert.deepEqual(back.sessions.ownedBy('asha').map(s => s.id), ['s-one']);
});

test('a damaged backup is refused, a half-written one is not a backup, and an empty file is written again', async () => {
  const { app, folder, kept } = await filled();
  await kept.make(app.shelf);
  const files = fs.readdirSync(path.join(folder, 'bytes'), { recursive: true }).map(f => path.join(folder, 'bytes', f)).filter(f => fs.statSync(f).isFile());
  const was = fs.readFileSync(files[0]);
  fs.writeFileSync(files[0], Buffer.alloc(was.length, 1));
  assert.throws(() => kept.restore('latest', tempDir('we-bad-')), /damaged/);
  for (const f of files) fs.writeFileSync(f, '');  // as a power cut can leave them
  await new Promise(resolve => setTimeout(resolve, 5));
  await kept.make(app.shelf);
  kept.restore('latest', tempDir('we-good-'));

  fs.writeFileSync(path.join(folder, 'list', '2030-01-01T00-00-00-000Z.json.gz.x.tmp'), 'half');
  assert.equal(kept.names().length, 2);
  fs.writeFileSync(path.join(folder, 'busy'), '');
  await assert.rejects(kept.make(app.shelf), /another backup is running/);
  fs.utimesSync(path.join(folder, 'busy'), new Date(0), new Date(0));  // left by a server that was killed
  await kept.make(app.shelf);
});

test('checking finds what is missing or changed', async () => {
  const { app, data } = await filled();
  const object = app.shelf.keys(`repo-${REPO}/objects`)[0], session = app.shelf.keys('sessions').find(k => k.endsWith('.wisdom-share'));
  fs.writeFileSync(path.join(data, session!), 'other');
  app.shelf.delete(object);
  const { wrong } = checkShelf(app.shelf);
  assert.equal(wrong.length, 2);
  assert.match(wrong.join('\n'), /version 1 is changed/);
  assert.match(wrong.join('\n'), /missing/);
});

test('the server backs up once a day, catches up, and says when it fails', async () => {
  let clock = Date.parse('2026-12-01T03:00:00Z');
  const { app, folder } = await filled(), now = () => clock;
  const daily = dailyBackups(app.shelf, folder, { now, log: quiet });
  assert.deepEqual(daily.state(), { on: true, days: 14, last: null, failed: null });
  await daily.look();
  await daily.look();
  assert.equal(backups(folder).names().length, 1);
  assert.equal(daily.state().last, '2026-12-01T03:00:00.000Z');
  clock += DAY;
  fs.writeFileSync(path.join(folder, 'busy'), '');
  await daily.look();
  assert.match(daily.state().failed!.why, /another backup/);
  fs.rmSync(path.join(folder, 'busy'));
  await daily.look();
  assert.equal(daily.state().failed, null);
  assert.equal(backups(folder).names().length, 2);
});

test('the admin command: backup, list, restore with its check, and everyone signs in again', async () => {
  const { app, data, folder, tokens } = await filled();
  const laptop = app.people.addLaptop('ravi', 'ravi-laptop').token;
  const admin = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../src/admin.ts', import.meta.url)), ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, WISDOM_SERVER_DATA: data, WISDOM_BACKUP_DIR: folder } });
  assert.match(admin('backup').stdout, /^Backup 20\S+: \d+ files/);
  assert.equal(admin('backups').stdout.trim().split('\n').length, 1);
  const into = path.join(tempDir('we-into-'), 'data'), out = admin('restore', 'latest', '--into', into);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /2 people, 2 sessions of their own, 1 repositories with 1 records/);
  assert.match(out.stdout, /Everything is there/);
  const back = createApp(into);
  assert.equal(back.people.who(laptop), undefined, 'a sign-in from before does not come back');
  assert.equal(back.people.who(tokens.ravi)!.name, 'ravi');
  assert.equal(admin('restore', 'latest', '--into', into).status, 1);
  assert.equal(admin('check').status, 0);
});
