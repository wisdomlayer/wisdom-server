// The intent's format: five sections under fixed headings, in this order. Goal and Outcome
// are required; the others appear only when they have something to say. Every item under
// "What happened" and "Decisions" cites the turns it rests on (t3, t2–t5), and every turn cited
// anywhere must exist in the session. Anyone may draft it; the owner sends it.

export const SECTIONS = ['Goal', 'What happened', 'Decisions', 'Outcome', 'Left open'];
const REQUIRED = ['Goal', 'Outcome'];
const CITED = ['What happened', 'Decisions'];
export const MAX_INTENT = 8000;

export class BadIntent extends Error {}

/** Turn numbers an item cites: t3, t2–t5 (or t2-t5), t2–5. */
export function citedTurns(text: string): number[] {
  const turns: number[] = [];
  for (const m of text.matchAll(/\bt(\d+)(?:\s*[–-]\s*t?(\d+))?\b/g)) {
    const from = Number(m[1]), to = m[2] ? Number(m[2]) : from;
    turns.push(from, to);
  }
  return turns;
}

/**
 * The format both intents share: returns the text, tidied, once it has the five
 * sections in order, Goal and Outcome there, none empty, and every item under "What happened" and
 * "Decisions" citing something. `cites(line)` says whether a line cites; `example` and `hint` say,
 * in the error, how an item cites, and `what` what it cites. Throws BadIntent saying what to fix.
 */
export function checkSections(raw: unknown, { cites, example, hint, what = 'turn', max = MAX_INTENT }: { cites: (line: string) => boolean; example: string; hint: string; what?: string; max?: number }): string {
  const text = String(raw).replace(/\r\n?/g, '\n').split('\n').map(l => l.trimEnd()).join('\n').trim();
  if (text.length > max) throw new BadIntent(`An intent is at most ${max} characters.`);
  const lines = text.split('\n');
  if (!/^## /.test(lines[0])) throw new BadIntent('An intent starts with "## Goal".');

  const found: { heading: string; body: string[] }[] = [];
  for (const line of lines) {
    if (/^#{1,6} /.test(line)) {
      const heading = line.replace(/^#{1,6} /, '').trim();
      if (!/^## /.test(line) || !SECTIONS.includes(heading)) throw new BadIntent(`"${line}" is not a section. The sections are: ${SECTIONS.map(s => `## ${s}`).join(', ')}.`);
      if (found.some(f => f.heading === heading)) throw new BadIntent(`"## ${heading}" appears twice.`);
      const last = found.at(-1);
      if (last && SECTIONS.indexOf(heading) < SECTIONS.indexOf(last.heading)) throw new BadIntent(`"## ${heading}" comes before "## ${last.heading}". The order is: ${SECTIONS.join(', ')}.`);
      found.push({ heading, body: [] });
    } else found.at(-1)!.body.push(line);
  }

  for (const r of REQUIRED) if (!found.some(f => f.heading === r)) throw new BadIntent(`"## ${r}" is required.`);
  for (const { heading, body } of found) {
    const content = body.join('\n').trim();
    if (!content) throw new BadIntent(`"## ${heading}" is empty. Leave the section out instead.`);
    if (CITED.includes(heading)) {
      const items = body.filter(l => /^\s*(?:[-*]|\d+\.)\s+/.test(l));
      if (!items.length) throw new BadIntent(`"## ${heading}" is a list: one item per line, each citing its turns, e.g. "${example}"`);
      const bare = items.find(l => !cites(l));
      if (bare) throw new BadIntent(`Under "## ${heading}", this item cites no ${what}: "${bare.trim()}". ${hint}`);
    }
  }
  return text;
}

/**
 * Checks an intent against the format, for a session of `turns` turns. Returns the text with
 * line endings and trailing spaces tidied; throws BadIntent saying what to fix.
 */
export function checkIntent(raw: unknown, turns: number): string {
  const text = checkSections(raw, { cites: l => citedTurns(l).length > 0, example: '1. Added the key (t2–t3).', hint: 'Add the turns it rests on, e.g. (t3) or (t2–t5).' });
  const bad = citedTurns(text).filter(n => n < 1 || n > turns);
  if (bad.length) throw new BadIntent(`The intent cites t${bad[0]}, but the session has ${turns} turn${turns === 1 ? '' : 's'}.`);
  return text;
}
