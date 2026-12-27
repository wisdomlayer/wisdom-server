// Sharing and unsharing several sessions at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { wisdomServer } from '../src/app.ts';
import { folderShelf } from '../src/shelf/folder.ts';
import { shareFile, tempDir } from '../../test/helpers/git.ts';

const A = 'repo-aaaa-1111', B = 'repo-bbbb-2222', asha = { name: 'asha' };
function start() {
  const app = wisdomServer({ shelf: folderShelf(tempDir('we-many-')) });
  app.people.add('asha', { repos: ['*'] }); app.people.add('ravi', { repos: [A] }); app.people.add('meera', { repos: ['*'] });
  for (const [id, repo] of [['sess-0001', A], ['sess-0002', B], ['sess-0003', A]]) app.sessions.push('asha', id, shareFile(id, [id]), { repo });
  app.sessions.push('meera', 'sess-0009', shareFile('sess-0009'), { repo: A });
  return { app, has: (name: string) => app.sessions.list({ name }, 'shared').map(s => s.id) };
}

test('each goes to whoever may read its repository; who may not is named, and the rest still go', () => {
  const { app, has } = start(), heard: unknown[] = [];
  app.sessions.share(asha, 'sess-0003', ['ravi']);
  app.events.on(e => { heard.push([e.what, e.session, e.with]); });
  assert.deepEqual(app.sessions.shareAll(asha, ['sess-0001', 'sess-0002', 'sess-0003', 'sess-0001'], ['ravi', 'meera']), [
    { id: 'sess-0001', name: 'sess-0001', with: ['ravi', 'meera'], cannot: [] },
    { id: 'sess-0002', name: 'sess-0002', with: ['meera'], cannot: ['ravi'] },
    { id: 'sess-0003', name: 'sess-0003', with: ['meera'], cannot: [] }]);
  assert.deepEqual([has('ravi'), has('meera')], [['sess-0001', 'sess-0003'], ['sess-0001', 'sess-0002', 'sess-0003']]);
  assert.deepEqual(heard, [['session-share', 'asha/sess-0001', ['ravi', 'meera']], ['session-share', 'asha/sess-0002', ['meera']], ['session-share', 'asha/sess-0003', ['meera']]], 'each is in the record');
  assert.deepEqual(app.sessions.unshareAll(asha, ['sess-0001', 'sess-0002'], ['ravi']).map(s => s.without), [['ravi'], []]);
  assert.deepEqual([has('ravi'), has('meera').length], [['sess-0003'], 3]);
});

test('one that is not theirs, or a name nobody has, stops all of it before anything changes', () => {
  const { app, has } = start();
  assert.throws(() => app.sessions.shareAll(asha, ['sess-0001', 'sess-0009'], ['ravi']), /no such session/);
  assert.throws(() => app.sessions.shareAll(asha, ['sess-0001'], ['ravi', 'nobody']), /nobody called nobody/);
  assert.throws(() => app.sessions.shareAll(asha, ['sess-0001'], ['asha']), /yours already/);
  for (const [ids, names] of [[[], ['ravi']], ['sess-0001', ['ravi']], [['sess-0001'], []], [[1], ['ravi']], [Array(501).fill('sess-0001'), ['ravi']]]) assert.throws(() => app.sessions.shareAll(asha, ids, names));
  assert.throws(() => app.sessions.unshareAll(asha, ['sess-0009'], ['ravi']), /no such session/);
  assert.deepEqual(has('ravi'), []);
});
