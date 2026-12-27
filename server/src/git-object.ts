// Git objects as the server keeps them: the team's data arrives as git objects
// (commit, tree, blob), and each object's name is git's hash of "<type> <size>\0<bytes>".
// Written from git's documented object format; nothing here comes from the open core.
import { createHash } from 'node:crypto';

export interface GitObject { name: string; type: string; bytes: Buffer }
/** An object by its name, or undefined when it is not here. */
export type ReadObject = (name: string) => { type: string; bytes: Buffer } | undefined;

export const TYPES = new Set(['commit', 'tree', 'blob', 'tag']);

/** The name git gives these bytes: sha1, or sha256 when the name it is checked against is 64 long. */
export function objectName(type: string, bytes: Uint8Array, algorithm = 'sha1'): string {
  const hash = createHash(algorithm);
  hash.update(`${type} ${bytes.length}\0`);
  hash.update(bytes);
  return hash.digest('hex');
}

const NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const isName = (name: unknown): name is string => typeof name === 'string' && NAME.test(name);

/** Refuses an object whose bytes are not what its name says. */
export function checkObject({ name, type, bytes }: GitObject): void {
  if (!isName(name)) throw new BadObject(`${String(name).slice(0, 80)} is not an object name`);
  if (!TYPES.has(type)) throw new BadObject(`${name}: unknown type ${String(type).slice(0, 20)}`);
  const actual = objectName(type, bytes, name.length === 64 ? 'sha256' : 'sha1');
  if (actual !== name) throw new BadObject(`${name}: its bytes hash to ${actual}`);
}

export class BadObject extends Error {
  constructor(message: string) { super(message); this.name = 'BadObject'; }
}

/** The tree and parents a commit names. */
export function commitLinks(bytes: Buffer): { tree: string | undefined; parents: string[] } {
  const head = bytes.toString('utf8').split('\n\n')[0];
  const tree = /^tree ([0-9a-f]+)$/m.exec(head)?.[1];
  const parents = [...head.matchAll(/^parent ([0-9a-f]+)$/gm)].map(m => m[1]);
  return { tree, parents };
}

/** The objects a tree names: "<mode> <name>\0<raw hash>" per entry. Submodule entries (160000)
 * name a commit of another repository, which is not kept here, so they are left out. */
export const treeEntries = (bytes: Buffer, hashLength = 20): string[] => treeFiles(bytes, hashLength).map(e => e.name);

/** The same, with each entry's file name: [{ file, name }]. */
export function treeFiles(bytes: Buffer, hashLength = 20): { file: string; name: string }[] {
  const out: { file: string; name: string }[] = [];
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(0x20, at);
    const zero = bytes.indexOf(0x00, space);
    if (space < 0 || zero < 0 || zero + 1 + hashLength > bytes.length) throw new BadObject('a tree that does not parse');
    const mode = bytes.subarray(at, space).toString('utf8');
    const name = bytes.subarray(zero + 1, zero + 1 + hashLength).toString('hex');
    if (mode !== '160000') out.push({ file: bytes.subarray(space + 1, zero).toString('utf8'), name });
    at = zero + 1 + hashLength;
  }
  return out;
}

/**
 * Every object reachable from `versions` (commits, their trees and blobs, their history), minus
 * what is reachable from `have`. `read(name)` gives `{ type, bytes }` or undefined. Returns the
 * names found, and the names that were needed but are not here.
 */
export function reachable(read: ReadObject, versions: string[], have: string[] = []): { found: string[]; missing: string[] } {
  const skip = new Set<string>();
  if (have.length) walk(read, have, skip, new Set(), true);
  const found = new Set<string>(), missing = new Set<string>();
  walk(read, versions, found, missing, false, skip);
  return { found: [...found], missing: [...missing] };
}

function walk(read: ReadObject, starts: string[], found: Set<string>, missing: Set<string>, lenient: boolean, skip = new Set<string>()): void {
  const todo = [...starts];
  while (todo.length) {
    const name = todo.pop()!;
    if (found.has(name) || skip.has(name) || missing.has(name)) continue;
    const object = read(name);
    if (!object) { if (!lenient) missing.add(name); continue; }
    found.add(name);
    const hashLength = name.length === 64 ? 32 : 20;
    if (object.type === 'commit') {
      const { tree, parents } = commitLinks(object.bytes);
      if (tree) todo.push(tree);
      todo.push(...parents);
    } else if (object.type === 'tree') {
      todo.push(...treeEntries(object.bytes, hashLength));
    }
  }
}

/** Is `newer` the same commit as `older`, or built on it? */
export function descends(read: ReadObject, older: string, newer: string): boolean {
  const todo = [newer], seen = new Set<string>();
  while (todo.length) {
    const at = todo.pop()!;
    if (at === older) return true;
    if (seen.has(at)) continue;
    seen.add(at);
    const object = read(at);
    if (object?.type === 'commit') todo.push(...commitLinks(object.bytes).parents);
  }
  return false;
}
