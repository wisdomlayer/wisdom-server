// Signing in a command line through the browser. The command shows a short code; the
// person, signed in to the dashboard, types it there. The token is made when the command collects
// it, so it passes through no browser. Codes live in memory, for ten minutes, and work once.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { LaptopAnswer, LaptopCode } from './api.d.ts';
import type { People } from './people.ts';
import { BadRequest } from './team-data.ts';
import { NotFound } from './sessions.ts';

const LASTS = 10 * 60_000, MOST = 1000;
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';  // no vowels, so no words; nothing that looks like a digit
const digest = (secret: unknown) => createHash('sha256').update(String(secret)).digest('hex');
const tidy = (code: unknown) => String(code).toUpperCase().replace(/[^A-Z]/g, '');

export function laptopSignIns({ people, now = () => Date.now() }: { people: People; now?: () => number }) {
  const waiting = new Map<string, { code: string; laptop: string; until: number; name?: string }>();  // digest of the secret → { code, laptop, until, name }
  const prune = () => { for (const [key, w] of waiting) if (w.until <= now() || waiting.size > MOST) waiting.delete(key); };
  const byCode = (code: string) => {
    prune();
    const found = [...waiting.values()].find(w => w.code === tidy(code) && !w.name);
    if (!found) throw new NotFound('No sign-in is waiting with that code. It lasts ten minutes and works once.');
    return found;
  };
  return {
    /** A command line asks: it shows `code` and keeps `secret` to itself. */
    ask(laptop: unknown): LaptopCode {
      const secret = randomBytes(32).toString('base64url');
      const code = Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
      waiting.set(digest(secret), { code, laptop: String(laptop ?? '').replace(/[^\w .-]/g, '').slice(0, 60) || 'a computer', until: now() + LASTS });
      prune();
      return { code: `${code.slice(0, 4)}-${code.slice(4)}`, secret, lasts: LASTS / 1000 };
    },
    /** What the person is about to sign in. */
    look: (code: string): { laptop: string } => ({ laptop: byCode(code).laptop }),
    approve(code: string, name: string): { laptop: string } {
      const found = byCode(code);
      found.name = name;
      return { laptop: found.laptop };
    },
    /** The command line comes back: { waiting: true }, or { name, token } once. */
    collect(secret: unknown): LaptopAnswer {
      prune();
      const key = digest(secret), found = waiting.get(key);
      if (!found) throw new BadRequest('this sign-in is over: start again');
      if (!found.name) return { waiting: true };
      waiting.delete(key);
      return people.addLaptop(found.name, found.laptop);
    },
  };
}
