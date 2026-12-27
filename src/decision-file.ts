// A decision as a file a person can read and edit: what `decision draft` writes, `decision propose`
// sends, and the decisions folder will hold. Whatever is written is read back the same, and a
// line that has no place is refused with its number: nothing a person wrote is left out in silence.
import type { DecisionLink, DecisionSource, DecisionText } from '../server/src/api.d.ts';

export interface FilePoint { id?: number; text: string; why?: string; sources: DecisionSource[] }
export interface DecisionFile {
  /** What it changes, by number; none: a new decision. `version`: the one it was written on. */
  decision?: number;
  proposal?: number;
  version?: number;
  folder?: string;
  text: Omit<DecisionText, 'points'> & { points: FilePoint[] };
  /** What changed since the version before was decided. */
  changed?: string;
}

const HEADS = { 'turned down': 'turnedDown', 'also known as': 'alsoKnownAs', links: 'links', 'what changed since': 'changed' } as const;
type Head = typeof HEADS[keyof typeof HEADS];
const FIELD = /^\s*(why|sources?):\s*(.*)$/i, LIKE_FIELD = /^(\s*)(\\*(?:why|sources?):)/i, ESCAPED_FIELD = /^(\s*)\\(\\*(?:why|sources?):)/i;
const SOURCE = /\s*(?:note\s+("(?:[^"\\]|\\.)*")|P-([1-9]\d{0,8})|([A-Za-z0-9][\w.-]{7,199})(?:\/|\s+)t([1-9]\d{0,8}))\s*(?:,|$)/y;
const LINK = /^(replaces|relies-on|conflicts-with|carried-out-by)\s+(D-[1-9]\d{0,8}|#[1-9]\d{0,8})$/;

export const TEMPLATE = `---
folder: <the folder it belongs in, or top>
---
# <The question this answers>

- <One thing that is decided, in one sentence, as it is from now on>
  Why: <the reason that was given; leave this line out if there was none>
  Source: <session> t<turn>
`;

/** The start of each session's id that tells it from the others here, 8 characters or more. */
export function shortIds(ids: string[]): (id: string) => string {
  const all = [...new Set(ids)];
  return id => { for (let n = 8; n < id.length; n++) if (all.filter(x => x.startsWith(id.slice(0, n))).length < 2) return id.slice(0, n); return id; };
}
/** The whole id of a session these cite already, from its start; any other as it was typed. */
export function wholeId(typed: string, ids: string[]): string {
  const all = [...new Set(ids)], found = all.filter(x => x.startsWith(typed));
  return !all.includes(typed) && found.length === 1 ? found[0] : typed;
}

const indented = (text: string) => text.split('\n').map((line, i) => i && line ? `  ${line}` : line).join('\n');
const sourceText = (s: DecisionSource, short: (id: string) => string) => 'session' in s ? `${short(s.session)} t${s.turn}` : 'proposal' in s ? `P-${s.proposal}` : `note ${JSON.stringify(s.note)}`;

/** `cited`: every session the decision cites anywhere, so that a short id means one of them. */
export function writeDecision({ decision, proposal, version, folder, text, changed }: DecisionFile, cited: string[] = []): string {
  const short = shortIds([...cited, ...text.points.flatMap(p => p.sources.flatMap(s => 'session' in s ? s.session : []))]);
  const guarded = (t: string) => t.split('\n').map((line, i) => i ? line.replace(LIKE_FIELD, '$1\\$2') : line).join('\n');
  const head = [decision && `decision: D-${decision}`, proposal && `proposal: P-${proposal}`, version && `version: ${version}`, folder && `folder: ${folder}`].filter(Boolean);
  const points = text.points.map(p => [
    `- ${p.id ? `(${p.id}) ` : ''}${indented(guarded(p.id ? p.text : p.text.replace(/^(\\*\(\d+\)(?:\s|$))/, '\\$1')))}`,
    ...(p.why ? [`  Why: ${indented(guarded(p.why))}`] : []),
    ...(p.sources.length ? [`  Source: ${p.sources.map(s => sourceText(s, short)).join(', ')}`] : []),
  ].join('\n'));
  const part = (name: string, list: string[] | undefined) => list?.length ? [`## ${name}\n\n${list.map(t => `- ${indented(t)}`).join('\n')}`] : [];
  return `${head.length ? `---\n${head.join('\n')}\n---\n` : ''}${[`# ${text.title}`, points.join('\n'), ...part('Turned down', text.turnedDown), ...part('Also known as', text.alsoKnownAs),
    ...part('Links', text.links.map(l => `${l.type} ${l.to}`)), ...(changed ? [`## What changed since\n\n${changed.replace(/^(\\*#)/gm, '\\$1')}`] : [])].join('\n\n')}\n`;
}

export function readDecision(raw: string): DecisionFile {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/), out: DecisionFile = { text: { title: '', points: [], links: [] } };
  let at = 0;
  const wrong = (why: string, line = at): never => { throw new Error(`line ${line + 1}: ${why}`); };
  if (/\0/.test(raw)) throw new Error('This is not a UTF-8 text file. Save it as UTF-8.');
  while (at < lines.length && !lines[at].trim()) at++;

  if (lines[at]?.trim() === '---') {
    for (at++; lines[at]?.trim() !== '---'; at++) {
      if (at >= lines.length) wrong('the part between the two --- lines has no end');
      if (!lines[at].trim()) continue;
      const [, key, value] = /^([a-z]+):\s*(.*?)\s*$/.exec(lines[at]) ?? wrong('between the --- lines go decision:, proposal:, version: and folder:');
      const number = (sign: string) => Number(new RegExp(`^${sign}([1-9]\\d{0,8})$`, 'i').exec(value)?.[1] ?? wrong(`${key}: is written ${sign}3`));
      if (key === 'decision') out.decision = number('D-');
      else if (key === 'proposal') out.proposal = number('P-');
      else if (key === 'version') out.version = number('');
      else if (key === 'folder') { if (value && value !== 'top') out.folder = value.startsWith('<') ? wrong('name the folder, or leave the line out') : value; }
      else wrong(`there is no ${key}: here, only decision:, proposal:, version: and folder:`);
    }
    at++;
  }

  let section: 'points' | Head = 'points', item: { line: number; lines: string[] } | undefined;
  const free: string[] = [];
  const close = () => {
    if (!item) return;
    const { line, lines: own } = item, whole = own.join('\n').trim();
    item = undefined;
    if (section === 'points') { out.text.points.push(pointOf(own, line)); return; }
    if (!whole) wrong('there is nothing after the dash', line);
    if (section === 'links') { const m = LINK.exec(whole) ?? wrong('a link is written relies-on D-5, replaces D-2, conflicts-with D-9 or carried-out-by #12', line); out.text.links.push({ type: m[1], to: m[2] } as DecisionLink); }
    else if (section !== 'changed') (out.text[section] ??= []).push(whole);
  };
  function pointOf(own: string[], line: number): FilePoint {
    const [, id, first] = /^(?:\(([1-9]\d{0,8})\)(?:\s+|$))?(.*)$/s.exec(own[0])!, text = [id ? first : first.replace(/^\\(\\*\(\d+\)(?:\s|$))/, '$1')], why: string[] = [], sources: DecisionSource[] = [];
    let field: 'text' | 'why' | 'source' = 'text';
    own.slice(1).forEach((l, i) => {
      const m = FIELD.exec(l), plain = m ? m[2] : l.replace(ESCAPED_FIELD, '$1$2');
      if (m) { field = /^why/i.test(m[1]) ? 'why' : 'source'; if (field === 'why' && why.length) wrong('this point has two reasons: write them as one', line + 1 + i); }
      if (field === 'source') { if (plain.trim()) sources.push(...sourcesOf(plain.trim(), line + 1 + i)); }
      else (field === 'why' ? why : text).push(plain);
    });
    const said = text.join('\n').trim(), reason = why.join('\n').trim();
    if (!said) wrong('this point says nothing', line);
    for (const t of [said, reason]) if (/^<.*>$/.test(t) && TEMPLATE.includes(t)) wrong('this point still has the words of the empty draft', line);
    return { ...(id ? { id: Number(id) } : {}), text: said, ...(reason ? { why: reason } : {}), sources };
  }
  function sourcesOf(text: string, line: number): DecisionSource[] {
    const found: DecisionSource[] = [];
    for (SOURCE.lastIndex = 0; SOURCE.lastIndex < text.length;) {
      const m = SOURCE.exec(text) ?? wrong('a source is a session and a turn in it, such as d49ef98a t30; several go with commas between them', line);
      found.push(m[1] ? { note: JSON.parse(m[1]) } : m[2] ? { proposal: Number(m[2]) } : { session: m[3], turn: Number(m[4]) });
    }
    return found;
  }

  for (; at < lines.length; at++) {
    const line = lines[at], head = /^##\s+(.*?)\s*$/.exec(line)?.[1], start = /^[-*]\s+(.*)$/.exec(line);
    if (head !== undefined) {
      close();
      section = Object.hasOwn(HEADS, head.toLowerCase()) ? HEADS[head.toLowerCase() as keyof typeof HEADS] : wrong(`there is no part called ${head}, only Turned down, Also known as, Links and What changed since`);
    } else if (section === 'changed') free.push(line.replace(/^\\(\\*#)/, '$1'));
    else if (/^#\s/.test(line)) { if (out.text.title) wrong('one file holds one decision, with one question'); out.text.title = line.slice(1).trim(); }
    else if (start && out.text.title) { close(); item = { line: at, lines: [start[1]] }; }
    else if (!line.trim() || (item && /^\s/.test(line))) item?.lines.push(line.replace(/^(?:\t| {1,2})/, ''));
    else wrong(out.text.title ? 'this line has no place. A point starts with "- ", and what belongs to it is indented by two spaces' : 'first comes the question, after "# "');
  }
  close();
  const { title, points } = out.text, changed = free.join('\n').trim();
  if (!title || TEMPLATE.includes(`# ${title}\n`)) throw new Error('The question this answers is missing: write it after "# ".');
  if (!points.length) throw new Error('It decides nothing yet: write each point after "- ".');
  if (changed) out.changed = changed;
  return out;
}
