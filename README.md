# Wisdom Server

A server your company runs itself, for the work your team does with coding agents: people's recorded sessions, the commits and pull requests they made, and the decisions behind them. It builds on [Wisdom](https://www.npmjs.com/package/@wisdomlayer/wisdom), which records the sessions on each person's machine.

Wisdom Server runs no model and sends nothing to us. Who can read a repository's sessions follows who can read it on GitHub.

## Run the server

One Linux machine with Docker is enough: [server/SETUP.md](server/SETUP.md) goes through it.

## On each laptop

This adds the `wisdom server …` commands to Wisdom.

You need Node 24 or newer, and the file `wisdomlayer-enterprise-0.1.0.tgz` from the release's setup folder. It is not on npm.

```sh
npm install -g @wisdomlayer/wisdom@0.13.0 ./wisdomlayer-enterprise-0.1.0.tgz
wisdom server login <your server's address>
wisdom connect               # in each repository: records the coding agents started there
wisdom server setup          # in each repository
```

To update, do the first line again with the new version. If that brings a new Wisdom too, first run `wisdom daemon stop` in each project: on Windows npm fails with `EBUSY` while it runs. If Wisdom stays as it is, leave it out and install only the `.tgz`. `wisdom doctor` says whether everything is in place, and `wisdom server --help` lists the commands.

Update the server before the laptops: new commands need a new server. `wisdom-enterprise` was the earlier name of `wisdom server`; it only says so now.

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
