import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPrIntent, citations } from '../src/pr-intent.ts';

const SESSIONS = [
  { recorder: 'r1', id: '74387cab-1111', lastPoint: 8, here: true },
  { recorder: 'r1', id: '9f00aa12-2222', lastPoint: 3, here: true },
];
const FULL = `## Goal
Pay refunds once, even when the worker crashes.

## What happened
1. Talked through where a retry resends a refund, then added a key per refund [t1–t6 74387cab].
2. Used the key in the provider call [t2–t3 9f00aa12].

## Decisions
- The key is saved before the call, not after [t4 74387cab].

## Outcome
Done in two commits; the provider's timeout is handled.`;

const fails = (text, message, sessions = SESSIONS) => assert.throws(() => checkPrIntent(text, sessions), { message });

test('citations name a turn or a range, then the session', () => {
  assert.deepEqual(citations('a [t2–t8 74387cab] b [t5 9f00aa12] c [t3-t4 abcd]'), [{ from: 2, to: 8, id: '74387cab' }, { from: 5, to: 5, id: '9f00aa12' }, { from: 3, to: 4, id: 'abcd' }]);
});

test('the full format passes, tidied, with each session cited up to its last point', () => {
  assert.equal(checkPrIntent(FULL.replace(/\n/g, '\r\n') + '  \n', SESSIONS), FULL);
});

test('an item cites a session, not a bare turn', () => {
  fails(FULL.replace('[t4 74387cab]', '(t4)'), /this item cites no session range: "- The key is saved before the call, not after \(t4\)\."/);
  fails(FULL.replace('[t4 74387cab].', '[t4 74387cab], as in t2.'), /mentions t2 without its session/);
  fails(FULL.replace(' [t4 74387cab]', ''), /this item cites no session range.*\[t3 74387cab\]/);
  fails('## Goal\nx\n\n## Outcome\nDone in t3.', /mentions t3 without its session/);
});

test('only sessions behind the pull request, each named once, within its last point', () => {
  fails(FULL.replace('[t4 74387cab]', '[t4 deadbeef]'), /names no session behind this pull request. They are: 74387cab-1111, 9f00aa12-2222/);
  fails(FULL.replace('[t4 74387cab]', '[t4 7438]'), /more than one session starts with 7438 \(74380000-x, 74387cab-1111\)/, [{ ...SESSIONS[0], id: '74380000-x' }, ...SESSIONS]);
  fails(FULL, /more than one session starts with 74387cab/, [...SESSIONS, { recorder: 'r2', id: '74387cab-3333', lastPoint: 2, here: true }]);
  fails(FULL.replace('[t4 74387cab]', '[t9 74387cab]'), /goes past t8, session 74387cab's last point/);
  fails(FULL.replace('[t4 74387cab]', '[t6–t4 74387cab]'), /not a range of turns/);
  fails(FULL, /not on the server/, [SESSIONS[0], { ...SESSIONS[1], here: false }]);
});

test('the same session from two recorders is one session; with no record there is nothing to cite', () => {
  assert.ok(checkPrIntent(FULL, [...SESSIONS, { recorder: 'r2', id: '74387cab-1111', lastPoint: 8, here: false }]));
  fails(FULL, /no record of a session behind this pull request/, []);
});

test('the five sections are kept as for a session', () => {
  fails('## Goal\nx', /"## Outcome" is required/);
  fails('## Goal\nx\n## Summary\ny\n## Outcome\nz', /"## Summary" is not a section/);
});
