// Backups of the shelf, which is everything the server knows, but for the requests that failed (failures.ts). A backup is a list of every
// key and the hash of its bytes; the bytes are kept once, by hash, for all backups together, so a
// day's backup costs only what is new. They expire: what was deleted on the server is gone
// from the backups too once the last one that holds it is.
//   <folder>/list/<time>.json.gz    one backup, written last: without it there is no backup
//   <folder>/bytes/<aa>/<hash>      the bytes
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { isFailureLog } from './failures.ts';
import { folderShelf, type Shelf } from './shelf/folder.ts';
import { teamData } from './team-data.ts';

const DAY = 24 * 60 * 60 * 1000;
const LOCK_IS_OLD = 10 * 60_000;
const STEADY_TRIES = 20, FEW = 25, ROUNDS = 5;
const NAME = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/;
const HASH = /^[0-9a-f]{64}$/;
/** What a backup holds of one key: the hash of its bytes, and how many there are. */
type Held = [hash: string, size: number];
interface Backup { format: number; at: string; keys: Record<string, Held> }
export interface BackupState { on: boolean; days: number; last: string | null; failed: { at: string; why: string } | null }

const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
/** Keys whose bytes never change once written: copied once, never read again. */
const sealed = (key: string) => /^repo-[^/]+\/objects\//.test(key) || key.endsWith('.wisdom-share');
const breathe = () => new Promise<void>(resolve => setImmediate(resolve));
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class NoBackup extends Error {}

