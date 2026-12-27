// What Wisdom loads from @wisdomlayer/enterprise: stores by name, read filters, and one command
// group, `wisdom server …`.
import { wisdomServerStore } from './store.ts';
import type { StoreMaker } from './wisdom-store.d.ts';

export const stores: Record<string, StoreMaker> = { 'wisdom-server': wisdomServerStore };
export const filters: unknown[] = [];
export const commands = {
  name: 'server',
  about: 'The team\'s Wisdom server: sessions, projects, search, decisions.',
  // Loaded only when one is run, so that a store and `wisdom --help` start as fast as without them.
  run: async (args: string[]): Promise<number> => (await import('./server-commands.ts')).run(args),
};
