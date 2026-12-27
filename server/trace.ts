// Says where in the source an error trace from a server's image points, with the source maps of the
// same release: node server/trace.ts <maps folder> < trace.txt
import fs from 'node:fs';
import path from 'node:path';
import { SourceMap } from 'node:module';

/** Each `main.js:1:2345` in the text becomes `src/app.ts:120:7`; what no map knows stays as it is. */
export function readTrace(text: string, maps: string): string {
  const known = new Map<string, SourceMap>();
  for (const part of ['dist', 'web']) for (const file of fs.readdirSync(path.join(maps, part))) known.set(file.slice(0, -4), new SourceMap(JSON.parse(fs.readFileSync(path.join(maps, part, file), 'utf8'))));
  return text.replace(/(?:[\w.-]+:\/\/)?(?:\/?[A-Za-z]:)?[^\s():]*?([\w-]+\.(?:js|css)):(\d+):(\d+)/g, (all, file, line, column) => {
    const found = known.get(file)?.findEntry(Number(line) - 1, Number(column) - 1);
    if (!found || !('originalSource' in found)) return all;
    return `${found.originalSource.replace(/^.*\/(?=(?:src|web)\/)/, '')}:${found.originalLine + 1}:${found.originalColumn + 1}`;
  });
}

if (import.meta.main) {
  const maps = process.argv[2];
  if (!maps) { console.error('Use: node server/trace.ts <maps folder> < trace.txt'); process.exit(1); }
  process.stdout.write(readTrace(fs.readFileSync(0, 'utf8'), maps));
}
