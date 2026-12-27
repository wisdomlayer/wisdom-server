---
name: wisdom-team
description: See and manage who is on the company's Wisdom server with the `wisdom server` commands - list the team, add a person, change their role or repositories, connect repositories from GitHub, mark someone as leaving, remove someone and choose who owns their sessions, read the record of removals, make or end tokens for CI jobs, and look up requests that were refused or failed. Use when the person asks who is on the team, or to add, remove, promote or offboard someone in Wisdom, to connect a repository or its CI to the Wisdom server, or why something they did there did not go through.
---

# The team on the Wisdom server

You act as the person signed in (`wisdom server whoami`). Everyone can see the team; only an Admin can change it. If the server refuses, say so; do not look for another way.

```sh
wisdom server team                           # who is on it; --json to read it yourself
wisdom server team removed                   # who was removed, by whom, who owns the work now
wisdom server team add ravi --github ravi-k  # they sign in with that GitHub account; --admin; --repos <id,id> narrows
wisdom server repo                           # connected repositories; --all also lists those that could be
wisdom server repo connect acme/payments     # default: the repository you are in
wisdom server repo disconnect acme/payments  # needs --yes; nobody but owners reads its sessions, nothing is deleted
wisdom server team sign-out ravi             # needs --yes; signs them out everywhere (a lost laptop)
wisdom server team change ravi --member      # or --admin; --repos <id,id> replaces the list
wisdom server team leaving ravi              # planned departure: keeps access, is told to hand off and tidy up; --no undoes it
wisdom server team remove ravi --to priya    # needs --yes; priya owns ravi's sessions from then on
wisdom server team token ravi                # needs --yes; only for someone without a GitHub account here
wisdom server ci                             # the CI tokens there are; which ones do not work, and why
wisdom server ci token --repo acme/payments  # a new one, for that repository's jobs only
wisdom server ci end 1f2e3d4c                # needs --yes; jobs that use it fail from then on
wisdom server failures --by ravi             # Admins: what was refused or failed, the last 7 days; --since <date>, up to 30
```

On a server without GitHub (`repo` says so), `team add ravi` takes `--repos <id,id>` or `--repos all` instead of `--github`, and makes a token.

## How to act

- **Ask before every change here**, naming the person and what happens to them. `--yes` is the person's word for that one command: run it first without, show what it says, wait for their answer.
- **Removing someone:** their sessions are never deleted, they get a new owner. Run `team remove <name>` without `--to` to see how many there are and who can take them, and let the person choose. One owner per repository: `--to priya,<repo id>:diego`. The new owner can read the private ones too, and the whole team sees who took the work.
- If the departure is planned, suggest `team leaving` first, so the person can hand off their work and delete what is not needed.
- **Never read a token.** `team add`, `team token` and `ci token` put it in a file and name the file: tell the person where it is. Do not open it, print it or send it: this session may be recorded and shared.
- **A CI token** works only while the Admin who made it can read the repository, and stops when they are removed. It belongs in the repository's secrets as `WISDOM_SERVER_TOKEN`: the command that puts it there is printed, but it changes the repository's settings on GitHub, so ask before running it.
- **Something did not go through?** `failures` says when, who, on what and what kind of failure, not why in words. Nothing there means that no request of theirs was refused: it worked, never reached the server, or they were not signed in.
- **GitHub says who can read what.** You can narrow that with `--repos`, never widen it: if someone cannot read a repository, they need access on GitHub first. It is asked again about every 10 minutes.
- Check the GitHub username with the person before adding it. If `team add` says the new person can read nothing, it may be the wrong account: say so.
- On a server without GitHub, give someone only the repositories they can already read on the code host: sessions contain code.
