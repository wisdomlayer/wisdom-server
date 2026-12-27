// A commit is a checkpoint: each session behind it has a last point, the last
// turn begun when the commit was made. Everything in that session up to it is the commit's history,
// so a reader starts there and reads back; no turn is picked out as "the one that made it".

import type { RecordedSession } from './wisdom-formats.d.ts';

const turnOf = (position: string) => Number(/^t(\d+)/.exec(position)?.[1]) || undefined;

/**
 * A session's last point in one record. Wisdom 0.11 writes `turns: [1, last]`; earlier versions
 * wrote a window `[from, to]` whose end is the same point. A record with no `turns` falls back to
 * the latest turn it cites. Undefined when neither says.
 */
export function lastPoint(session: Partial<RecordedSession> | undefined): number | undefined {
  const end = Array.isArray(session?.turns) ? Number(session.turns[1]) : NaN;
  if (Number.isInteger(end) && end > 0) return end;
  const cited = (Array.isArray(session?.positions) ? session.positions : []).map(turnOf).filter(Boolean) as number[];
  return cited.length ? Math.max(...cited) : undefined;
}
