// The client against a server in a process of its own, as in real use: what this one misses while it is
// busy, such as an idle connection being closed, it can only learn afterwards.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { client } from '../src/client.ts';

const SERVER = `const s = require('http').createServer((q, r) => { let n = 0; q.on('data', d => n += d.length); q.on('end', () => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ n })); }); });
s.keepAliveTimeout = 3000; s.listen(0, '127.0.0.1', () => console.log(s.address().port));`;

test('a large request goes through after the program was busy for longer than the server keeps a connection', async t => {
  const child = spawn(process.execPath, ['-e', SERVER], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  t.after(() => child.kill());
  const [port] = await once(child.stdout, 'data');
  const server = client({ url: `http://127.0.0.1:${String(port).trim()}`, token: 't' }), records = Array.from({ length: 12_000 }, (_, i) => `record-${i}-${'x'.repeat(24)}`);
  await Promise.all([server.get('/v1/me'), server.get('/v1/sessions')]);  // two connections, as `status` opens
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5500);  // as the export of a long session does
  assert.ok((await server.post<{ n: number }>('/v1/compare', { records })).n > 400_000);
});
