// Pushing a session again: what is new becomes a version, nothing new makes none, and newer work is never replaced unasked.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { wisdomServer } from '../src/app.ts';
import { folderShelf } from '../src/shelf/folder.ts';
import { tempDir } from '../../test/helpers/git.ts';

/** A share file whose records have these ids; `at`: when it was written; `text`: what the requests say. */
const file = (ids: string[], { at = '1', text = 'Do it' } = {}) => zlib.gzipSync([
  { kind: 'wisdom-share', format: 1, createdAt: at, sessions: [{ captureId: 'sess-0001', harness: 'codex' }] },
  ...ids.map((id, i) => ({ kind: 'record', captureId: 'sess-0001', record: { type: 'input', id, seq: i + 1, summary: text } })),
  { kind: 'end' }].map(l => JSON.stringify(l)).join('\n') + '\n');
function start() {
  const shelf = folderShelf(tempDir('we-in-step-')), app = wisdomServer({ shelf });
  app.people.add('asha', { repos: ['repo-aaaa-1111'] });
  const push = (bytes: Uint8Array, more = {}) => app.sessions.push('asha', 'sess-0001', bytes, more), asha = { name: 'asha' };
  const files = () => shelf.children('sessions/asha/sess-0001').filter(n => n.endsWith('.wisdom-share')).length;
  return { app, push, asha, files };
}

test('nothing new makes no version, keeps no bytes and tells nobody; a name given with it still counts', () => {
  const { app, push, files } = start(), heard: string[] = [];
  assert.equal(push(file(['a', 'b'])).unchanged, undefined);
  app.events.on(e => { heard.push(e.what); });
  const again = push(file(['a', 'b'], { at: '2' }));
  assert.deepEqual([again.versions, again.unchanged, files(), heard], [1, true, 1, []]);
  const named = push(file(['a', 'b'], { at: '3' }), { name: 'Refunds' });
  assert.deepEqual([named.versions, named.unchanged, named.name], [1, true, 'Refunds']);
  assert.equal(push(file(['a', 'b'], { text: '[redacted]' })).versions, 2, 'the same records, redacted since: a new version');
});

test('what is new is the next version of the same session, with its name, tags and readers', () => {
  const { app, push, asha } = start();
  app.people.add('ravi', { repos: ['*'] });
  push(file(['a']), { repo: 'repo-aaaa-1111' });
  app.sessions.setAttributes(asha, 'sess-0001', { name: 'Refunds', tags: ['wip'] });
  app.sessions.share(asha, 'sess-0001', ['ravi']);
  const s = push(file(['a', 'b']));
  assert.deepEqual([s.versions, s.name, s.tags, s.sharedWith, s.repo], [2, 'Refunds', ['wip'], ['ravi'], 'repo-aaaa-1111']);
});

test('an older copy, or one continued elsewhere, replaces nothing unless the owner says so', () => {
  const { app, push, asha, files } = start();
  push(file(['a', 'b', 'c']));
  assert.throws(() => push(file(['a', 'b'])), /the server has more of this session/);
  assert.throws(() => push(file(['a', 'b', 'x', 'y'])), /continued in two places/);
  assert.deepEqual([app.sessions.get(asha, 'asha', 'sess-0001').versions, files()], [1, 1], 'and nothing of them is kept');
  assert.equal(push(file(['a', 'b', 'x', 'y']), { replace: true }).versions, 2);
  assert.deepEqual(app.sessions.version(asha, 'asha', 'sess-0001', 1).bytes, file(['a', 'b', 'c']), 'the version before stays');
});

test('compare says how a laptop\'s copy stands, to its owner only', () => {
  const { app, push, asha } = start();
  push(file(['a', 'b']));
  const here = (...ids: string[]) => app.sessions.compare(asha, 'sess-0001', ids).here;
  assert.deepEqual([here('a', 'b'), here('a', 'b', 'c'), here('a'), here('a', 'x')], ['same', 'ahead', 'behind', 'apart']);
  assert.throws(() => app.sessions.compare({ name: 'ravi' }, 'sess-0001', ['a']), /no such session/);
  assert.throws(() => app.sessions.compare(asha, 'sess-0001', 'a'), /must be a list/);
});
