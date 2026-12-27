// The words of everything search covers, in one index that lives in memory only: SQLite's FTS5 in a
// database that has no file. Each piece of text is put in under a label (the item it came from) and
// goes when its label goes.
//
// Whoever searches says which labels they may read. How rare a word is, which decides how much it
// counts, is worked out from those alone, so what a person cannot read never moves what they see.
import { DatabaseSync } from 'node:sqlite';
import type { Level, Snippet } from './api.d.ts';

/** One thing that can be found: `place` names it within its label. The rest is its text, by how much it counts. */
export interface Doc { level: Level | 'decision'; place: string; head?: string; intent?: string; body?: string; command?: string; code?: string }
export interface WordHit { id: number; label: string; level: Level | 'decision'; place: string; score: number; found: Set<number> }
export interface Asked { words: { text: string; ways: string[] }[]; phrases: string[] }
type Field = 'head' | 'intent' | 'body' | 'command' | 'code';

const FIELDS: Field[] = ['head', 'intent', 'body', 'command', 'code'];
const WEIGHTS = '4, 2.5, 1, 0.5, 1, 1';       // the five fields, then the parts of names
const LEVEL_WEIGHT: Record<Level | 'decision', number> = { decision: 1.3, pull: 1, commit: 1, session: 1, turn: 1, change: 0.6 };  // a decision is what all the rest led to
const PARTS_WEIGHT = 0.4;                    // of a name typed whole: "may read" where mayRead was asked for
const MOST_WORDS = 16, MOST_FIELD = 20_000, SHOWN_WORDS = 24, NEAR = 5;
const START = '\x02', END = '\x03';
/** What a typed question is made of besides its subject. */
const STOP = new Set('a about all an and any are as at be been but by can could did do does for from had has have how i if in into is it its me my no not of on or our should so than that the their them then there these they this those to us was we were what when where which who why will with would you your s t d m ll re ve'.split(' '));

/** "Which commit added …": says what kind of answer is wanted, not what it is about. */
const FRAME = /\b(?:which|what)\s+(?:pull requests?|prs?|commits?|sessions?|turns?|files?)\b/giu;

const wordsIn = (text: string) => text.match(/[\p{L}\p{N}\p{M}_]+/gu) ?? [];
/** tokenExpiry → token expiry; HTTPServer → HTTP Server; token_expiry → token expiry. */
const partsOf = (name: string) => name.replace(/_+/g, ' ').replace(/(\p{Ll}|\p{N})(?=\p{Lu})/gu, '$1 ').replace(/(\p{Lu})(?=\p{Lu}\p{Ll})/gu, '$1 ').trim();
const quoted = (text: string) => `"${text.replaceAll('"', ' ')}"`;
/** The parts of every name written in some text, each name once, so that "token expiry" finds tokenExpiry. */
function namesIn(text: string): string {
  const out = new Set<string>();
  for (const word of wordsIn(text)) if (/\p{Ll}\p{Lu}|\p{Lu}{2}\p{Ll}/u.test(word)) out.add(partsOf(word));
  return [...out].join(' . ');
}

/** What was typed: its words without those that say nothing (unless that is all there is), and what stood in quotes. */
export function askedIn(text: string, most = MOST_WORDS): Asked {
  const phrases = [...text.matchAll(/"([^"]+)"/g)].map(m => wordsIn(m[1]).join(' ')).filter(Boolean);
  const all = wordsIn(text), useful = (some: string[]) => some.filter(w => !STOP.has(w.toLowerCase())), unframed = useful(wordsIn(text.replace(FRAME, ' ')));
  const kept = unframed.length ? unframed : useful(all), seen = new Set<string>(), words: Asked['words'] = [];
  for (const word of kept.length ? kept : all) {
    if (seen.has(word.toLowerCase()) || words.length >= most) continue;
    seen.add(word.toLowerCase());
    const parts = partsOf(word);
    words.push({ text: word, ways: [...new Set([quoted(word), ...(parts.toLowerCase() === word.toLowerCase() ? [] : [quoted(parts)])])] });
  }
  return { words, phrases };
}

