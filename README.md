# Wisdom Server

A server your company runs itself, for the work your team does with coding agents: people's recorded sessions, the commits and pull requests they made, and the decisions behind them. It builds on [Wisdom](https://www.npmjs.com/package/@wisdomlayer/wisdom), which records the sessions on each person's machine.

Wisdom Server runs no model and sends nothing to us. Who can read a repository's sessions follows who can read it on GitHub.

## How it works

<p align="center">
  <img src="docs/assets/how-it-works.png" alt="On each laptop, Claude Code, Codex CLI and Pi send events to Wisdom's local daemon, which saves them in the project's .wisdom/ folder. At each commit, a record in the repository's .git links each change to the step that made it. On git push, the code goes to GitHub as before, and the sessions and commit records go to the Wisdom server on your company's own machine, with possible secrets redacted. GitHub tells the server who may read them. If the server is down, agents, commits and git push go on without it." width="900">
</p>

**On each laptop, Wisdom works by itself.** The agent's own hooks send each event to a small daemon on that machine, which saves the session in the project's `.wisdom/` folder. When you commit, Wisdom keeps a record in your repository's `.git` that links each change to the step that made it. None of this needs the server.

**The server is where the team's copy lives.** When you `git push`, your code goes to GitHub as before, and the commit records and the sessions behind them go to your server. Teammates and their agents read them there, in the dashboard or with `wisdom server …`, and the team's decisions are kept beside them.

### Where the data lives

| What | Where |
| --- | --- |
| Your code | Your repository and GitHub, as before. The server asks GitHub for read access only, and keeps no copy of the repository |
| Every session, in full | The `.wisdom/` folder on the laptop that recorded it. Git ignores it |
| Sessions behind pushed commits, and their commit records | A copy on your server |
| Any other session | Only on the laptop, unless its owner sends it with `wisdom server push`. It is then private to them until they share it |
| The team's decisions | Your server |
| Backups | The disk or network folder you choose |

Sessions contain pieces of your code, so the server's copy deserves the same care as the code. Possible secrets are redacted before anything is sent; the check finds known shapes only.

### If the server is down

| You | What happens |
| --- | --- |
| Work with an agent | Nothing changes. The agent never talks to the server to be recorded |
| Commit | Nothing changes. The record is kept in your `.git` |
| Run `git push` | Your code is pushed. Wisdom says what it could not send. Once the server is back, send it with `wisdom team push` on the same branch, or push that branch again |
| Read your own sessions | Works, from your laptop |
| Read a teammate's | Works for those already brought to your laptop. The rest wait for the server |

Send what was missed before the branch is squash-merged or deleted: after that, a later push does not pick it up.

Two things can make you wait. A push sends the sessions before it finishes, so a long one takes a little longer, and a server that is reachable but stuck can hold it up for minutes. If that happens, press Ctrl+C and run `git push --no-verify`, which skips Wisdom and any other push hook; once the server answers again, run `wisdom team push` on the same branch. And the [CI check](server/SETUP.md#7-ci) needs the server: a pull request waits for it only if you make that check required on GitHub.

### In a project that already exists

You can add Wisdom Server to a project of any age. Your code and its history stay as they are, and recording starts when each person runs `wisdom connect`. Nothing is filled in for the time before that:

- **Commits from before** have no record and no sessions behind them.
- **Agent sessions from before** are not brought in. An older session is picked up only if you resume it. If you already used open-source Wisdom, what it recorded is still on your laptop, and you can send it with `wisdom server push`.
- **Decisions** start empty. Wisdom does not work them out from your code or its history.

You can still bring in what the team has decided. Nothing does it for you, but your coding agent can do most of it, with the `wisdom-decisions` skill that `wisdom server setup` installs. Ask it to read your `AGENTS.md`, wiki or design notes and bring the rules in as decisions. It writes them in one file for you to check. An Admin sends that file with `wisdom server decision import <file>`, and nothing in it holds until whoever owns its folders approves it.

### To stop

Run `wisdom disconnect` in a repository. Your code, its history and your recordings stay as they are.

## Run the server

One Linux machine with Docker is enough: [server/SETUP.md](server/SETUP.md) goes through it.

## On each laptop

This adds the `wisdom server …` commands to Wisdom.

You need Node 24 or newer.

```sh
npm install -g @wisdomlayer/wisdom@0.14.2 @wisdomlayer/server@0.2.0
wisdom server login <your server's address>
wisdom connect               # in each repository: records the coding agents started there
wisdom server setup          # in each repository
```

To update, do the first line again with the new versions. If that brings a new Wisdom too, first run `wisdom daemon stop` in each project: on Windows npm fails with `EBUSY` while it runs. `wisdom doctor` says whether everything is in place, and `wisdom server --help` lists the commands.

Update the server before the laptops: new commands need a new server. Until 0.1.0 this package was `@wisdomlayer/enterprise`: remove that one first, with `npm uninstall -g @wisdomlayer/enterprise`.

## Working on the code

You need Node 24. Wisdom does not have to be set up.

```sh
npm ci && npm ci --prefix server
npm test
```

## Taking part

Wisdom Server is open source, but we are not taking code from others for now. Fork it and change it as you like. What helps us most is hearing what your team needs and what gets in its way: open an [issue](https://github.com/wisdomlayer/wisdom-server/issues). Leave recorded sessions and anything private out of it.

Found a security problem? See [SECURITY.md](https://github.com/wisdomlayer/wisdom-server/blob/main/SECURITY.md).

## Licence

The server and its dashboard (`server/`) are under the GNU AGPL, version 3. Everything else, which is what laptops install, is under the Apache License 2.0. `NOTICE` names the authors.
