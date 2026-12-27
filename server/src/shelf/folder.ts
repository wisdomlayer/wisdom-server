// The shelf on a folder: sealed objects created only if new, and small documents
// replaced whole, only if unchanged since they were read (compare and swap by stamp).
// Azure Blob is the next adapter with the same calls: create-only is If-None-Match: *, and the
// stamp is the blob's ETag.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const SAFE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

export type Shelf = ReturnType<typeof folderShelf>;

export class StampMoved extends Error {
  constructor(key: string) { super(`${key} changed since it was read`); this.name = 'StampMoved'; }
}

export function folderShelf(root: string) {
  fs.mkdirSync(root, { recursive: true });
  const file = (key: string) => {
    if (!SAFE.test(key) || key.split('/').some(part => part === '.' || part === '..')) throw new Error(`not a shelf key: ${key}`);
    return path.join(root, ...key.split('/'));
  };
  const stampOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const writeWhole = (target: string, bytes: Uint8Array) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = `${target}.${randomUUID()}.tmp`;
    fs.writeFileSync(temp, bytes);
    fs.renameSync(temp, target);
  };

  return {
    root,

    /** Keep these bytes under this key, unless the key is already there (sealed). */
    put(key: string, bytes: Uint8Array): boolean {
      const target = file(key);
      if (fs.existsSync(target)) return false;
      writeWhole(target, bytes);
      return true;
    },

    get(key: string): Buffer | undefined {
      try { return fs.readFileSync(file(key)); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
    },

    has(key: string): boolean { return fs.existsSync(file(key)); },

    /** A document and its stamp; a missing document reads as undefined with stamp ''. */
    read(key: string): { bytes: Buffer | undefined; stamp: string } {
      const bytes = this.get(key);
      return { bytes, stamp: bytes ? stampOf(bytes) : '' };
    },

    /** Replace a document whole, only if its stamp is still `stamp` ('' : only if absent). */
    write(key: string, bytes: Uint8Array, stamp: string): string {
      if (this.read(key).stamp !== stamp) throw new StampMoved(key);
      writeWhole(file(key), bytes);
      return stampOf(bytes);
    },

    /** Add a line to the end of a log (never rewritten). */
    append(key: string, line: string): void {
      const target = file(key);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.appendFileSync(target, line.endsWith('\n') ? line : line + '\n');
    },

    delete(key: string): boolean {
      try { fs.unlinkSync(file(key)); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    },

    /** The names directly under a prefix ('' for the top), files and folders alike. */
    children(prefix: string): string[] {
      try { return fs.readdirSync(prefix ? file(prefix) : root).filter(name => !name.endsWith('.tmp')).sort(); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    },

    /** Every key under a prefix, sorted, without looking at the files: some may go meanwhile. */
    keys(prefix: string): string[] {
      const out: string[] = [];
      const visit = (dir: string, at: string) => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
        for (const entry of entries) {
          if (entry.isDirectory()) visit(path.join(dir, entry.name), `${at}${entry.name}/`);
          else if (!entry.name.endsWith('.tmp')) out.push(at + entry.name);
        }
      };
      visit(prefix ? file(prefix) : root, prefix ? `${prefix}/` : '');
      return out.sort();
    },

    /** Every key under a prefix, with when it was written. */
    list(prefix: string): { key: string; at: number }[] {
      const base = prefix ? file(prefix) : root;
      const out: { key: string; at: number }[] = [];
      const visit = (dir: string) => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) visit(full);
          else if (!entry.name.endsWith('.tmp')) out.push({ key: path.relative(root, full).split(path.sep).join('/'), at: fs.statSync(full).mtimeMs });
        }
      };
      visit(base);
      return out;
    },
  };
}
