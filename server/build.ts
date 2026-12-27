// Makes what is in the image: the server and the dashboard as minified JavaScript, with no TypeScript and
// no comments in it. The Dockerfile runs this; by hand: node build.ts <folder>.
// Wisdom is not taken in: it stays the package npm installs, with its own licence beside it.
// Source maps go to a folder of their own, <folder>/maps, which is not in the image.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Each is a program of its own. They stay in one folder: reader.ts starts reader-process beside it. */
const PROGRAMS = ['main', 'admin', 'reader-process'];
/** At the top of each file that ships. The licence itself is in the image, the laptop file and the setup folder. */
export const NOTICE = '/*! Wisdom Server. Copyright (c) 2026 Swaraj Kumar Biswal and Swadhin Biswal. GNU AGPL, version 3 only: see LICENSE. Source: https://github.com/wisdomlayer/wisdom-server */';

/** Into an empty or new folder: `app/` is what ships, `maps/` is what we keep. */
export async function buildServer(into: string): Promise<void> {
  if (fs.existsSync(into) && fs.readdirSync(into).length) throw new Error(`${into} is not empty: choose a new folder`);
  const app = path.join(into, 'app'), maps = path.join(into, 'maps');
  const same = { absWorkingDir: HERE, minify: true, legalComments: 'none', logLevel: 'warning', metafile: true, banner: { js: NOTICE, css: NOTICE } } as const;
  const server = await build({ ...same, entryPoints: PROGRAMS.map(name => `src/${name}.ts`), outdir: path.join(app, 'dist'), bundle: true, platform: 'node', format: 'esm', target: 'node24', packages: 'external', sourcemap: 'external' });
  const strangers = Object.keys(server.metafile.inputs).filter(file => !file.startsWith('src/'));
  if (strangers.length) throw new Error(`not ours, so its licence would have to ship with it: ${strangers.join(', ')}`);
  await build({ ...same, entryPoints: ['web/app.js', 'web/app.css'], outdir: path.join(app, 'web'), target: 'es2022', sourcemap: 'external' });
  fs.copyFileSync(path.join(HERE, 'web/index.html'), path.join(app, 'web/index.html'));
  fs.cpSync(path.join(HERE, 'web/fonts'), path.join(app, 'web/fonts'), { recursive: true });
  for (const part of ['dist', 'web']) {
    fs.mkdirSync(path.join(maps, part), { recursive: true });
    for (const file of fs.readdirSync(path.join(app, part)).filter(f => f.endsWith('.map'))) fs.renameSync(path.join(app, part, file), path.join(maps, part, file));
  }
}

if (import.meta.main) {
  const into = process.argv[2];
  if (!into) { console.error('Use: node build.ts <folder>'); process.exit(1); }
  await buildServer(path.resolve(into));
}
