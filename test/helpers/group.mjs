// Runs this package's command group as `wisdom server` does: the arguments as typed, what is thrown
// printed, the exit code from what it returns. The real Wisdom does it in server/test/wisdom-library.test.ts.
import { commands } from '../../dist/index.js';

try { process.exitCode = await commands.run(process.argv.slice(2)) ?? 0; } catch (error) { console.error(error.message); process.exitCode = 1; }
