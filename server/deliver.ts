// Makes the setup folder of a release: the server's image as a file, the setup folder, and the file
// laptops install. npm run deliver [-- arm64]. All of it comes from the last commit, never from the working
// folder, so nothing that is only on this machine can get in. Its source maps go to maps/<version>.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETUP = ['LICENSE', 'SETUP.md', 'GITHUB.md', 'compose.yaml', 'Caddyfile', 'settings.env.example'];
/** What the laptop's file may hold. */
const LAPTOP = /^package\/(package\.json|README\.md|LICENSE|NOTICE|dist\/[\w-]+\.js|skills\/[\w-]+\/SKILL\.md)$/;

function run(command: string, args: string[], cwd = ROOT): string {
  const out = spawnSync(command, args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (out.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${out.error?.message ?? out.stderr + out.stdout}`);
  return out.stdout.trim();
}

/** The laptop's file: only what laptops need, and no notes of the maintainers. */
export function checkLaptopFile(files: Record<string, string>): void {
  const names = Object.keys(files);
  assert.ok(names.includes('package/dist/index.js') && names.includes('package/LICENSE') && names.includes('package/NOTICE') && names.some(n => n.startsWith('package/skills/')), 'the laptop file is not whole');
  for (const name of names) {
    assert.match(name, LAPTOP, 'in the laptop file, and should not be');
    const found = /\bprivate\/(policy|research|todo|design)|\bE\d{1,2}\.\d{1,2}\b|\bupstream \d+\.\d+|sourceMappingURL|image:maps/.exec(files[name]);
    assert.equal(found?.[0], undefined, `${name} holds a maintainer's note`);
  }
}
function unpacked(tgz: string, into: string): Record<string, string> {
  fs.mkdirSync(into);
  run('tar', ['-xzf', path.relative(into, tgz).replaceAll('\\', '/')], into);
  return Object.fromEntries(fs.readdirSync(into, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => { const at = path.join(f.parentPath, f.name); return [path.relative(into, at).replaceAll('\\', '/'), fs.readFileSync(at, 'utf8')]; }));
}

function deliver(machine: string): void {
  if (!['amd64', 'arm64'].includes(machine)) throw new Error('Use: npm run deliver [-- arm64]   (amd64: Intel and AMD, the default)');
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('Run it with npm: npm run deliver');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'we-deliver-')), source = path.join(temp, 'source');
  fs.mkdirSync(source);
  if (run('git', ['status', '--porcelain'])) console.log('Note: there are changes not committed yet. They are not in the delivery.');
  // As committed, with the line ends Linux needs, whatever this machine writes.
  run('git', ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'archive', '--format=tar', '-o', path.join(temp, 'source.tar'), 'HEAD']);
  run('tar', ['-xf', '../source.tar'], source);
  const version = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')).version as string, commit = run('git', ['rev-parse', '--short', 'HEAD']);
  const image = `wisdom-server:${version}`, name = `wisdom-${version}-${machine}`, out = path.join(ROOT, 'delivery', name), maps = path.join(ROOT, 'maps', `${version}-${commit}`);
  if (fs.existsSync(out)) throw new Error(`${out} is there already: move it away, or set a new version`);

  const build = ['build', '--provenance=false', '--platform', `linux/${machine}`];
  run('docker', [...build, '-t', image, path.join(source, 'server')]);
  run('docker', [...build, '--target', 'maps', '--output', maps, path.join(source, 'server')]);
  console.log(run(process.execPath, [path.join(ROOT, 'server/test/image.ts'), image]));

  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(source, 'node_modules'), 'junction');
  run(process.execPath, [npm, 'run', 'build'], source);
  // Our build scripts and tools are not for laptops.
  const { scripts, devDependencies, ...about } = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify(about, null, 2) + '\n');
  run(process.execPath, [npm, 'pack', '--ignore-scripts', '--pack-destination', temp], source);
  fs.unlinkSync(path.join(source, 'node_modules'));
  const laptop = `wisdomlayer-enterprise-${version}.tgz`;
  checkLaptopFile(unpacked(path.join(temp, laptop), path.join(temp, 'laptop')));

  // Made whole beside it, then moved: a failure leaves no half a delivery.
  const making = `${out}.making`;
  fs.mkdirSync(making, { recursive: true });
  for (const file of SETUP) fs.copyFileSync(path.join(source, 'server', file), path.join(making, file));
  const settings = path.join(making, 'settings.env.example'), text = fs.readFileSync(settings, 'utf8');
  assert.match(text, /^WISDOM_IMAGE=$/m);
  fs.writeFileSync(settings, text.replace(/^WISDOM_IMAGE=$/m, `WISDOM_IMAGE=${image}`));
  fs.copyFileSync(path.join(temp, laptop), path.join(making, laptop));
  run('docker', ['save', '--platform', `linux/${machine}`, '-o', path.join(making, `wisdom-server-${version}-${machine}.tar`), image]);
  const sums = fs.readdirSync(making).sort().map(f => `${createHash('sha256').update(fs.readFileSync(path.join(making, f))).digest('hex')}  ${f}\n`);
  fs.writeFileSync(path.join(making, 'SHA256SUMS'), sums.join(''));
  fs.renameSync(making, out);
  console.log(`\nThe setup folder, from commit ${commit}: ${out}`);
  for (const f of fs.readdirSync(out)) console.log(`  ${f}  ${(fs.statSync(path.join(out, f)).size / 1e6).toFixed(2)} MB`);
  console.log(`Its source maps: ${maps}`);
}

if (import.meta.main) try { deliver(process.argv[2] ?? 'amd64'); } catch (error) { console.error((error as Error).message); process.exitCode = 1; }
