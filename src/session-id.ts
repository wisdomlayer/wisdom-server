// A session named by the start of its id, as Wisdom itself takes it. The server only knows whole
// ids, so every command that names one asks here first.
import type { Session } from '../server/src/api.d.ts';
import type { Server } from './client.ts';

const MIN = 4;

/** The one session among `sessions` whose id is, or starts with, what was typed. */
export function pick<T extends { id: string; name?: string | null }>(sessions: T[], typed: string, where: string): T {
  const exact = sessions.find(s => s.id === typed);
  if (exact) return exact;
  const found = String(typed).length >= MIN ? sessions.filter(s => s.id.startsWith(typed)) : [];
  if (found.length === 1) return found[0];
  if (found.length) throw new Error(`More than one session ${where} starts with ${typed}. Type more of the id:\n${found.map(s => `  ${s.id}  ${s.name ?? ''}`.trimEnd()).join('\n')}`);
  throw new Error(`No session ${where} is, or starts with, ${typed}${String(typed).length < MIN ? ` (type at least ${MIN} characters of the id)` : ''}.`);
}

const listed = async (server: Server, scope: 'mine' | 'shared') => (await server.get<{ sessions: Session[] }>(`/v1/sessions?scope=${scope}`)).sessions;

/** The whole ids of the person's own sessions. */
export async function ownIds(server: Server, typed: string[]): Promise<string[]> {
  const mine = await listed(server, 'mine');
  return typed.map(x => pick(mine, x, 'of yours on the server').id);
}
export const ownId = async (server: Server, typed: string) => (await ownIds(server, [typed]))[0];

/** `<owner>/<session>`, the person's own or shared with them, as { owner, id }; undefined if not written so. */
export async function readableId(server: Server, typed: string | undefined): Promise<{ owner: string; id: string } | undefined> {
  const [, owner, id] = /^([^/]+)\/(.+)$/.exec(typed ?? '') ?? [];
  if (!owner) return undefined;
  const [mine, shared] = await Promise.all([listed(server, 'mine'), listed(server, 'shared')]);
  return { owner, id: pick([...mine, ...shared].filter(s => s.owner === owner), id, `of ${owner}'s that you can read`).id };
}
