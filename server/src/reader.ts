// Reads a session, or a commit's record, as `wisdom glance` and `wisdom open` print it, with Wisdom's own
// reader, in a process of its own (reader-process.ts): opening a long one takes a second or more and hundreds of
// megabytes, and neither may hold up or take down the server. Whoever calls has checked that the person may
// read it. One read at a time: the reader does one thing at once anyway.
import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CommitRequest, ReadRequest } from '@wisdomlayer/wisdom/read';
import type { Ask, Reply, Sent } from './reader-process.ts';
import { BadRequest, Refused } from './team-data.ts';

const MB = 1024 * 1024, MINUTE = 60_000;
/** Of its own objects, in MB. In all it takes up to eight times what is open, while a session opens: about 1.2 GB at the limit below. */
const MEMORY = 1024;

/** Not the person's doing, and not for good: worth trying again. */
export class ReaderStopped extends Error {}
export interface ToRead {
  /** What the file is, by its content. */
  file: string;
  /** What replies call the session, where they say how to go on. */
  name: string;
  /** Asked for only when it is not open already. */
  bytes: () => Uint8Array;
  request: ReadRequest;
}
export interface CommitToRead {
  request: CommitRequest;
  /** Commit → its record, and its link, as Wisdom stored them. */
  records: Record<string, object>;
  links: Record<string, object>;
  /** The sessions they cite that are here, `recorder/id` → what the file is, by its content. */
  files: Record<string, string>;
  bytes: (name: string) => Uint8Array;
}
export type SessionReader = ReturnType<typeof sessionReader>;

/** `most`: how much may be open at once, unpacked; `idle`: how long one stays open unread; `wait`: for one read. */
export function sessionReader({ most = 150 * MB, idle = 10 * MINUTE, wait = 30_000 }: { most?: number; idle?: number; wait?: number } = {}) {
  let child: ChildProcess | undefined, resting: NodeJS.Timeout | undefined, before: Promise<unknown> = Promise.resolve(), n = 0;

  const stop = () => { clearTimeout(resting); child?.kill('SIGKILL'); child = undefined; };
  function start(): ChildProcess {
    // Nothing of the server's own settings goes along: some are secrets.
    const env = Object.fromEntries(['SystemRoot', 'TZ'].flatMap(name => process.env[name] ? [[name, process.env[name]]] : []));
    // Beside this file: .ts here, .js in the image (build.ts).
    const made = fork(fileURLToPath(new URL(`./reader-process${path.extname(import.meta.url)}`, import.meta.url)), [], { env, execArgv: [`--max-old-space-size=${MEMORY}`, '--disable-warning=ExperimentalWarning'], serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    made.on('exit', () => { if (child === made) child = undefined; });
    made.on('error', () => { if (child === made) child = undefined; });
    // It never keeps the server from ending: whoever waits for a read does that.
    made.unref();
    made.channel?.unref();
    return made;
  }

  /** `what`: the session or the commit, for the message when it fails. */
  function send(ask: Sent, what: string, until: number): Promise<Reply> {
    const to = child ??= start();
    return new Promise((resolve, reject) => {
      const done = (end: () => void) => { clearTimeout(late); to.off('message', heard); to.off('exit', gone); to.off('error', gone); end(); };
      const heard = (reply: Reply) => { if (reply.n === ask.n) done(() => resolve(reply)); };
      const gone = () => done(() => reject(new ReaderStopped(`this ${what} could not be read: the reader stopped. Try again; if it stops again, the ${what} is too much for this server`)));
      const late = setTimeout(() => done(() => { stop(); reject(new ReaderStopped(`this ${what} could not be read in ${wait / 1000} seconds`)); }), until - Date.now());
      to.on('message', heard);
      to.on('exit', gone);
      to.on('error', gone);
      to.send(ask, error => { if (error) gone(); });
    });
  }

  async function ask(asked: Pick<Ask, 'session' | 'commit'>, bytes: (name: string) => Uint8Array): Promise<Reply> {
    clearTimeout(resting);
    const what = asked.commit ? 'commit' : 'session', until = Date.now() + wait, mine = ++n;
    try {
      let reply = await send({ n: mine, most, idle, ...asked }, what, until);
      while ('needs' in reply) reply = await send({ n: mine, bytes: bytes(reply.needs) }, what, until);
      if ('wrong' in reply) throw new BadRequest(reply.wrong);
      return reply;
    } finally {
      // Once nobody reads, the process goes, and all of its memory with it.
      resting = setTimeout(stop, idle);
      resting.unref();
    }
  }
  const inTurn = <T>(read: () => Promise<T>): Promise<T> => {
    const mine = before.then(read);
    before = mine.catch(() => {});
    return mine;
  };

  return {
    read: ({ file, name, bytes, request }: ToRead): Promise<string> => inTurn(async () => {
      const reply = await ask({ session: { file, name, request } }, bytes);
      if ('text' in reply) return reply.text;
      throw new Refused(`this session is too large to read here: more than ${Math.round(most / MB)} MB unpacked. Bring it to your laptop: wisdom server get ${name}`);
    }),
    /** What `wisdom glance --commit` prints. `unread`: the sessions it cites that are here and were not opened to check it: too much at once, or damaged. */
    readCommit: ({ bytes, ...commit }: CommitToRead): Promise<{ text: string; unread: string[] }> => inTurn(async () => {
      const reply = await ask({ commit }, bytes);
      if ('text' in reply) return { text: reply.text, unread: reply.unread ?? [] };
      throw new ReaderStopped('this commit could not be read');
    }),
    close: stop,
    /** For the tests: the process, while there is one. */
    get process() { return child; },
  };
}
