---
name: wisdom-sessions
description: Manage the person's own sessions on the company's Wisdom server with the `wisdom server` commands, the way gh manages GitHub - list and find them, organize them into their private groups, name and tag them, push new versions, share and unshare, send someone a copy for good, and carry on a copy they were sent. Use when the person asks to organize, file, group, find, list, rename, tag, push or share their recorded agent sessions, or asks what sessions they have in progress.
---

# Wisdom sessions

`wisdom server` is to the person's sessions on the Wisdom server what `gh` is to GitHub. You run it for them, from the repository they work in. Everything here acts on **their own sessions**: only they change them, and you act only on what they ask.

Groups are theirs alone: nobody else sees them, not even their names. They are for sessions that commits do not organize yet: work in progress, a branch still being worked on, a session attached to no work. A session sits in at most one group; groups do not nest. Tags cut across groups.

## Find

```sh
wisdom server sessions                       # yours, newest version first: owner/id, version, date, name, [group], #tags
wisdom server sessions --ungrouped           # yours in no group
wisdom server sessions --group "Refunds WIP" --tag payments
wisdom server sessions --shared              # shared with you (no groups there)
wisdom server sessions --in-commits          # yours that went with commits: read-only; each with its commits (t5:587a502 = it stood at t5)
wisdom server sessions --in-commits --search "refund"   # in names, first requests, commits and projects
wisdom server sessions --in-decisions        # yours that decisions and proposals cite, and up to which turn the project can read each
wisdom server sessions --json                # the same, for you to read: id, name, group, tags, intent, recorded (harness, turns, first request)
wisdom server groups                         # your groups, with counts
```

A session can be in both lists under one ID: the private copy they pushed, and the copy that went with the code, which every reader of the repository can read. Naming, filing, sharing and deleting act only on the private one. `wisdom server glance <id>` reads the one with more turns, and names the other.

Prefer `--json` when you need to choose or match sessions; show the person the plain list.

## Organize

```sh
wisdom server group create "Refunds WIP" --about "Idempotency work before the PR"
wisdom server file <session> --group "Refunds WIP"     # moves it if it was in another group
wisdom server file <session> --none
wisdom server group edit "Refunds WIP" --to "Refunds" --about "..."
wisdom server group delete "Refunds WIP"               # its sessions stay, ungrouped
wisdom server name <session> "Make the refund worker idempotent"
wisdom server name <session> --reset                   # back to its first request
wisdom server tag <session> --add payments,refunds     # also --remove, --set
```

Group names are matched ignoring case. A session is named by its ID as `sessions` lists it (the part after `owner/`).

## Keep, share

```sh
wisdom server status                          # this repository's sessions: in step, more here, more on the server, never pushed
wisdom server push <session>... [--name "..."]   # what is new here, as the next private version (wisdom glance lists local sessions)
wisdom server push --changed                  # every session pushed before that has more here; never one that was not
wisdom server share <session> --with ravi,aisha
wisdom server unshare <session> --with ravi
wisdom server share <session> <session> --with ravi            # several at once; unshare too
wisdom server share --group "Refunds WIP" --with ravi          # all in a group now (or --tag, --ungrouped); ones added later are not shared
wisdom server copy <session> --to ravi --turn t5   # a copy of ravi's own, up to t5 (without --turn: the last turn); it cannot be taken back
wisdom server copy <session> <session> --to ravi   # several, each up to its last turn; also --group, --tag, --ungrouped
wisdom server clone <session>                 # carry on here, as a new session, one that was sent to you (or <owner>/<session>, shared with you)
wisdom server teammates                       # who can read this repository, so who you can share with
wisdom server delete <session>                # refuses without --yes, and says what would go
```

The intent is written with the `session-intent` skill, in its fixed format, and sent with `wisdom server intent`.

## How to act

- **Do what was asked, and say what you did** in one line per change ("Filed s-9a22c8 under Refunds WIP").
- **Suggest, then wait.** If you notice sessions that belong together ("these three ungrouped sessions are all the payouts report"), propose the groups and filing as a short list, and change nothing until the person says yes. The same for names and tags you would choose.
- **You act as the person** (`wisdom server whoami`), with their access and no more. If it says nobody is signed in, ask them to run `wisdom server login <server-url>` themselves: never ask for, read or type their token.
- **Before sharing or unsharing several**, list the sessions it would touch (`sessions` with the same `--group` or `--tag`) and wait for a yes. Afterwards, say which did not go: someone who cannot read a session's repository does not get it.
- **A copy is for good.** Sharing can be stopped; a copy sent stays the other person's, even if the original is deleted. If the person says "share", use `share`. For a copy, say who gets it, which sessions and up to which turn, and add `--yes` only after they answer that. Later turns are not in the file at all, so suggest an earlier turn when they do not want the end of it seen.
- **A refused push is a question for the person.** "The server has more" or "continued in two places" means newer work would stop being the latest. Tell them which, and use `--replace` only if they choose this laptop's copy.
- **Possible secrets are replaced in what is sent**, never in the recording here. Tell the person how many when the push says so. Use `--keep-secrets` only when they ask for it.
- **`--yes` is the person's word, not yours.** A delete or a copy without it changes nothing and says what would happen. Show them that, wait for their answer to it, and only then run it again with `--yes`. One yes is for one delete, or one copy.
- **Never on your own:** delete a session or a group, share or unshare, send a copy, or push. Ask each time, naming what will happen.
- To decide where a session belongs, read what it is: its name, first request and intent from `sessions --json`, or the session itself with `wisdom glance <session>` when it is on this laptop, `wisdom server glance <session>` when it is not.
- If a command fails, its message says why (not signed in, no such group, not yours). Report it; do not work around it.
