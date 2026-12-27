// wisdom server failures: what was refused or failed on the server (D-29), for Admins.
import type { FailedRequests } from '../server/src/api.d.ts';
import type { Call } from './command.ts';
import { moment } from './search.ts';

export const FAILURES_HELP = `  Requests that failed: for Admins, to see whether something reached the server at all
  failures [--since <date>] [--by <name>] [--json]
                                          Refused or failed, the newest first (the last 7 days;
                                          kept for 30). Who, when and on what, never the content`;

export async function failures({ values: { since, by, json }, server }: Pick<Call, 'values' | 'server'>): Promise<void> {
  const from = moment(since), query = new URLSearchParams({ ...(from ? { since: from } : {}), ...(by ? { by } : {}) });
  const found = await server.get<FailedRequests>(`/v1/failures?${query}`);
  if (json) { console.log(JSON.stringify(found, null, 2)); return; }
  if (!found.total) { console.log(`Nothing${by ? ` by ${by}` : ''} was refused or failed since ${found.since.slice(0, 10)}. Requests from nobody signed in are not kept.`); return; }
  for (const f of found.failures) console.log(`${f.at.slice(0, 19).replace('T', ' ')} UTC  ${f.by}  ${f.kind} (${f.status})  ${f.method} ${f.path}`);
  if (found.total > found.failures.length) console.log(`The newest ${found.failures.length} of ${found.total}: narrow it with --since or --by.`);
}
