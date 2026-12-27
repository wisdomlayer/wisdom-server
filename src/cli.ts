#!/usr/bin/env node
// wisdom-enterprise: the earlier name of `wisdom server`. It runs nothing any more and
// says the new name, except for the pull hook that earlier versions put in a repository: that goes on
// working until a `wisdom server` command there replaces it (sync.ts).
const [command, ...rest] = process.argv.slice(2);

if (command === 'pulled') {
  const { run } = await import('./server-commands.ts');
  try { process.exitCode = await run([command, ...rest]); } catch (error) { console.error((error as Error).message); process.exitCode = 1; }
} else {
  // Only the command's own word is repeated: what follows it may be a token.
  const word = /^[a-z][a-z-]*$/.test(command ?? '') ? ` ${command}` : '';
  const now = command === 'read' ? 'wisdom server glance <session>, and for one turn wisdom server open t5 --capture <session>'
    : command === 'commit' ? 'wisdom server glance --commit <sha>' : `wisdom server${word}${word ? ', with the same arguments' : ''}`;
  console.error(`wisdom-enterprise${word} is now: ${now}. Nothing was done. See: wisdom server --help (it needs Wisdom 0.13.0 or newer)`);
  process.exitCode = 1;
}
