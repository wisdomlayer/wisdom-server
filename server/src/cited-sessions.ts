// Sessions always come with a decision. What went with commits is there for everyone who reads
// the project already. A decision proposed directly brings the sessions it cites: each is opened to the
// project up to the last turn cited, and only when the proposer said so for that session by name. Before
// that, the proposal is refused with a list of what has to go, so an agent can put it to its person.
import type { CitedSessions, Person } from './api.d.ts';
import type { Opens, TurnSource } from './decisions.ts';
import type { OpenTurn } from './search.ts';
import type { Sessions } from './sessions.ts';
import { BadRequest, Refused } from './team-data.ts';

const short = (id: string) => id.slice(0, 8);
const names = (list: { session: string; turn: number }[]) => list.map(s => `${short(s.session)} (up to t${s.turn})`).join(', ');

/** Each session once, at the latest of its turns. */
function latest<T extends TurnSource>(list: T[]): T[] {
  const at = new Map<string, T>();
  for (const s of list) if (!(at.get(s.session)?.turn! >= s.turn)) at.set(s.session, s);
  return [...at.values()];
}

/**
 * `found`: what the person can open (search.ts). `agreed`: the sessions they said may go, each with the
 * turn it goes up to. `opens` is for decisions.ts; `open` is called once the proposal is in, and opens them.
 */
export function citedSessions({ person, repo, found, agreed, sessions }: { person: Person; repo: string; found: (source: TurnSource) => OpenTurn | undefined; agreed: unknown; sessions: Sessions }) {
  if (agreed !== undefined && (!Array.isArray(agreed) || agreed.some(a => typeof a?.session !== 'string' || !Number.isSafeInteger(a?.turn)))) throw new BadRequest('open: a list of sessions, each with the turn it goes up to');
  const upTo = new Map((agreed as TurnSource[] | undefined)?.map(a => [a.session, a.turn]));
  const cited = new Map<string, { source: TurnSource; at: OpenTurn | undefined }>();
  /** Of what is cited, the sessions of this project that not everyone in it can read yet. */
  const closed = () => [...cited.values()].flatMap(({ at }) => at && at.repo === repo && !at.everyone && 'owner' in at.open ? [{ ...at, open: at.open }] : []);

  const opens: Opens = source => {
    const at = found(source);
    cited.set(`${source.session} ${source.turn}`, { source, at });
    return at ? { session: at.session, turn: at.turn } : source;  // `allGo` refuses the rest, all of it at once
  };
  opens.allGo = () => {
    const missing = latest([...cited.values()].filter(c => !c.at).map(c => c.source)), all = closed();
    const own = latest(all.filter(s => s.open.owner === person.name)), others = latest(all.filter(s => s.open.owner !== person.name));
    const secrets = own.filter(s => sessions.keepsSecrets(person.name, s.open.id));
    const toOpen = own.filter(s => !secrets.includes(s) && !(upTo.get(s.session)! >= s.turn));
    if (!missing.length && !others.length && !secrets.length && !toOpen.length) return;
    const plain = (list: OpenTurn[]) => list.map(({ session, turn, name }) => ({ session, turn, name }));
    const needed: CitedSessions = {
      ...(missing.length ? { missing } : {}), ...(toOpen.length ? { toOpen: plain(toOpen) } : {}), ...(secrets.length ? { secrets: plain(secrets) } : {}),
      ...(others.length ? { others: others.map(s => ({ session: s.session, turn: s.turn, name: s.name, owner: s.open.owner })) } : {}),
    };
    throw new Refused([
      missing.length ? `not on the server, or not yours to read: ${missing.map(s => `t${s.turn} of session ${short(s.session)}`).join(', ')}` : '',
      others.length ? `someone else's, and not open to everyone in this project: ${others.map(s => `${short(s.session)} (${s.open.owner}'s)`).join(', ')}. Only its owner opens a session: let them propose this, or ask them for a copy` : '',
      secrets.length ? `sent with possible secrets in it: ${names(secrets)}. Push it again without --keep-secrets first` : '',
      toOpen.length ? `the sessions a decision cites go with it, and these only you can open to the project: ${names(toOpen)}` : '',
    ].filter(Boolean).join('. '), { sessions: needed });
  };
  return {
    opens,
    /** The proposal is in: what it cites is opened. */
    open(): void { for (const s of latest(closed().filter(s => s.open.owner === person.name))) sessions.openUpTo(person, s.open.id, s.turn); },
  };
}
