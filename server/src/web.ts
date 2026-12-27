// The dashboard, served by the server itself: three files, its fonts and a sign-in cookie. The page holds no
// data; it calls the same /v1 API as the CLI. The person's token never stays in the
// browser: signing in trades it for a cookie scripts cannot read, good for a week.
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';

const FILES: Record<string, string[]> = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/app.css': ['app.css', 'text/css'],
  ...Object.fromEntries(['sans-400', 'sans-500', 'sans-600', 'mono-400', 'mono-500'].map(f => [`/fonts/plex-${f}.woff2`, [`fonts/plex-${f}.woff2`, 'font/woff2']])) };
const COOKIE = 'wisdom';
export const SIGNED_IN_FOR = 7 * 24 * 60 * 60 * 1000;

export const SAFE_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

/** One of the dashboard's files, or undefined. */
export function webFile(pathname: string): { bytes: Buffer; type: string } | undefined {
  const found = Object.hasOwn(FILES, pathname) ? FILES[pathname] : undefined;
  return found && { bytes: fs.readFileSync(new URL(`../web/${found[0]}`, import.meta.url)), type: found[1].startsWith('text/') ? `${found[1]}; charset=utf-8` : found[1] };
}

export const cookieOf = (req: IncomingMessage): string | undefined => new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? '')?.[1];

/** `value` undefined: take the cookie away. Secure behind HTTPS (the proxy says so). */
export function setCookie(req: IncomingMessage, value?: string): string {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${COOKIE}=${value ?? ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${value ? SIGNED_IN_FOR / 1000 : 0}${secure}`;
}
