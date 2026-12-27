// Where the Wisdom server is and who this laptop signs in as:
// WISDOM_SERVER_URL first, else `server:` in wisdom-team.yaml; the token from WISDOM_SERVER_TOKEN
// (CI), else this person's credentials file, never from a repository.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** `servers`: address → token. */
interface Credentials { servers?: Record<string, string> }
/** The plain top-level settings of a team file, by name. */
export type TeamFile = Record<string, string | undefined>;

export const home = () => process.env.WISDOM_ENTERPRISE_HOME ?? path.join(os.homedir(), '.wisdom-enterprise');
const credentialsFile = () => path.join(home(), 'credentials.json');

export const normalUrl = (url: string) => String(url).trim().replace(/\/+$/, '');

export function readCredentials(): Credentials {
  try { return JSON.parse(fs.readFileSync(credentialsFile(), 'utf8')); } catch { return { servers: {} }; }
}

export function saveToken(url: string, token: string): void {
  const creds = readCredentials();
  creds.servers = { ...creds.servers, [normalUrl(url)]: token };
  fs.mkdirSync(home(), { recursive: true });
  fs.writeFileSync(credentialsFile(), JSON.stringify(creds, null, 2), { mode: 0o600 });
}

/** Forgets this laptop's token for a server. False when there was none. */
export function forgetToken(url: string): boolean {
  const creds = readCredentials(), at = normalUrl(url);
  if (!creds.servers?.[at]) return false;
  delete creds.servers[at];
  fs.writeFileSync(credentialsFile(), JSON.stringify(creds, null, 2), { mode: 0o600 });
  return true;
}

export class NotConfigured extends Error {
  constructor(message: string) { super(message); this.name = 'NotConfigured'; }
}

/** The server and token for a repository whose team file reads as `policy`. */
export function serverFor(policy: { server?: string } = {}): { url: string; token: string } {
  const url = process.env.WISDOM_SERVER_URL ?? policy.server;
  if (!url) throw new NotConfigured('No Wisdom server named: set server: <url> in wisdom-team.yaml, or WISDOM_SERVER_URL.');
  const base = normalUrl(url);
  const token = process.env.WISDOM_SERVER_TOKEN ?? readCredentials().servers?.[base];
  if (!token) throw new NotConfigured(`Not signed in to ${base}: run wisdom server login ${base}.`);
  return { url: base, token };
}

/** The top of the git repository `cwd` is in. */
export function topLevel(cwd = process.cwd()): string {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

/**
 * The plain top-level settings of wisdom-team.yaml (version, repoId, store, server…), read without
 * a YAML library: this package has no dependencies. Wisdom itself reads the whole file; this only
 * needs scalars at the top.
 */
export function readTeamFile(project: string): TeamFile | undefined {
  const file = path.join(project, 'wisdom-team.yaml');
  if (!fs.existsSync(file)) return undefined;
  const out: TeamFile = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Za-z][A-Za-z0-9]*):[ \t]*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].replace(/[ \t]+#.*$/, '').trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    if (value) out[match[1]] = value;
  }
  return out;
}
