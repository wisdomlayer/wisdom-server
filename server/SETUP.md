# Setting up the Wisdom server

For whoever runs your company's server. It takes one Linux machine with Docker, an address such as `wisdom.acme.com`, and a second disk or network folder for backups. Everything stays on that machine: people's recorded sessions, which contain code, and the team's records.

You need one folder, the setup folder. It comes with each [release](https://github.com/wisdomlayer/wisdom-server/releases); or make it from the source, with Node 24 and Docker: `npm ci && npm ci --prefix server && npm run deliver`. It holds this guide, the licence (`LICENSE`: the GNU AGPL, version 3), the server's image (`wisdom-server-….tar`), its settings, and the file for everyone's laptop (`wisdomlayer-enterprise-….tgz`). Put it on the machine and run the commands in it. `sha256sum -c SHA256SUMS` says whether it arrived whole.

## 1. The machine

- 2 CPUs and 4 GB of memory are a comfortable start for a small team. Turn on disk encryption for the data and the backups.
- Point the address at the machine, and open ports 80 and 443. Caddy, which comes with this setup, then gets an HTTPS certificate and renews it by itself.
- **If the address is only known inside your network,** Caddy cannot get one. Put your company's certificate in `secrets/certificate.pem` and its key in `secrets/certificate-key.pem`, and take the `#` off the `tls` line in `Caddyfile`.

## 2. Settings

```sh
cp settings.env.example .env
```

`WISDOM_IMAGE` is filled in already. Fill in the address (`WISDOM_DOMAIN`) and where backups go (`WISDOM_BACKUPS`). The server runs as user 1000 and has to be able to write there:

```sh
sudo mkdir -p /mnt/backups/wisdom && sudo chown 1000 /mnt/backups/wisdom && sudo chmod 700 /mnt/backups/wisdom
```

## 3. Signing in with GitHub

Follow steps 1 and 2 of [GITHUB.md](GITHUB.md) to register the GitHub App, and put the owner and the Client ID in `.env`. The secrets are files:

| File | What |
|---|---|
| `secrets/client-secret` | The App's client secret |
| `secrets/private-key.pem` | The App's private key |
| `secrets/webhook-secret` | The webhook secret, if `WISDOM_GITHUB_WEBHOOK=on` |

```sh
sudo chown -R 1000 secrets && sudo chmod -R go= secrets
```

Without GitHub, leave those settings empty: an Admin then gives each person a token and a list of repositories.

## 4. Start it

```sh
docker load -i wisdom-server-*.tar                                               # the image, from its file
docker compose up -d
docker compose exec wisdom wisdom-admin github                                  # is the App set up right?
docker compose exec wisdom wisdom-admin add asha --admin --github asha-dev       # the first Admin
```

Without GitHub, the last line is `… add asha --admin --repos '*'`, and prints a token once.

Asha opens `https://wisdom.acme.com`, signs in, and on the Team page connects the repositories and adds people. If something is wrong, `docker compose logs` says what. An Admin sees which requests of people already signed in were refused or failed with `wisdom server failures`: who, when and on what, never the content. Those lines are kept for 30 days and are in no backup.

## 5. The repositories

In each repository, one person who maintains it does this once. They install Wisdom as in step 6, run `wisdom connect` in the repository and say that they maintain it: that writes `wisdom-team.yaml`. Then they add these two lines to it (replacing a `store:` line already there), and commit it to the main branch:

```yaml
store: wisdom-server
server: https://wisdom.acme.com
```

## 6. Everyone's laptop

This package is not on npm. Its file, `wisdomlayer-enterprise-<version>.tgz`, is in the setup folder; put it where your team can get it. Then each person:

```sh
npm install -g @wisdomlayer/wisdom@0.13.0 ./wisdomlayer-enterprise-0.1.0.tgz
wisdom server login https://wisdom.acme.com
wisdom connect               # in each repository: records the coding agents started there
wisdom server setup          # in each repository
wisdom doctor                # says whether everything is in place
```

Install the coding agents (Claude Code, Codex) before `wisdom connect`, or run it again after: without it nothing is recorded. If your repository already has a skill with the name of one of ours, `setup` leaves yours as it is and says so.

With your company's own certificate, Node has to know it too: set `NODE_EXTRA_CA_CERTS` to your company's root certificate file.

## 7. CI

When GitHub merges a pull request by squash or rebase, it makes new commits. A CI job links them to the sessions behind the original ones. It needs a token of its own, which an Admin who can read the repository makes on the Team page, or with `wisdom server ci token`. Keep it as the repository's secret `WISDOM_SERVER_TOKEN`.

The token reads that repository's team data and adds links, nothing else. It works only while the Admin who made it can read the repository, and stops when they are removed from the team.

Put the package's file in the repository, as `.github/wisdom-enterprise.tgz`, and add `.github/workflows/wisdom.yml`. If `wisdom connect` already made a file there that calls Wisdom's shared workflow, replace it: that one does not know about your server. GitHub's machines have to be able to reach the server; if they cannot, use a runner inside your network.

```yaml
name: wisdom
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
  pull-requests: read
  checks: write
jobs:
  wisdom:
    # A pull request from a fork gets no secrets, so it is not checked.
    if: github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm install -g @wisdomlayer/wisdom@0.13.0 ./.github/wisdom-enterprise.tgz
      # The server's token goes to these two steps only, never to what installs.
      - if: github.event_name == 'pull_request'
        run: wisdom team check --range "origin/${{ github.base_ref }}..HEAD"
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          WISDOM_SERVER_TOKEN: ${{ secrets.WISDOM_SERVER_TOKEN }}
      - if: github.event_name == 'push'
        run: wisdom team relink --range "${{ github.event.before }}..${{ github.sha }}"
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          WISDOM_SERVER_TOKEN: ${{ secrets.WISDOM_SERVER_TOKEN }}
```

## Backups

The server makes one every day while people work, and keeps each for 14 days (`WISDOM_BACKUP_DAYS`). Each is complete, but only what is new takes up space. The Team page tells Admins when the last one was made, or that one failed.

- **They hold everything,** private sessions included. Whoever can read the folder can read those, so guard it like the server.
- **Deleted work stays in them until they expire.** A session someone deletes is gone from the server, but is in its backups for up to 14 more days. Tell your team.
- They do not hold `.env` or `secrets/`. Keep copies of those somewhere safe.

```sh
docker compose exec wisdom wisdom-admin backup     # one more, now
docker compose exec wisdom wisdom-admin backups    # which there are
docker compose exec wisdom wisdom-admin check      # is everything on the server whole?
```

**Try a restore now, and every few months.** This one touches nothing, and checks every file:

```sh
docker compose run --rm wisdom wisdom-admin restore latest --into /tmp/try
```

### Restoring

On a new machine, do steps 1 to 3 first. Then, there or on the old one:

1. `docker compose down` stops the server.
2. In `.env`, give `WISDOM_DATA_VOLUME` a new name, such as `wisdom-data-2`. The old data stays where it was.
3. `docker compose run --rm wisdom wisdom-admin restore latest --into /data`. Instead of `latest` it takes any name `backups` lists.
4. If someone was removed from the team since that backup, they are on it again. Remove them before anyone can reach the server: `docker compose run --rm wisdom wisdom-admin remove ravi --to priya` (priya owns ravi's sessions from then on).
5. `docker compose up -d`

The server is then as it was at that moment, and everyone signs in again. Go through what else was undone since:

- Without GitHub, tokens replaced since work again: make new ones.
- CI tokens ended since work again, and shares stopped since are back.
- Sessions deleted since are back. Ask people to delete theirs again.

## Updating

```sh
docker compose exec wisdom wisdom-admin backup
# take the old .tar away, put the new folder's files in place, keeping .env, secrets/ and your Caddyfile,
# and set WISDOM_IMAGE in .env to the new version, as in the new settings.env.example
docker load -i wisdom-server-*.tar
docker compose up -d
```
