// Signing in and out of the Wisdom server from the command line, as `gh` does: through the
// browser, where the person is or gets signed in, or with a token an Admin gave them.
import os from 'node:os';
import { spawn } from 'node:child_process';
import type { LaptopAnswer, LaptopCode, Me } from '../server/src/api.d.ts';
import { client, Unreachable } from './client.ts';
import type { Values } from './command.ts';
import { forgetToken, normalUrl, readCredentials, saveToken } from './config.ts';

const EVERY = Number(process.env.WISDOM_LOGIN_POLL_MS ?? 2000);

function openBrowser(url: string): void {
  if (!process.stdout.isTTY || process.env.WISDOM_NO_BROWSER) return;
  const [command, args]: [string, string[]] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
}

async function post<T>(url: string, body: unknown): Promise<T> {
  let res;
  try { res = await fetch(url, { method: 'POST', body: JSON.stringify(body) }); }
  catch (error) { throw new Unreachable(`The Wisdom server cannot be reached at ${new URL(url).origin} (${(error as Error & { cause?: NodeJS.ErrnoException }).cause?.code ?? (error as Error).message}).`); }
  const answer: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(answer.error ?? `The server answered ${res.status}.`);
  return answer;
}

/** The person types the code in the dashboard; this waits for that. */
async function throughBrowser(url: string): Promise<string> {
  const { code, secret, lasts } = await post<LaptopCode>(`${url}/v1/sign-in/laptop`, { laptop: os.hostname() });
  console.log(`Open ${url}/#laptop and type this code: ${code}\nWaiting for you there (${Math.round(lasts / 60)} minutes at most)…`);
  openBrowser(`${url}/#laptop`);
  for (const end = Date.now() + lasts * 1000; Date.now() < end;) {
    await new Promise(resolve => setTimeout(resolve, EVERY));
    let answer: LaptopAnswer;
    try { answer = await post(`${url}/v1/sign-in/laptop/collect`, { secret }); }
    catch (error) { if (error instanceof Unreachable) continue; throw error; }
    if (answer.token) return answer.token;
  }
  throw new Error('Nobody typed the code in time. Run it again for a new one.');
}

export async function login(server: string | undefined, { token, 'with-token': withToken }: Values, askToken: (url: string) => Promise<string>): Promise<void> {
  if (!server) throw new Error('Use: wisdom server login <server-url> [--with-token]');
  const url = normalUrl(server);
  if (!/^https?:\/\//.test(url)) throw new Error(`${server} is not a web address: start it with https://`);
  const given = token ?? (withToken ? await askToken(url) : await throughBrowser(url));
  if (!given) throw new Error('No token given.');
  const me = await client({ url, token: given }).get<Me>('/v1/me');
  saveToken(url, given);
  console.log(`Signed in to ${url} as ${me.name}${me.admin ? ' (Admin)' : ''}.`);
}

export async function logout(server: string): Promise<void> {
  const url = normalUrl(server), token = readCredentials().servers?.[url];
  if (!token) console.log(`This laptop was not signed in to ${url}.`);
  else {
    let ended = false, reached = true;
    try { ended = (await client({ url, token }).post<{ ended: boolean }>('/v1/sign-out')).ended; } catch (error) { reached = !(error instanceof Unreachable); }
    forgetToken(url);
    console.log(`Signed out of ${url} on this laptop.${ended ? '' : reached ? ' If an Admin gave you the token, it still works elsewhere until they replace it.' : ' The server could not be reached, so the token itself may still work: ask an Admin to sign you out everywhere.'}`);
  }
  if (process.env.WISDOM_SERVER_TOKEN) console.log('WISDOM_SERVER_TOKEN is still set, and is used instead.');
}
