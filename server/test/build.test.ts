// What build.ts makes for the image: only built files in it, it runs, and we can still read its
// error traces. The image itself is tried by image.ts, which needs Docker.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildServer, NOTICE } from '../build.ts';
import { readTrace } from '../trace.ts';
import { shareFile, tempDir } from '../../test/helpers/git.ts';
import { filesIn, leaks } from './data/shipped.ts';

const SERVER = fileURLToPath(new URL('../', import.meta.url));
const out = path.join(tempDir('we-built-'), 'out'), app = path.join(out, 'app');
test.before(async () => {
  await buildServer(out);
  // As the image has them: Wisdom beside it, and its files are modules.
  fs.writeFileSync(path.join(app, 'package.json'), '{"type":"module"}');
});

test('what ships has no TypeScript, source map or comment of ours, and the check would see one', () => {
  assert.deepEqual(leaks(app), []);
  for (const file of ['dist/main.js', 'dist/admin.js', 'dist/reader-process.js', 'web/app.js', 'web/app.css']) assert.ok(fs.readFileSync(path.join(app, file), 'utf8').includes(NOTICE), `${file} says whose it is`);
  const bad = path.join(tempDir('we-leaky-'), 'app');
  fs.cpSync(app, bad, { recursive: true });
  fs.copyFileSync(path.join(SERVER, 'src/web.ts'), path.join(bad, 'dist/web.ts'));
  fs.appendFileSync(path.join(bad, 'dist/main.js'), '\n// Everything on the way out: nothing of the server\'s own settings goes along\n//# sourceMappingURL=main.js.map\n');
  fs.copyFileSync(path.join(SERVER, 'web/app.js'), path.join(bad, 'web/app.js'));
  const seen = leaks(bad).join('\n');
  for (const what of [/dist\/web\.ts: not one of the files/, /dist\/main\.js: names or holds a source map/, /web\/app\.js: holds our comment/]) assert.match(seen, what);
});

test('it is smaller than the source, and the maps are kept apart', () => {
  assert.ok(fs.statSync(path.join(app, 'web/app.js')).size < fs.statSync(path.join(SERVER, 'web/app.js')).size);
  assert.deepEqual(filesIn(path.join(out, 'maps')), ['dist/admin.js.map', 'dist/main.js.map', 'dist/reader-process.js.map', 'web/app.css.map', 'web/app.js.map']);
});

test('built, the admin command and the reader in its own process work', async () => {
  fs.symlinkSync(path.join(SERVER, 'node_modules'), path.join(app, 'node_modules'), 'junction');
  const data = tempDir('we-data-');
  const admin = (...args: string[]) => spawnSync(process.execPath, [path.join(app, 'dist/admin.js'), ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, WISDOM_SERVER_DATA: data } });
  assert.match(admin('add', 'asha', '--admin').stdout, /Token, shown once: \S+/);
  assert.match(admin('list').stdout, /^asha \(Admin\)/);
  // reader.ts finds its process by the name of the file it is in, so it is tried from the built file: through main.js.
  const { spawn } = await import('node:child_process');
  const token = /shown once: (\S+)/.exec(admin('add', 'ravi').stdout)![1], port = 20000 + process.pid % 20000;
  const server = spawn(process.execPath, [path.join(app, 'dist/main.js')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WISDOM_SERVER_DATA: data, WISDOM_BACKUP_DIR: '', PORT: String(port), HOST: '127.0.0.1' } });
  try {
    let said = '';
    await new Promise<void>((resolve, reject) => { server.stdout.on('data', part => { said += part; if (/Wisdom server on/.test(said)) resolve(); }); server.stderr.on('data', part => { said += part; }); server.on('exit', () => reject(new Error(said))); });
    const headers = { authorization: `Bearer ${token}` }, at = `http://127.0.0.1:${port}`;
    const pushed = await fetch(`${at}/v1/sessions/built-0001`, { method: 'PUT', headers, body: shareFile('built-0001', ['Where do wombats live?'], { replies: ['In burrows.'] }) });
    assert.equal(pushed.status, 200, await pushed.text());
    const read = await fetch(`${at}/v1/read?session=built-0001&open=t1`, { headers }), body = await read.json() as { text: string };
    assert.equal(read.status, 200, JSON.stringify(body));
    assert.match(body.text, /In burrows\./);
    assert.match(await (await fetch(`${at}/`)).text(), /<script type="module" src="\/app\.js">/);
  } finally { server.kill(); await new Promise(resolve => server.exitCode !== null || server.signalCode ? resolve(0) : server.on('exit', resolve)); fs.unlinkSync(path.join(app, 'node_modules')); }
});

test('an error trace from the image is read back to our source', () => {
  const words = 'Nobody is set up yet', at = (text: string) => { const before = text.slice(0, text.indexOf(words)).split('\n'); return [before.length, before.at(-1)!.length + 1]; };
  const [line, column] = at(fs.readFileSync(path.join(app, 'dist/main.js'), 'utf8')), [real] = at(fs.readFileSync(path.join(SERVER, 'src/main.ts'), 'utf8'));
  const maps = path.join(out, 'maps');
  for (const file of ['/app/dist/main.js', 'file:///app/dist/main.js', pathToFileURL('/app/dist/main.js').href]) {
    const trace = readTrace(`Error: no\n    at x (${file}:${line}:${column})\n    at node:internal/main:1:1\n`, maps);
    assert.match(trace, new RegExp(`at x \\(src/main\\.ts:${real}:\\d+\\)\\n    at node:internal/main:1:1`));
  }
});
