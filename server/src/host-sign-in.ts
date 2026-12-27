// Signing in to the dashboard with the code host (GitHub): there and back. The host says who the
// person is; being on the team is an Admin's doing. Someone signed in with a token who has no
// account connected yet connects the one they come back with.
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { HostUnreachable, type CodeHost } from './hosts/github.ts';
import type { People } from './people.ts';
import { cookieOf, setCookie, SIGNED_IN_FOR } from './web.ts';

const LASTS = 10 * 60_000;
const secret = () => randomBytes(32).toString('base64url');

/** Where the browser goes next, and the cookies it takes along. */
interface Onward { redirect: string; cookies: string[] }

export function hostSignIn({ host, publicUrl, people, now = () => Date.now() }: { host: CodeHost; publicUrl: string; people: People; now?: () => number }) {
  const home = publicUrl.replace(/\/+$/, ''), redirect = `${home}/v1/sign-in/host/back`;
  const connecting = new Map<string, { name: string; until: number }>();  // state → { name, until }: kept here, since a cookie could be rewritten
  // Lax, not Strict: the browser has to bring it along when the host sends the person back.
  const cookie = (value: string, seconds: number) => `wisdom-door=${value}; Path=/v1/sign-in/host; HttpOnly; SameSite=Lax; Max-Age=${seconds}${home.startsWith('https:') ? '; Secure' : ''}`;
  const failed = (why: string, login?: string): Onward => ({ redirect: `${home}/?${new URLSearchParams({ refused: why, ...(login ? { login } : {}) })}`, cookies: [cookie('', 0)] });

  return {
    start(req: IncomingMessage): Onward {
      const state = secret(), verifier = secret();
      for (const [key, c] of connecting) if (c.until <= now()) connecting.delete(key);
      const person = people.whoWeb(cookieOf(req));
      if (person && !person.github) connecting.set(state, { name: person.name, until: now() + LASTS });
      return { redirect: host.signInUrl({ state, redirect, challenge: createHash('sha256').update(verifier).digest('base64url') }), cookies: [cookie(`${state}.${verifier}`, LASTS / 1000)] };
    },

    async back(req: IncomingMessage, url: URL): Promise<Onward> {
      const [state, verifier] = /(?:^|;\s*)wisdom-door=([\w-]+\.[\w-]+)/.exec(req.headers.cookie ?? '')?.[1].split('.') ?? [];
      const connect = connecting.get(state!);
      connecting.delete(state!);
      if (!state || url.searchParams.get('state') !== state) return failed('again');
      if (!url.searchParams.get('code')) return failed('cancelled');
      let account;
      try { account = await host.whoSignedIn({ code: url.searchParams.get('code')!, verifier: verifier!, redirect }); }
      catch (error) { if (!(error instanceof HostUnreachable)) throw error; console.error(error.message); return failed('unreachable'); }
      if (!account) return failed('again');
      let name = people.withAccount(account);
      if (connect && connect.until > now()) {
        if (name && name !== connect.name) return failed('taken', account.login);
        if (!name) { people.connect(connect.name, account); name = connect.name; }
      }
      if (!name) return failed('not-on-team', account.login);
      return { redirect: `${home}/`, cookies: [cookie('', 0), setCookie(req, people.signIn(name, SIGNED_IN_FOR, host.name))] };
    },
  };
}
