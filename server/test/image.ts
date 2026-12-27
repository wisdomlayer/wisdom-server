// The image as a company runs it: what is in it, then signing in, reading a session, a backup and a
// restore. Needs Docker: node server/test/image.ts <image>. CI runs it on every pull request.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { shareFile, tempDir } from '../../test/helpers/git.ts';
import { leaks } from './data/shipped.ts';

const image = process.argv[2];
if (!image) { console.error('Use: node server/test/image.ts <image>'); process.exit(1); }
const NAME = `wisdom-image-test-${process.pid}`, volumes = ['data', 'data-2', 'backups'].map(v => `${NAME}-${v}`);
function run(args: string[], fails = false): string {
  const out = spawnSync('docker', args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (!fails && out.status !== 0) throw new Error(`docker ${args.join(' ')}: ${out.error?.message ?? out.stderr + out.stdout}`);
  return out.stdout;
}
const settings = (data: string) => ['-v', `${data}:/data`, '-v', `${volumes[2]}:/backups`, '-e', 'WISDOM_BACKUP_DIR=/backups'];
const admin = (...args: string[]) => run(['exec', NAME, 'wisdom-admin', ...args]);
/** Starts it on a data volume, and waits until it answers. */
async function start(data: string): Promise<string> {
  run(['run', '-d', '--name', NAME, '-p', '127.0.0.1::8787', ...settings(data), image]);
  const at = `http://${run(['port', NAME, '8787']).trim().split('\n')[0]}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${at}/v1/health`).then(r => r.ok, () => false)) return at;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`it does not answer: ${run(['logs', NAME], true)}`);
}
const step = (what: string) => console.log(`ok  ${what}`);

try {
  let at = await start(volumes[0]);
  const app = path.join(tempDir('we-image-'), 'app');
  run(['cp', `${NAME}:/app`, app]);
  assert.deepEqual(leaks(app), []);
  // Outside /app: only the base image, npm and the admin command.
  assert.equal(run(['exec', NAME, 'sh', '-c', 'ls -d /build /out /src /app/src /app/build.ts 2>/dev/null; true']).trim(), '');
  assert.deepEqual(run(['exec', NAME, 'ls', '/licenses']).trim().split('\n'), ['fonts-LICENSE', 'wisdom-LICENSE', 'wisdom-NOTICE', 'wisdom-server-LICENSE']);
  step('only built files are in it, and every licence is');
  assert.equal(run(['exec', NAME, 'id', '-un']).trim(), 'node');
  step('it does not run as root');

  const token = /shown once: (\S+)/.exec(admin('add', 'asha', '--admin', '--repos', '*'))![1];
  const signed = await fetch(`${at}/v1/sign-in`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wisdom-dashboard': '1' }, body: JSON.stringify({ token }) });
  assert.equal(signed.status, 200, await signed.text());
  const cookie = signed.headers.get('set-cookie')!.split(';')[0];
  const me = await fetch(`${at}/v1/me`, { headers: { cookie, 'x-wisdom-dashboard': '1' } });
  assert.equal((await me.json() as { name: string }).name, 'asha');
  for (const [file, type] of [['/', 'text/html'], ['/app.js', 'text/javascript'], ['/app.css', 'text/css'], ['/fonts/plex-sans-400.woff2', 'font/woff2']]) {
    const got = await fetch(at + file);
    assert.ok(got.ok && got.headers.get('content-type')!.startsWith(type), file);
  }
  step('an Admin is added and signs in, and the dashboard is there');

  const headers = { authorization: `Bearer ${token}` };
  const pushed = await fetch(`${at}/v1/sessions/image-0001`, { method: 'PUT', headers, body: shareFile('image-0001', ['Where do wombats live?'], { replies: ['In burrows.'] }) });
  assert.equal(pushed.status, 200, await pushed.text());
  const read = async () => { const res = await fetch(`${at}/v1/read?session=image-0001&open=t1`, { headers }), text = await res.text(); assert.equal(res.status, 200, text); return text; };
  assert.match(await read(), /In burrows\./);
  step('a session is pushed, and read by Wisdom\'s reader');

  assert.match(admin('backup'), /^Backup 20\S+: \d+ files/);
  assert.match(admin('check'), /Everything is there/);
  run(['rm', '-f', NAME]);
  assert.match(run(['run', '--rm', ...settings(volumes[1]), image, 'wisdom-admin', 'restore', 'latest', '--into', '/data']), /1 people, 1 sessions[^]*Everything is there/);
  at = await start(volumes[1]);
  assert.match(await read(), /In burrows\./);
  step('a backup is restored into a new volume, and the session reads the same there');
} catch (error) {
  console.error(run(['logs', NAME], true));
  throw error;
} finally {
  run(['rm', '-f', NAME], true);
  run(['volume', 'rm', '-f', ...volumes], true);
}
