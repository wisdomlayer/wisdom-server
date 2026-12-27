// The sessions a decision cites go with it. The server says which are not open to the project
// yet; the person agrees to each by name and turn; those not on the server are pushed first, and all of
// them are opened when the proposal is accepted there. `--open <session>/t<turn>` is that yes, said
// beforehand: --yes is not, since it is given to other questions too.
import type { CitedSessions } from '../server/src/api.d.ts';
import { ServerError } from './client.ts';
import type { Call } from './command.ts';
import { sendSession } from './push.ts';

export interface OpenTo { session: string; turn: number }
const TRIES = 4;

function openFlag(typed: string[] | undefined): OpenTo[] {
  return (typed ?? []).flatMap(t => t.split(',')).map(t => t.trim()).filter(Boolean).map(t => {
    const m = /^([\w.-]{4,200})\/t([1-9]\d{0,8})$/.exec(t);
    if (!m) throw new Error(`--open names a session and the turn it goes up to, such as --open 74387cab/t5, not ${t}`);
    return { session: m[1], turn: Number(m[2]) };
  });
}

/** Whether `--open` says yes to a session this far. */
const coversIn = (allowed: OpenTo[]) => (s: OpenTo) => allowed.some(a => s.session.startsWith(a.session) && a.turn >= s.turn);
/** Of these, the ones the person has not said yes to. */
export const notAgreed = <T extends OpenTo>(typed: string[] | undefined, list: T[]): T[] => { const covers = coversIn(openFlag(typed)); return list.filter(s => !covers(s)); };

/** `send` is given what may be opened, and may be called again. Undefined: the person said no. */
export async function withSessions<T>({ values, server, sure, here }: Pick<Call, 'values' | 'server' | 'sure' | 'here'>, repo: string, send: (open: OpenTo[]) => Promise<T>): Promise<T | undefined> {
  const allowed = openFlag(values.open), open = new Map<string, number>();
  const covers = coversIn(allowed);
  for (let tries = 1; ; tries++) {
    try { return await send([...open].map(([session, turn]) => ({ session, turn }))); }
    catch (error) {
      const needed = error instanceof ServerError ? error.detail?.sessions as CitedSessions | undefined : undefined;
      if (!needed || needed.others || tries === TRIES) throw error;
      const { missing = [], toOpen = [], secrets = [] } = needed, asked = [...missing, ...secrets, ...toOpen] as (OpenTo & { name?: string })[];
      const unsaid = asked.filter(s => !covers(s));
      if (unsaid.length) {
        const lines = unsaid.map(s => `  ${s.session} up to t${s.turn}${s.name ? `: ${s.name}` : missing.includes(s) ? ' (not on the server yet, or not yours: it is pushed first, privately)' : ''}`);
        const agreed = await sure(`The sessions a decision cites go with it, possible secrets replaced. Everyone who can read this project could then read:\n${lines.join('\n')}\nWhat comes after those turns stays as it is.`, false, `--open ${asked.map(s => `${s.session}/t${s.turn}`).join(',')}`);
        if (!agreed) return undefined;
        allowed.push(...unsaid);
      }
      const push = [...missing, ...secrets];
      if (push.length && inside(here) !== repo) throw new Error(`${push.map(s => s.session).join(', ')} ${push.length > 1 ? 'have' : 'has'} to be pushed from the repository ${push.length > 1 ? 'they were' : 'it was'} recorded in. Nothing was proposed. There: wisdom server push <session>`);
      for (const s of push) {
        let id: string;
        try { id = await sendSession(server, repo, s.session, { ...values, name: undefined, replace: undefined, 'keep-secrets': undefined }, false, !!values.json); }
        catch (error) { throw new Error(`Session ${s.session} was not pushed, so nothing was proposed: ${(error as Error).message}`); }
        open.set(id, Math.max(s.turn, open.get(id) ?? 0));
        allowed.push({ session: id, turn: s.turn });
      }
      for (const s of toOpen) open.set(s.session, Math.max(s.turn, open.get(s.session) ?? 0));
    }
  }
}
const inside = (here: () => string) => { try { return here(); } catch { return undefined; } };