export function wordIndex() {
  const db = new DatabaseSync(':memory:');
  // Nothing is to reach a disk, not even what SQLite sets aside while it sorts; what is taken out is overwritten.
  db.exec(`PRAGMA temp_store = MEMORY; PRAGMA secure_delete = ON;
    CREATE VIRTUAL TABLE words USING fts5(${FIELDS.join(', ')}, names, tokenize = "porter unicode61 remove_diacritics 2");
    INSERT INTO words(words, rank) VALUES('secure-delete', 1);`);
  const add = db.prepare('INSERT INTO words(rowid, head, intent, body, command, code, names) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const remove = db.prepare('DELETE FROM words WHERE rowid = ?');
  const match = db.prepare(`SELECT rowid AS id, bm25(words, ${WEIGHTS}) AS rank FROM words WHERE words MATCH ?`);
  const docs = new Map<number, { label: string; level: Level | 'decision'; place: string }>(), byLabel = new Map<string, number[]>();
  let next = 1;

  function drop(label: string): void {
    const ids = byLabel.get(label);
    if (!ids) return;
    for (const id of ids) { remove.run(id); docs.delete(id); }
    byLabel.delete(label);
  }

  return {
    drop,

    /** Everything this label holds now, in place of what it held. */
    put(label: string, all: Doc[]): void {
      db.exec('BEGIN');
      try {
        drop(label);
        const ids: number[] = [];
        for (const { level, place, ...text } of all) {
          const fields = FIELDS.map(f => (text[f] ?? '').slice(0, MOST_FIELD));
          if (!fields.some(Boolean)) continue;
          add.run(next, ...fields, namesIn(fields.join('\n')));
          docs.set(next, { label, level, place });
          ids.push(next++);
        }
        if (ids.length) byLabel.set(label, ids);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },

    /**
     * What holds these words, best first, in the labels given. `found`: which of the words each
     * has; `nowhere`: those none of them has.
     */
    search(asked: Asked, labels: Set<string>): { hits: WordHit[]; nowhere: number[]; weights: number[] } {
      const seen = (id: number) => labels.has(docs.get(id)!.label);
      let count = 0;
      for (const label of labels) count += byLabel.get(label)?.length ?? 0;
      const rarity = (n: number) => Math.log(1 + (count - n + 0.5) / (n + 0.5));
      const hits = new Map<number, WordHit>(), weights: number[] = [], nowhere: number[] = [];
      const rows = (expression: string) => match.all(expression) as { id: number; rank: number }[];
      asked.words.forEach(({ ways }, i) => {
        // FTS5's rank is how well the text fits, times how rare the word is among everything: that part is
        // taken out again and put back as counted from what this person may read.
        const fit = new Map<number, number>();
        const look = (way: string, weight = 1) => {
          const all = rows(way), rare = Math.max(Math.log((docs.size - all.length + 0.5) / (all.length + 0.5)), 1e-6);
          for (const { id, rank } of all) if (seen(id)) fit.set(id, Math.max(fit.get(id) ?? 0, weight * -rank / rare));
        };
        ways.forEach((way, n) => look(way, n ? PARTS_WEIGHT : 1));
        if (!fit.size && asked.words[i].text.length >= 4) look(`${ways[0]}*`);  // the start of a word, when nothing has all of it
        weights.push(rarity(fit.size));
        if (!fit.size) nowhere.push(i);
        for (const [id, f] of fit) {
          const hit = hits.get(id) ?? { id, ...docs.get(id)!, score: 0, found: new Set<number>() };
          hit.score += f * weights[i];
          hit.found.add(i);
          hits.set(id, hit);
        }
      });
      const whole = weights.reduce((a, b) => a + b, 0) || 1;
      for (const h of hits.values()) h.score *= LEVEL_WEIGHT[h.level] * ([...h.found].reduce((sum, i) => sum + weights[i], 0) / whole);
      // Words that stand together say more than the same words far apart.
      const pairs = asked.words.slice(1).map((w, i) => `NEAR(${asked.words[i].ways.at(-1)} ${w.ways.at(-1)}, ${NEAR})`), closer = new Map<number, number>();
      for (const pair of pairs) for (const { id } of rows(pair)) closer.set(id, (closer.get(id) ?? 0) + 1);
      for (const [id, n] of closer) { const h = hits.get(id); if (h) h.score *= 1 + 0.5 * n / pairs.length; }
      for (const phrase of asked.phrases) { const has = new Set(rows(quoted(phrase)).map(r => r.id)); for (const id of hits.keys()) if (!has.has(id)) hits.delete(id); }
      return { hits: [...hits.values()].sort((a, b) => b.score - a.score || a.id - b.id), nowhere, weights };
    },

    /** Where the words stand in these hits: the field that has most of them, and the text around. */
    snippets(asked: Asked, ids: number[]): Map<number, Snippet> {
      const out = new Map<number, Snippet>();
      if (!ids.length) return out;
      const ways = asked.words.flatMap(w => [...w.ways, ...(w.text.length >= 4 ? [`${w.ways[0]}*`] : [])]);
      const rows = db.prepare(`SELECT rowid AS id, ${FIELDS.map((f, i) => `snippet(words, ${i}, char(2), char(3), '…', ${SHOWN_WORDS}) AS ${f}`).join(', ')} FROM words WHERE words MATCH ? AND rowid IN (${ids.map(() => '?').join()})`).all(ways.join(' OR '), ...ids) as ({ id: number } & Record<Field, string>)[];
      for (const row of rows) {
        const kinds = (text: string) => new Set([...text.matchAll(/\x02([^\x03]*)\x03/g)].map(m => m[1].toLowerCase())).size;
        const field = FIELDS.reduce((best, f) => kinds(row[f]) > kinds(row[best]) ? f : best), snippet = { where: field, ...marked(row[field]) };
        if (snippet.marks.length) { out.set(row.id, snippet); continue; }
        // Only the parts of a name matched (tokenExpiry for "token expiry"): show the text around that name.
        const names = asked.words.map(w => partsOf(w.text).split(' ').join('')).filter(w => w.length > 2), full = db.prepare(`SELECT ${FIELDS.join(', ')} FROM words WHERE rowid = ?`).get(row.id) as Record<Field, string>;
        for (const f of FIELDS) {
          const lower = full[f].toLowerCase(), at = names.map(n => ({ n, i: lower.indexOf(n.toLowerCase()) })).filter(x => x.i >= 0).sort((a, b) => a.i - b.i)[0];
          if (!at) continue;
          const from = Math.max(0, full[f].lastIndexOf(' ', at.i - 60)), to = at.i + 120;
          out.set(row.id, { where: f, ...marked(`${from ? '…' : ''}${full[f].slice(from, at.i)}${START}${full[f].slice(at.i, at.i + at.n.length)}${END}${full[f].slice(at.i + at.n.length, to)}${to < full[f].length ? '…' : ''}`) });
          break;
        }
      }
      return out;
    },

    /** How many things it holds. */
    size: () => docs.size,
  };
}

/** One line of text, and where in it the words are. */
function marked(text: string): { text: string; marks: [number, number][] } {
  const marks: [number, number][] = [];
  let out = '', from = 0;
  for (const c of text.replace(/\s+/g, ' ').trim()) {
    if (c === START) from = out.length;
    else if (c === END) marks.push([from, out.length]);
    else out += c;
  }
  return { text: out, marks };
}
