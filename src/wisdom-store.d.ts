// What Wisdom asks of a store and hands it, as far as this package uses it. Wisdom does not
// publish these types, so they are written here from how it calls a store: when its contract
// changes, this file is what to change first. Types only.

/** A commit's record or link, a session (`<recorder>/<id>`), or the team's deletion list (id ''). */
export type TeamKind = 'record' | 'link' | 'session' | 'deleted';
export interface TeamItem { kind: TeamKind; id: string }
/** An item, and the git commit that holds it. */
export interface Versioned extends TeamItem { version: string }

/** What the team held when it was asked. */
export interface TeamIndex {
  get(item: TeamItem): string | undefined;
  has(item: TeamItem): boolean;
  ids(kind: TeamKind): string[];
  readonly size: number;
}
export interface TeamRemote {
  readonly name: string;
  index(): Promise<TeamIndex>;
  /** Answers how many came. */
  bring(index: TeamIndex, items: TeamItem[]): Promise<number>;
  bringAll(index: TeamIndex, kinds: TeamKind[]): Promise<void>;
  /** Throws the kit's SendFailed when the store did not take it. */
  send(put: Versioned[], remove?: TeamItem[]): Promise<void>;
  /** The text of a glance or open of a session that is not on this laptop; undefined: none by that name this person may read. Throws, with a message to show, when it cannot answer. */
  read?(request: StoreRead, signal: AbortSignal): Promise<string | undefined>;
}
/** One glance or open, as it was typed. */
export interface StoreRead { capture: string; glance?: true; open?: string; from?: number; at?: number; filter?: string[]; raw?: true }

/** A git object as Wisdom gives and takes it. */
export interface StoreObject { name: string; type: string; bytes: Uint8Array }
/** Where Wisdom keeps the team's items in one clone. */
export interface LocalStore {
  version(kind: string, scope: string, id: string): string | undefined;
  set(kind: string, scope: string, id: string, version: string): void;
  objects(versions: string[], have?: string[]): StoreObject[];
  receive(objects: StoreObject[]): void;
}
export interface StoreKit {
  commitData(project: string): { store: LocalStore };
  SendFailed: new (reason: string) => Error;
}
/** The settings of wisdom-team.yaml that a store here reads. */
export interface StorePolicy { version?: number; repoId: string; server?: string }
export type StoreMaker = (project: string, policy: StorePolicy, remoteName: string | undefined, kit: StoreKit) => TeamRemote;
