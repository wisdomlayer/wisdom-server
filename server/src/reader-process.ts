// The process that reads sessions with Wisdom's own reader, started by reader.ts and never by hand. It
// holds the sessions read lately, unpacked, in its memory. It knows nothing of people or files: what it is
// sent has been checked, and it is sent a session's bytes only when it does not hold that session.
import { createGunzip } from 'node:zlib';
import { answer, answerCommit, builtInFilters, openSession, type CommitRequest, type OpenedSession, type ReadRequest } from '@wisdomlayer/wisdom/read';

/** Exactly one of `session` and `commit`. `most`: how much may be open, unpacked, in bytes. A `file` is what it is by its content, a `name` what replies call it. */
export interface Ask {
  n: number; most: number; idle: number;
  session?: { file: string; name: string; request: ReadRequest };
  commit?: { request: CommitRequest; records: Record<string, object>; links: Record<string, object>; files: Record<string, string> };
}
/** An ask, or the bytes it turned out to need. */
export type Sent = Ask | { n: number; bytes: Uint8Array };
/** `needs`: send this session's bytes. `big`: more than may be open, so it was not opened. `unread`: the same, of sessions a commit cites. */
export type Reply = { n: number } & ({ text: string; unread?: string[] } | { needs: string } | { big: true } | { wrong: string });

interface Held { session: OpenedSession; size: number; at: number; idle: number }
const held = new Map<string, Held>();  // the one read longest ago first
const letGo = (key: string) => { held.get(key)?.session.close(); held.delete(key); };

/** How large it is unpacked, without keeping any of it; undefined once it is more than `most`. */
function unpacked(bytes: Uint8Array, most: number): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const gunzip = createGunzip();
    let size = 0;
    gunzip.on('data', (part: Buffer) => { size += part.length; if (size > most) { gunzip.destroy(); resolve(undefined); } });
    gunzip.on('end', () => resolve(size));
    gunzip.on('error', () => reject(new Error('This is not a whole Wisdom share file: it cannot be unpacked.')));
    gunzip.end(bytes);
  });
}

let awaited: { n: number; take: (bytes: Uint8Array) => void } | undefined;
const bytesOf = (n: number, name: string) => new Promise<Uint8Array>(take => { awaited = { n, take }; process.send!({ n, needs: name } satisfies Reply); });

/** The session, open; undefined when it is too large beside `using`, the ones this same ask has open, which stay. */
async function opened({ n, most, idle }: Ask, file: string, name: string, using: Set<string>): Promise<OpenedSession | undefined> {
  const key = `${file} ${name}`;
  let one = held.get(key);
  if (!one) {
    const bytes = await bytesOf(n, name), size = await unpacked(bytes, most - [...using].reduce((sum, k) => sum + held.get(k)!.size, 0));
    if (size === undefined) return undefined;
    let open = [...held.values()].reduce((sum, h) => sum + h.size, 0);
    for (const [other, h] of held) { if (open + size <= most) break; if (using.has(other)) continue; open -= h.size; letGo(other); }
    one = { session: openSession(bytes, { name }), size, at: 0, idle };
  }
  held.delete(key);
  held.set(key, { ...one, at: Date.now(), idle });
  using.add(key);
  return one.session;
}

async function reply(ask: Ask): Promise<Reply> {
  const { n, session, commit } = ask, using = new Set<string>();
  try {
    if (session) {
      const one = await opened(ask, session.file, session.name, using);
      return one ? { n, text: await answer(one, session.request, { filters: builtInFilters }) } : { n, big: true };
    }
    const { request, records, links, files } = commit!, unread: string[] = [];
    const text = await answerCommit(request, {
      record: sha => records[sha],
      link: sha => links[sha],
      session: async (id, recorder) => {
        const name = `${recorder}/${id}`;
        if (!Object.hasOwn(files, name)) return undefined;
        // One that cannot be opened is only not checked: the commit's own record is still worth reading.
        const one = await opened(ask, files[name], name, using).catch(() => undefined);
        if (one?.id === id) return one;
        unread.push(name);
        return undefined;
      },
    });
    return { n, text, unread };
  } catch (error) {
    // Not one of the library's own messages: it met something it did not expect.
    if (commit && (error instanceof TypeError || error instanceof RangeError)) return { n, wrong: `what is recorded for this commit is not as Wisdom writes it, so it could not be read (${error.message})` };
    return { n, wrong: (error as Error).message };
  }
}

process.on('message', async (sent: Sent) => {
  if (!('bytes' in sent)) { process.send!(await reply(sent)); return; }
  if (awaited?.n === sent.n) awaited.take(sent.bytes);
});
process.on('disconnect', () => process.exit());  // the server is gone
setInterval(() => { for (const [key, h] of held) if (Date.now() - h.at > h.idle) letGo(key); }, 30_000).unref();
