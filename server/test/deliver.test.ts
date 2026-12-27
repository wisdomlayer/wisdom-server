// The check on the file laptops install, before a release. The whole delivery needs Docker: npm run deliver.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkLaptopFile } from '../deliver.ts';

const whole = { 'package/package.json': '{}', 'package/README.md': '# Wisdom', 'package/LICENSE': 'Licence', 'package/NOTICE': 'Notice', 'package/dist/index.js': 'export {}', 'package/skills/wisdom-team/SKILL.md': 'Team' };

test('the laptop file holds only what laptops need, and no notes of the maintainers', () => {
  checkLaptopFile(whole);
  for (const [name, text, says] of [['package/src/index.ts', '', /should not be/], ['package/RELEASE.md', '', /should not be/], ['package/dist/index.js.map', '', /should not be/], ['package/dist/team.js', '// who may (E3.16)', /maintainer's note/], ['package/README.md', 'see private/todo.md', /maintainer's note/], ['package/dist/cli.js', '// upstream 11.16', /maintainer's note/]] as [string, string, RegExp][]) assert.throws(() => checkLaptopFile({ ...whole, [name]: text }), says, name);
  assert.throws(() => checkLaptopFile({ 'package/package.json': '{}' }), /not whole/);
  const { 'package/LICENSE': _, ...without } = whole;
  assert.throws(() => checkLaptopFile(without), /not whole/, 'never without its licence');
});

test('the server is under the AGPL, what laptops install under Apache, and each package says so', () => {
  const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
  assert.match(read('../LICENSE'), /GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3/);
  assert.match(read('../../LICENSE'), /Apache License\s+Version 2\.0/);
  assert.equal(JSON.parse(read('../package.json')).license, 'AGPL-3.0-only');
  assert.equal(JSON.parse(read('../../package.json')).license, 'Apache-2.0');
});
