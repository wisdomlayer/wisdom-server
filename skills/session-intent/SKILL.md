---
name: session-intent
description: Draft the intent of a recorded Wisdom session in the team's fixed format (Goal, What happened, Decisions, Outcome, Left open, each step citing its turns), show it to the session's owner, and send it to the Wisdom server only once they approve. Use when the owner asks to write, update or fix a session's intent or "preamble", when Wisdom suggests an intent because a session grew long, or before pushing a long session with wisdom server.
---

# Session intent

A session's intent is the first thing a teammate or an agent reads about it: what the session was for and what happened in it, organized, like a compaction summary written for someone else. Anyone may draft it, you included; only the session's owner decides that it is the intent. It is shown simply as "Intent", with no drafter named, so it must hold up as the owner's own account.

## 1. Which session

The one the owner names. "This session" means the one you are in: run `wisdom glance latest` and check that its turns are this conversation's before using its ID. If unsure, ask.

## 2. Read it from the record, not from memory

```sh
wisdom glance <session>                  # every turn: the request, the start of the reply, files changed
wisdom open t7 --capture <session>       # one turn, whole, when glance is not enough
```

Open the turns where something was decided, failed, or finished: the outcome and the reasons are there, not in the requests. Your own memory of the conversation may be compacted or wrong; the record is what the intent cites.

## 3. Write it in exactly this format

```
## Goal
<What the session set out to do, in one or two sentences.>

## What happened
1. <A step, in the order it happened> (t1).
2. <Several turns doing one thing are one step> (t2–t5).

## Decisions
- <A choice that was made, and why> (t3).

## Outcome
<Where it stands: done or not, commits by short hash, what is not committed, tests only if a recorded run shows them.>

## Left open
- <Something deliberately left for later.>
```

The server refuses anything else, so keep to it:

- The headings are exactly these five, `## ` each, in this order, once each. **Goal** and **Outcome** are always there. Leave out a section that has nothing to say; never leave one empty.
- Every item under **What happened** and **Decisions** is a list item that cites the turns it rests on: `(t4)`, `(t2–t5)`, `(t2, t6)`. Every turn cited anywhere must exist in the session's latest pushed version.
- At most 8000 characters. A long session still gets a short intent: group turns into steps, aim for under ten steps.

How to write it:

- Past tense, plain words, facts from the record. No praise, no "successfully", no guesses about what someone meant.
- **Decisions** are real choices with their reason, not every action.
- Failures and things that didn't work belong in **What happened** or **Outcome**. **Left open** is only what was deliberately put off.
- Name files, commands and commits as they appear in the record.

## 4. Show the owner, and wait

Show the whole draft and ask whether to send it. Change it as they say. Never send an intent the owner has not approved in words; a draft you were asked to write is still only a draft.

## 5. Send it

The intent is checked against the session as it is on the server. If the session is not pushed yet, or the draft cites turns newer than the pushed version, it needs a push first (the owner's choice too):

```sh
wisdom server push <session>
```

Then save the approved text to a file and send it:

```sh
wisdom server intent <session> --file <path>     # or --file - to read it from stdin
wisdom server intent <session>                   # print the current intent
wisdom server intent <session> --clear           # remove it: empty means none
```

If the server refuses it, its message says what to fix (a missing section, an item with no turn, a turn that does not exist). Fix only that. If the fix changes what the intent says, show the owner again.
