---
name: pr-intent
description: Draft the intent of a pull request from every recorded session behind its commits, in the team's fixed format (Goal, What happened, Decisions, Outcome, Left open, each step citing a session and its turns like [t2–t8 74387cab]), show it to the PR's author or a reviewer, and send it to the Wisdom server only once they approve. Use when someone asks to write, update or fix a PR's intent, "PR guide" or "PR summary for review", or before asking for a review of a pull request with agent work.
---

# PR intent

A pull request's intent is the reviewed account of the whole PR: what it was for and what happened, across every commit and every session behind them. Reviewers read it with the PR; later, anyone auditing the code reads it first and follows its citations only to go deeper. Anyone may draft it, you included. Only the PR's author or one of its reviewers decides that it is the intent, and the server refuses anyone else.

## 1. Which pull request

The one the person names, by number. In a repository in Wisdom team mode the project is the one you are in; otherwise add `--repo <owner>/<name>`. If unsure which PR, ask.

## 2. Read the sessions behind it, from the record

```sh
wisdom server pull 12                              # its commits, files, and the sessions behind them, each with its last point
wisdom server glance 74387cab                      # a session: every turn, short
wisdom server open t5 --capture 74387cab           # one turn, whole
```

A commit is a checkpoint: each session behind the PR counts from its first turn up to its **last point**, the last turn begun when its latest commit in the PR was made. Everything up to there is the PR's history: the discussion before "go ahead" matters as much as the turns that changed code, often more. Nothing after the last point is part of the PR.

Read each session's turns from t1 to its last point. Open the turns where something was decided, failed, or finished. Your memory of a conversation may be compacted or wrong; the record is what the intent cites.

## 3. Write it in exactly this format

```
## Goal
<What the pull request set out to do, in one or two sentences.>

## What happened
1. <A step, in the order it happened> [t1–t6 74387cab].
2. <A step from another session> [t2–t3 9f00aa12].

## Decisions
- <A choice that was made, and why> [t4 74387cab].

## Outcome
<Where it stands: what the PR does, its commits by short hash, what it leaves out, tests only if a recorded run shows them.>

## Left open
- <Something deliberately left for later.>
```

The server refuses anything else, so keep to it:

- The headings are exactly these five, `## ` each, in this order, once each. **Goal** and **Outcome** are always there. Leave out a section that has nothing to say; never leave one empty.
- Every item under **What happened** and **Decisions** is a list item that cites at least one session range in square brackets: a turn or a range, a space, then the start of the session's id. `[t4 74387cab]`, `[t2–t8 74387cab]`. Use 8 characters of the id, more if two sessions start alike.
- A turn is never written without its session (`(t4)` or "in t4" is refused): a PR has several sessions, so a bare turn could be anyone's.
- Each session cited must be behind the PR and pushed, and no range may go past that session's last point in the PR.
- At most 8000 characters. Group turns into steps: one step per piece of the work, not per turn; aim for under ten steps over the whole PR.

How to write it:

- It is about the PR as one piece of work, not a list of sessions. Order the steps as the work went, even across sessions.
- Past tense, plain words, facts from the record. No praise, no "successfully", no guesses about what someone meant.
- **Decisions** are real choices with their reason, especially the ones a reviewer would otherwise ask about: approaches discussed and dropped, where the work departed from the request.
- Failures belong in **What happened** or **Outcome**. **Left open** is only what was deliberately put off.
- Name files, commands and commits as they appear in the record.

## 4. Show the author or reviewer, and wait

Show the whole draft and ask whether to send it. Change it as they say. Never send an intent they have not approved in words; a draft you were asked to write is still only a draft. If the person you are working for is neither the PR's author nor a reviewer, give them the draft to pass on: the server will refuse it from them.

## 5. Send it

Save the approved text to a file and send it:

```sh
wisdom server pr-intent 12 --file <path>     # or --file - to read it from stdin
wisdom server pr-intent 12                   # print the current intent, who accepted it and at which commit
wisdom server pr-intent 12 --clear           # remove it
```

If the server refuses it, its message says what to fix (a missing section, an item with no session range, a session not behind the PR, a range past a last point). Fix only that. If the fix changes what the intent says, show them again.

A commit pushed to the PR later keeps the intent, and the PR's page says how many commits came after. When those commits change what the PR does, draft it again from step 2 and send the new one.
