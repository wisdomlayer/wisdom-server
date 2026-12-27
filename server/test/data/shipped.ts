// What may not be in the image: TypeScript, source maps, comments.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
export const filesIn = (folder: string): string[] => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => path.relative(folder, path.join(f.parentPath, f.name)).replaceAll('\\', '/')).sort();

/** The words of each comment of ours long enough to be told from code. */
function comments(): string[] {
  const ours = ['src', 'web'].flatMap(part => filesIn(path.join(SERVER, part)).filter(f => /\.(ts|js|css)$/.test(f)).map(f => path.join(SERVER, part, f)));
  return ours.flatMap(file => fs.readFileSync(file, 'utf8').split(/\r?\n/).flatMap(line => {
    const said = /^\s*(?:\/\/|\/\*\*?|\*)\s+(.*?)\s*(?:\*\/)?$/.exec(line)?.[1] ?? /\s\/\/ (.*)$/.exec(line)?.[1] ?? '';
    return said.length >= 25 ? [said] : [];
  }));
}

/** Everything wrong in the app's folder, as it ships. npm's packages, public all, are only looked through for ours. */
export function leaks(app: string): string[] {
  const wrong: string[] = [], said = comments();
  if (said.length < 200) throw new Error(`only ${said.length} comments found in the source: this check no longer reads it right`);
  for (const file of filesIn(app)) {
    if (file.startsWith('node_modules/')) { if (file.startsWith('node_modules/@wisdomlayer/') && !file.startsWith('node_modules/@wisdomlayer/wisdom/')) wrong.push(`${file}: a package of ours that is not public`); continue; }
    if (!/^(package\.json|dist\/(main|admin|reader-process)\.js|web\/(index\.html|app\.js|app\.css|fonts\/(LICENSE|[\w-]+\.woff2)))$/.test(file)) wrong.push(`${file}: not one of the files that ship`);
    if (!/\.(js|css|html|json)$/.test(file)) continue;
    const text = fs.readFileSync(path.join(app, file), 'utf8');
    if (/sourceMappingURL|sourcesContent/.test(text)) wrong.push(`${file}: names or holds a source map`);
    for (const words of said) if (text.includes(words)) wrong.push(`${file}: holds our comment "${words}"`);
  }
  return wrong;
}
