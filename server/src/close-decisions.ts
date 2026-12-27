// Which decisions are close to a proposal, so that whoever proposes says what each is to it.
// It goes by words: how much of what a new point says, by how rare each word is among the project's
// decisions, one of them has too. Another word for the same thing is not found.
//
// The limit was set with this project's own decisions (server/test/data/close-decisions.ts): change
// nothing here without looking at what that test says.
import type { DecisionPoint, DecisionText } from './api.d.ts';
import { askedIn, wordIndex, type Doc } from './words.ts';

/** The text to look with: only what a draft adds or changes. */
export type LookFor = Pick<DecisionText, 'title' | 'alsoKnownAs'> & { points: Pick<DecisionPoint, 'id' | 'text'>[] };
export interface Among { number: number; version: DecisionText & { n: number } }
export interface Close { number: number; points: number[] }

const ENOUGH = 0.3;     // of the weight of what is asked
const MOST = 5;         // at once: more would be answered without looking
const NOWHERE = 0.5;    // how much a word counts against, when no decision has it
const AS_IF = 10;       // more decisions than there are, so that rarity means something among the first few
const MOST_WORDS = 60, MOST_PARTS = 80;
/** Words that say nothing of what a decision is about, besides those a search leaves out. */
const FILL = new Set(('yes no one two each every own being someone anyone nobody everyone something anything everything nothing else other others only just also same more most less may might must now later once still '
  + 'already always never ever after before while during again get gets got give gives take takes make makes made go goes went say says said use uses used people person whole way thing things without within '
  + 'over under up down out off because since until both either neither such very much many few').split(' '));

export function closeDecisions() {
  const index = wordIndex(), held = new Map<string, Set<string>>();

  /** A version never changes, so each is read once; those that no longer hold go. */
  function keep(repo: string, among: Among[]): Map<string, Among> {
    const now = new Map(among.map(a => [`${repo} D-${a.number} v${a.version.n}`, a])), there = held.get(repo) ?? new Set();
    for (const label of there) if (!now.has(label)) index.drop(label);
    for (const [label, { version }] of now) if (!there.has(label)) index.put(label, [
      { level: 'decision', place: '', head: [version.title, ...version.alsoKnownAs ?? []].join(' . '), body: version.turnedDown?.join('\n') },
      ...version.points.map((p): Doc => ({ level: 'decision', place: String(p.id), body: p.text }))]);
    held.set(repo, new Set(now.keys()));
    return now;
  }

  /** Those close to `text`, closest first, each with its points that are. */
  return (repo: string, text: LookFor, among: Among[]): Close[] => {
    const now = keep(repo, among), labels = new Set(now.keys());
    if (!labels.size) return [];
    /** Which decisions have a word, and where in them. */
    const seen = new Map<string, { in: Map<string, Set<string>>; key: string }>();
    const look = (word: { text: string; ways: string[] }) => {
      const key = word.text.toLowerCase();
      let found = seen.get(key);
      if (!found) {
        const at = new Map<string, Set<string>>();
        for (const h of index.search({ words: [word], phrases: [] }, labels).hits) { if (!at.has(h.label)) at.set(h.label, new Set()); at.get(h.label)!.add(h.place); }
        seen.set(key, found = { in: at, key: [...at.keys()].sort().join() });
      }
      return found;
    };
    const best = new Map<string, { share: number; places: Map<string, number> }>();
    // A point is looked at sentence by sentence, each under the question it answers, or a name for it: a long text would hide what is close in one part.
    const heads = [text.title, ...text.alsoKnownAs ?? []], parts = text.points.flatMap(p => p.text.split(/(?<=[.!?;])\s+|\n+/));
    const says = [...text.points.map(p => p.text), ...parts].filter((p, i, all) => p.trim() && all.indexOf(p) === i).slice(0, MOST_PARTS);
    for (const head of heads) for (const part of says.length ? says : ['']) {
      const counted = new Set<string>(), rest: { weight: number; in: Map<string, Set<string>> }[] = [];
      let whole = 0;
      for (const word of askedIn(`${head} ${part}`, MOST_WORDS).words) {
        if (FILL.has(word.text.toLowerCase())) continue;
        const found = look(word), once = `${word.text.slice(0, 4).toLowerCase()} ${found.key}`;  // `session` and `sessions` are one word
        if (counted.has(once)) continue;
        counted.add(once);
        const n = found.in.size, weight = Math.log(1 + (labels.size + AS_IF - n + 0.5) / (n + 0.5));
        whole += n ? weight : weight * NOWHERE;
        if (n) rest.push({ weight, in: found.in });
      }
      const sums = new Map<string, { sum: number; places: Map<string, number> }>();
      for (const w of rest) for (const [label, places] of w.in) {
        let s = sums.get(label);
        if (!s) sums.set(label, s = { sum: 0, places: new Map() });
        s.sum += w.weight;
        for (const p of places) s.places.set(p, (s.places.get(p) ?? 0) + w.weight);
      }
      for (const [label, { sum, places }] of sums) if (sum / whole > (best.get(label)?.share ?? 0)) best.set(label, { share: sum / whole, places });
    }
    return [...best].filter(([, b]) => b.share >= ENOUGH).sort((a, b) => b[1].share - a[1].share).slice(0, MOST).map(([label, { places }]) => {
      const points = [...places].filter(([p]) => p), most = Math.max(...points.map(([, w]) => w));
      return { number: now.get(label)!.number, points: points.filter(([, w]) => w >= most / 2).map(([p]) => Number(p)).sort((a, b) => a - b) };
    });
  };
}
