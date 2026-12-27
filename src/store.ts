// The store Wisdom calls when wisdom-team.yaml says `store: wisdom-server`: the
// team's records, links, commit sessions and deletion list go to and come from the Wisdom server
// instead of hidden refs on the git remote. Built only on what Wisdom hands a store: the
// `TeamRemote` calls (index, bring, bringAll, send, read) and the kit (this clone's commitData, and
// SendFailed), as documented in Wisdom's docs/team.md (`store`).
import type { ReadSession, SentObject, TeamItems } from '../server/src/api.d.ts';
import { client, ServerError, Unreachable, type Server } from './client.ts';
import { serverFor } from './config.ts';
import type { StoreKit, StorePolicy, TeamIndex, TeamItem, TeamKind, TeamRemote, Versioned } from './wisdom-store.d.ts';

/** Where Wisdom keeps each kind of team item in this clone (as its own stores do). */
const HERE: Record<TeamKind, [kind: string, scope: string]> = { record: ['records', 'team'], link: ['links', 'team'], session: ['sessions', 'team'], deleted: ['deletions', 'own'] };
const key = ({ kind, id }: TeamItem) => `${kind}:${id}`;
const UPLOAD_BATCH = 8 * 1024 * 1024;
const NAMES_BATCH = 5000;

export function wisdomServerStore(project: string, policy: StorePolicy, remoteName: string | undefined, kit: StoreKit): TeamRemote {
  const repo = policy.repoId;
  let api: Server | undefined;
  const server = () => (api ??= client(serverFor(policy)));
  const local = () => kit.commitData(project).store;

  const indexOf = (items: Record<string, string>): TeamIndex => ({
    get: item => items[key(item)],
    has: item => key(item) in items,
    ids: kind => Object.keys(items).filter(k => k.startsWith(`${kind}:`)).map(k => k.slice(kind.length + 1)).sort(),
    size: Object.keys(items).length,
  });

  const bring = async (index: TeamIndex, items: TeamItem[]) => {
    const store = local();
    const wanted: { item: TeamItem; version: string; here: string | undefined }[] = [];
    for (const item of new Map(items.map(item => [key(item), item])).values()) {
      const version = index.get(item);
      const [kind, scope] = HERE[item.kind];
      const here = store.version(kind, scope, item.id);
      if (version && here !== version) wanted.push({ item, version, here });
    }
    if (!wanted.length) return 0;
    const { objects } = await server().post<{ objects: SentObject[] }>(`/v1/repos/${repo}/fetch`, {
      versions: [...new Set(wanted.map(w => w.version))],
      have: [...new Set(wanted.map(w => w.here).filter(Boolean))],
    });
    store.receive(objects.map(o => ({ name: o.name, type: o.type, bytes: Buffer.from(o.bytes, 'base64') })));
    for (const { item, version } of wanted) {
      const [kind, scope] = HERE[item.kind];
      store.set(kind, scope, item.id, version);
    }
    return wanted.length;
  };

  return {
    name: 'wisdom-server',

    async index() {
      try { return indexOf((await server().get<TeamItems>(`/v1/repos/${repo}/index`)).items); }
      catch (error) {
        if (error instanceof ServerError && error.status === 403) throw new Error(`The Wisdom server does not let you read this repository (${repo}). An Admin can add it for you.`);
        throw error;
      }
    },

    bring,

    async bringAll(index: TeamIndex, kinds: TeamKind[]) {
      await bring(index, kinds.flatMap(kind => index.ids(kind).map(id => ({ kind, id }))));
    },

    async send(put: Versioned[], remove: TeamItem[] = []) {
      try {
        const store = local();
        if (put.length) {
          const objects = store.objects(put.map(item => item.version));
          const missing = new Set<string>();
          for (let at = 0; at < objects.length; at += NAMES_BATCH) {
            const { missing: these } = await server().post<{ missing: string[] }>(`/v1/repos/${repo}/objects/missing`, { names: objects.slice(at, at + NAMES_BATCH).map(o => o.name) });
            for (const name of these) missing.add(name);
          }
          let batch: SentObject[] = [], size = 0;
          const flush = async () => {
            if (!batch.length) return;
            await server().post(`/v1/repos/${repo}/objects`, { objects: batch });
            batch = []; size = 0;
          };
          for (const o of objects) {
            if (!missing.has(o.name)) continue;
            batch.push({ name: o.name, type: o.type, bytes: Buffer.from(o.bytes).toString('base64') });
            size += o.bytes.length;
            if (size >= UPLOAD_BATCH) await flush();
          }
          await flush();
        }
        await server().post(`/v1/repos/${repo}/send`, {
          put: put.map(({ kind, id, version }) => ({ kind, id, version })),
          remove: remove.map(({ kind, id }) => ({ kind, id })),
        });
      } catch (error) {
        // Nothing is assumed to have arrived: Wisdom decides whether to settle and try again.
        if (error instanceof ServerError && error.status === 409) throw new kit.SendFailed(error.message);
        if (error instanceof Unreachable || error instanceof ServerError) throw new kit.SendFailed(error.message);
        throw error;
      }
    },

    /** Plain `wisdom glance` and `wisdom open` of a session that is not here: of this repository only. */
    async read({ capture, glance, open, from, at, filter = [], raw }, signal) {
      const query = new URLSearchParams({ repo, session: capture, ...(glance ? { glance: '1' } : {}), ...(open !== undefined ? { open } : {}), ...(from ? { from: String(from) } : {}), ...(at ? { at: String(at) } : {}), ...(raw ? { raw: '1' } : {}) });
      for (const name of filter) query.append('filter', name);
      // Loaded only here: every push and fetch loads this file.
      const { shown } = await import('./read.ts');
      try { return shown(await server().get<ReadSession>(`/v1/read?${query}`, signal), { first: !from, glance: !!glance }); }
      catch (error) {
        if (!(error instanceof ServerError) || error.status !== 404) throw error;
        if (error.message === 'not found') throw new Error(`the Wisdom server at ${server().url} is older than this package: an Admin has to update it`);
        return undefined;
      }
    },
  };
}