function writeWhole(file: string, bytes: Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`, out = fs.openSync(temp, 'w');
  try { fs.writeFileSync(out, bytes); fs.fsyncSync(out); } finally { fs.closeSync(out); }
  fs.renameSync(temp, file);
}
const namesIn = (dir: string): string[] => { try { return fs.readdirSync(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; } };

export function backups(folder: string, { now = () => Date.now() }: { now?: () => number } = {}) {
  const bytesFile = (hash: string) => path.join(folder, 'bytes', hash.slice(0, 2), hash);
  const listFile = (name: string) => path.join(folder, 'list', `${name}.json.gz`);
  const names = () => namesIn(path.join(folder, 'list')).map(f => f.replace(/\.json\.gz$/, '')).filter(n => NAME.test(n)).sort();
  const open = (name: string): Backup => {
    if (!NAME.test(name) || !names().includes(name)) throw new NoBackup(`no backup called ${name} in ${folder}`);
    const doc = JSON.parse(zlib.gunzipSync(fs.readFileSync(listFile(name))).toString('utf8'));
    if (doc.format !== 1) throw new NoBackup(`${name} was made by a newer server (format ${doc.format})`);
    return doc;
  };
  const timeOf = (name: string) => Date.parse(name.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, 'T$1:$2:$3.$4Z'));
  /** Is it there, whole? By size: a power cut can leave a file that is named but empty. */
  const held = ([hash, size]: Held) => { try { return fs.statSync(bytesFile(hash)).size === size; } catch { return false; } };
  const keep = (bytes: Uint8Array): Held => {
    const at: Held = [hashOf(bytes), bytes.length];
    if (!held(at)) writeWhole(bytesFile(at[0]), bytes);
    return at;
  };

  /** One backup at a time in this folder, from whichever program. */
  const alone = async <T>(work: () => Promise<T>): Promise<T> => {
    const lock = path.join(folder, 'busy');
    fs.mkdirSync(folder, { recursive: true });
    try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_IS_OLD) fs.rmSync(lock, { force: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    try { fs.writeFileSync(lock, '', { flag: 'wx' }); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('another backup is running in this folder'); throw error; }
    const beat = setInterval(() => { try { fs.utimesSync(lock, new Date(), new Date()); } catch {} }, 30_000);
    beat.unref();
    try { return await work(); } finally { clearInterval(beat); fs.rmSync(lock, { force: true }); }
  };

  /** Drops backups older than `days`, never the newest, and bytes no backup holds any more. */
  const expire = async (days: number) => {
    const all = names(), old = all.slice(0, -1).filter(name => now() - timeOf(name) > days * DAY);
    const left = new Set<string>();
    // Reads every list before dropping one: a list that cannot be read stops this, and nothing goes.
    for (const name of all) if (!old.includes(name)) { for (const [hash] of Object.values(open(name).keys)) left.add(hash); await breathe(); }
    for (const name of old) fs.rmSync(listFile(name), { force: true });
    for (const part of namesIn(path.join(folder, 'bytes'))) {
      for (const hash of namesIn(path.join(folder, 'bytes', part))) if (!left.has(hash)) fs.rmSync(path.join(folder, 'bytes', part, hash), { force: true });
      await breathe();
    }
    return old.length;
  };

  return {
    names, timeOf,

    /**
     * Backs the shelf up while the server works. What never changes is copied first, a file at a
     * time. Then the rest is read in one go, with whatever arrived meanwhile, and read again: only
     * when both readings agree did nothing move in between, and the backup is one moment.
     */
    make: (shelf: Shelf, { days = 14 }: { days?: number } = {}): Promise<{ name: string; keys: number; size: number; expired: number }> => alone(async () => {
      const last = names().at(-1), known: Backup['keys'] = last ? open(last).keys : {}, have = new Map<string, Held>();
      const copy = (key: string) => {
        if (have.has(key)) return true;
        if (Object.hasOwn(known, key) && held(known[key])) { have.set(key, known[key]); return true; }
        const bytes = shelf.get(key);
        if (!bytes) return false;  // deleted since it was listed
        have.set(key, keep(bytes));
        return true;
      };
      for (let round = 0; round < ROUNDS; round++) {
        const fresh = shelf.keys('').filter(key => sealed(key) && !have.has(key));
        for (const [i, key] of fresh.entries()) { copy(key); if (i % 10 === 9) await breathe(); }
        if (fresh.length <= FEW) break;
      }
      const moment = () => {
        const docs = new Map<string, Buffer>(), files: string[] = [];
        for (const key of shelf.keys('')) {
          if (isFailureLog(key)) continue;  // they go after 30 days, and would stay longer in here
          if (sealed(key)) { files.push(key); continue; }
          const bytes = shelf.get(key);
          if (bytes) docs.set(key, bytes);
        }
        return { docs, files };
      };
      const same = (a: ReturnType<typeof moment>, b: ReturnType<typeof moment>) => a.files.join('\n') === b.files.join('\n') && a.docs.size === b.docs.size && [...a.docs].every(([key, bytes]) => b.docs.get(key)?.equals(bytes));
      for (let tries = 1; ; tries++) {
        const first = moment(), whole = first.files.every(copy);
        if (whole && same(first, moment())) {
          const keys: Backup['keys'] = {};
          for (const key of first.files) keys[key] = have.get(key)!;
          let written = 0;
          for (const [key, bytes] of first.docs) { keys[key] = keep(bytes); if (++written % 10 === 0) await breathe(); }  // held in memory: the server may go on
          const name = new Date(now()).toISOString().replace(/[:.]/g, '-');
          writeWhole(listFile(name), zlib.gzipSync(JSON.stringify({ format: 1, at: new Date(now()).toISOString(), keys })));
          const expired = await expire(days);
          return { name, keys: Object.keys(keys).length, size: Object.values(keys).reduce((sum, [, size]) => sum + size, 0), expired };
        }
        if (tries === STEADY_TRIES) throw new Error('the server was too busy to back up: nothing was saved; try again');
        await pause(50 * tries);
      }
    }),

    /** Puts a backup into an empty folder, every file checked against its hash. */
    restore(name: string, into: string): { at: string; keys: number } {
      const { at, keys } = open(name === 'latest' ? names().at(-1) ?? 'latest' : name);
      if (namesIn(into).length) throw new Error(`${into} is not empty: a backup is restored only into an empty folder`);
      const shelf = folderShelf(into);
      for (const [key, [hash, size]] of Object.entries(keys)) {
        let bytes: Buffer | undefined;
        try { if (HASH.test(hash)) bytes = fs.readFileSync(bytesFile(hash)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        if (!bytes || bytes.length !== size || hashOf(bytes) !== hash) throw new Error(`the backup is damaged: ${key} is ${bytes ? 'changed' : 'missing'}. Try another backup`);
        shelf.put(key, bytes);
      }
      return { at, keys: Object.keys(keys).length };
    },
  };
}

/** What is wrong with a shelf: every document readable, every version and every object it names there. */
export function checkShelf(shelf: Shelf): { people: number; sessions: number; repositories: number; items: number; wrong: string[] } {
  const wrong: string[] = [], found = { people: 0, sessions: 0, repositories: 0, items: 0 };
  const doc = (key: string) => {
    const bytes = shelf.get(key);
    try { return bytes && JSON.parse(bytes.toString('utf8')); } catch { wrong.push(`${key} cannot be read`); return undefined; }
  };
  for (const key of shelf.keys('').filter(k => k.endsWith('.json') && !sealed(k))) {
    const read = doc(key);
    if (!read) continue;
    if (key === 'people.json') found.people = Object.keys(read.people).length;
    if (!/^sessions\/[^/]+\/[^/]+\/meta\.json$/.test(key)) continue;
    found.sessions++;
    for (const { n, sha256 } of read.versions) {
      const bytes = shelf.get(key.replace(/meta\.json$/, `${sha256}.wisdom-share`));
      if (!bytes || hashOf(bytes) !== sha256) wrong.push(`${key.slice(9, -10)}: version ${n} is ${bytes ? 'changed' : 'missing'}`);
    }
  }
  const team = teamData(shelf);
  for (const repo of team.repos()) {
    found.repositories++;
    try { found.items += team.check(repo, wrong); } catch (error) { wrong.push(`repository ${repo}: ${(error as Error).message}`); }
  }
  return { ...found, wrong };
}

/**
 * Makes a backup whenever the last one is a day old, and says how that goes. Asked often, not timed
 * for a day ahead: a server that was off at the hour catches up.
 */
export function dailyBackups(shelf: Shelf, folder: string, { days = 14, now = () => Date.now(), log = console }: { days?: number; now?: () => number; log?: Pick<Console, 'log' | 'error'> } = {}) {
  const kept = backups(folder, { now });
  let failed: { at: string; why: string } | undefined, running: Promise<void> | undefined;
  const due = () => { const last = kept.names().at(-1); return !last || now() - kept.timeOf(last) >= DAY; };
  return {
    look(): Promise<void> {
      return running ??= (async () => {
        await null;  // so `running` is set before `finally` clears it
        try {
          if (!due() || !shelf.keys('').length) return;  // a server nobody is on yet has nothing to keep
          const made = await kept.make(shelf, { days });
          failed = undefined;
          log.log(`backup ${made.name}: ${made.keys} files`);
        } catch (error) {
          failed = { at: new Date(now()).toISOString(), why: (error as Error).message };
          log.error(`BACKUP FAILED: ${(error as Error).message}`);
        } finally { running = undefined; }
      })();
    },
    state(): BackupState {
      let last: string | undefined;
      try { last = kept.names().at(-1); } catch {}
      return { on: true, days, last: last ? new Date(kept.timeOf(last)).toISOString() : null, failed: failed ?? null };
    },
  };
}
