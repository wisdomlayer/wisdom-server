import test from 'node:test';
import assert from 'node:assert/strict';
import { folderShelf } from '../src/shelf/folder.ts';
import { teamData, BadRequest, Refused } from '../src/team-data.ts';
import { checkObject, descends, objectName, reachable } from '../src/git-object.ts';
import { commitFiles, newRepo, objectsOf, tempDir } from '../../test/helpers/git.ts';

const REPO = 'repo-test-1234';

function setup(now?: () => number) {
  const shelf = folderShelf(tempDir('we-shelf-'));
  return { shelf, team: teamData(shelf, { now }) };
}

test('object names are git\'s own hash, and a wrong one is refused', () => {
  const repo = newRepo();
  const v1 = commitFiles(repo, { 'a.json': '{}' });
  for (const o of objectsOf(repo, [v1])) {
    assert.equal(objectName(o.type, o.bytes), o.name);
    checkObject(o);
  }
  const [first] = objectsOf(repo, [v1]);
  assert.throws(() => checkObject({ ...first, bytes: Buffer.concat([first.bytes, Buffer.from('x')]) }), /hash to/);
  assert.throws(() => checkObject({ ...first, type: 'nonsense' }), /unknown type/);
});

test('reachable follows commits, nested trees and history; descends follows parents', () => {
  const repo = newRepo();
  const v1 = commitFiles(repo, { 'a.json': '1' });
  const v2 = commitFiles(repo, { 'a.json': '2' }, v1);
  const all = new Map(objectsOf(repo, [v2]).map(o => [o.name, o]));
  const read = name => all.get(name);
  const { found, missing } = reachable(read, [v2]);
  assert.deepEqual(new Set(found), new Set(all.keys()));
  assert.deepEqual(missing, []);
  const onlyNew = reachable(read, [v2], [v1]).found;
  assert.deepEqual(new Set(onlyNew), new Set(objectsOf(repo, [v2], [v1]).map(o => o.name)));
  assert.ok(descends(read, v1, v2));
  assert.ok(!descends(read, v2, v1));
});

test('send: new, forward, refused when not built on the team\'s version, all or none', async () => {
  const { team } = setup();
  const repo = newRepo();
  const v1 = commitFiles(repo, { 'r.json': '1' });
  const v2 = commitFiles(repo, { 'r.json': '2' }, v1);
  const other = commitFiles(repo, { 'r.json': 'other' });
  team.receive(REPO, objectsOf(repo, [v2, other]), 'alice');

  await team.send(REPO, [{ kind: 'record', id: 'c1', version: v1 }], [], 'alice');
  await team.send(REPO, [{ kind: 'record', id: 'c1', version: v2 }], [], 'alice');
  assert.equal(team.index(REPO)['record:c1'], v2);

  await assert.rejects(team.send(REPO, [{ kind: 'record', id: 'c1', version: other }]), Refused);
  // All or none: the good item in a refused send does not move either.
  await assert.rejects(team.send(REPO, [{ kind: 'link', id: 'c2', version: v1 }, { kind: 'record', id: 'c1', version: other }]), Refused);
  assert.deepEqual(team.index(REPO), { 'record:c1': v2 });

  await team.send(REPO, [], [{ kind: 'record', id: 'c1' }]);
  assert.deepEqual(team.index(REPO), {});
});

test('send refuses a version whose objects are not all on the server', async () => {
  const { team } = setup();
  const repo = newRepo();
  const v1 = commitFiles(repo, { 'r.json': '1' });
  const objects = objectsOf(repo, [v1]);
  team.receive(REPO, objects.filter(o => o.type !== 'blob'));
  await assert.rejects(team.send(REPO, [{ kind: 'session', id: 'alice/s1', version: v1 }]), BadRequest);
  assert.deepEqual(team.missing(REPO, objects.map(o => o.name)).length, objects.filter(o => o.type === 'blob').length);
});

test('two sends racing on one item: one wins, the other is refused (no lost update)', async () => {
  const { team } = setup();
  const repo = newRepo();
  const base = commitFiles(repo, { 'r.json': 'base' });
  const a = commitFiles(repo, { 'r.json': 'a' }, base);
  const b = commitFiles(repo, { 'r.json': 'b' }, base);
  team.receive(REPO, objectsOf(repo, [a, b]));
  await team.send(REPO, [{ kind: 'record', id: 'c1', version: base }]);
  const results = await Promise.allSettled([
    team.send(REPO, [{ kind: 'record', id: 'c1', version: a }]),
    team.send(REPO, [{ kind: 'record', id: 'c1', version: b }]),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.ok(results.find(r => r.status === 'rejected')!.reason instanceof Refused);
});

test('fetch gives what a clone lacks, and the sweep deletes only unreached objects older than the grace', async () => {
  let clock = 0;
  const { team } = setup(() => clock);
  const repo = newRepo();
  const v1 = commitFiles(repo, { 'r.json': '1' });
  const v2 = commitFiles(repo, { 'r.json': '2' }, v1);
  const gone = commitFiles(repo, { 'x.json': 'deleted later' });
  team.receive(REPO, objectsOf(repo, [v2, gone]));
  await team.send(REPO, [{ kind: 'record', id: 'c1', version: v2 }, { kind: 'session', id: 'alice/s1', version: gone }]);

  const delta = team.fetch(REPO, [v2], [v1]).map(o => o.name);
  assert.deepEqual(new Set(delta), new Set(objectsOf(repo, [v2], [v1]).map(o => o.name)));

  await team.send(REPO, [], [{ kind: 'session', id: 'alice/s1' }]);
  const onlyGone = objectsOf(repo, [gone], [v2]).map(o => o.name);
  clock = 0;                                     // files were just written: inside the grace
  assert.equal(await team.sweep(REPO, 60 * 60 * 1000), 0);
  clock = Date.now() + 2 * 60 * 60 * 1000;        // two hours on
  assert.equal(await team.sweep(REPO, 60 * 60 * 1000), onlyGone.length);
  assert.deepEqual(team.missing(REPO, onlyGone), onlyGone);
  assert.equal(team.fetch(REPO, [v2]).length, objectsOf(repo, [v2]).length);   // what is reached stays
});

test('repository ids are checked before anything touches the shelf', () => {
  const { team } = setup();
  assert.throws(() => team.index('../etc'), BadRequest);
  assert.throws(() => team.index('short'), BadRequest);
});
