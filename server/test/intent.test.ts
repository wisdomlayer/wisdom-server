import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkIntent } from '../src/intent.ts';

const FULL = `## Goal
Stop the refund worker paying twice when it crashes between "sent" and "marked done".

## What happened
1. Found where a retry could resend a refund (t1).
2. Added an idempotency key per refund, saved before the provider call (t2–t3).
3. Handled the provider timing out after accepting (t4).

## Decisions
- Key saved before the call, not after: a crash after sending must still find it (t2).

## Outcome
Done. Commit b19f0c3 carries t1–t3; t4 is not committed yet.

## Left open
- Old refunds have no key; backfill not done.`;

const fails = (text, turns, message) => assert.throws(() => checkIntent(text, turns), { message });

test('the full format passes, tidied', () => {
  assert.equal(checkIntent(FULL.replace(/\n/g, '\r\n') + '  \n\n', 4), FULL);
});

test('only Goal and Outcome are required; a short session needs no list', () => {
  assert.ok(checkIntent('## Goal\nRename the flag.\n\n## Outcome\nRenamed in t1.', 1));
  fails('## Goal\nRename the flag.', 1, /"## Outcome" is required/);
  fails('## Outcome\nDone.', 1, /"## Goal" is required/);
});

test('the sections are fixed, once each, in order', () => {
  fails('Some words first\n## Goal\nx\n## Outcome\ny', 1, /starts with "## Goal"/);
  fails('## Goal\nx\n## Summary\ny\n## Outcome\nz', 1, /"## Summary" is not a section/);
  fails('## Goal\nx\n### Outcome\ny', 1, /"### Outcome" is not a section/);
  fails('## Outcome\ny\n## Goal\nx', 1, /"## Goal" comes before "## Outcome"/);
  fails('## Goal\nx\n## Goal\nx\n## Outcome\ny', 1, /appears twice/);
  fails('## Goal\nx\n## Left open\n\n## Outcome\ny', 1, /comes before/);
  fails('## Goal\nx\n## Outcome\ny\n## Left open\n', 1, /"## Left open" is empty/);
});

test('what happened and decisions are lists whose every item cites its turns', () => {
  fails('## Goal\nx\n## What happened\nWe fixed it.\n## Outcome\ny', 2, /is a list/);
  fails('## Goal\nx\n## What happened\n1. Fixed it (t1).\n2. Tested it.\n## Outcome\ny', 2, /cites no turn: "2. Tested it."/);
  fails('## Goal\nx\n## Decisions\n- Chose the queue.\n## Outcome\ny', 2, /Under "## Decisions"/);
  assert.ok(checkIntent('## Goal\nx\n## What happened\n- Fixed it (t1, t2).\n* Tested it (t2-3).\n## Outcome\ny', 3));
});

test('every turn cited must exist in the session', () => {
  fails(FULL, 3, /cites t4, but the session has 3 turns/);
  fails('## Goal\nx\n## What happened\n1. Began (t0).\n## Outcome\ny', 3, /cites t0/);
  fails('## Goal\nx\n## What happened\n1. All of it (t1–t9).\n## Outcome\ny', 3, /cites t9/);
});

test('an intent has a length limit', () => {
  fails('## Goal\n' + 'x'.repeat(8000) + '\n## Outcome\ny', 1, /at most 8000 characters/);
});
