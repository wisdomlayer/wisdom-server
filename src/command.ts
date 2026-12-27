// What server-commands.ts hands each command, and the options a person can type.
import type { Server } from './client.ts';

export interface Values {
  token?: string; 'with-token'?: boolean; github?: string; repo?: string; branch?: string; state?: string; search?: string; page?: string; per?: string; session?: string; turn?: string; yes?: boolean; no?: boolean;
  name?: string; with?: string; shared?: boolean; all?: boolean; private?: boolean; pulls?: boolean; time?: boolean; note?: string; into?: string; admin?: boolean; member?: boolean; repos?: string;
  group?: string; ungrouped?: boolean; none?: boolean; tag?: string;
  add?: string; remove?: string; set?: string; reset?: boolean;
  to?: string; about?: string; json?: boolean;
  version?: string; file?: string; clear?: boolean; redact?: boolean; 'keep-secrets'?: boolean;
  changed?: boolean; replace?: boolean; 'in-commits'?: boolean; 'in-decisions'?: boolean;
  in?: string; since?: string; until?: string; by?: string; level?: string; failed?: boolean; unexplained?: boolean;
  folder?: string; waiting?: boolean; check?: boolean; owners?: string; open?: string[]; replaces?: string[]; 'relies-on'?: string[]; 'conflicts-with'?: string[]; unrelated?: string[];
  capture?: string; from?: string; at?: string; filter?: string[]; raw?: boolean; commit?: string;
  cwd?: string; help?: boolean;
}

/** Before something that cannot be undone: did the person agree? `flag`: what says so where nobody can answer, if not --yes. */
export type Sure = (what: string, yes: boolean | undefined, flag?: string) => Promise<boolean>;

export interface Call {
  args: string[];
  values: Values;
  server: Server;
  sure: Sure;
  /** The repository here, by its Wisdom id; throws, saying what to type instead, outside one. */
  here: () => string;
  /** The text of a file, or of what is piped in ('-'). */
  read: (file: string) => string;
}
