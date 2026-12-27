# Signing in with GitHub

People sign in to the Wisdom server with their GitHub account, and read a repository's sessions only while they can read that repository on GitHub. The server asks again about every 10 minutes. It needs a GitHub App that your company registers and owns. Someone who can manage the organization's GitHub Apps does steps 1 and 2.

## 1. Register the App

On GitHub: your organization → Settings → Developer settings → GitHub Apps → New GitHub App.

| Field | Value |
|---|---|
| Name | Anything, such as `Acme Wisdom` |
| Homepage URL | Your Wisdom server's address, such as `https://wisdom.acme.com` |
| Callback URL | The same address followed by `/v1/sign-in/host/back` |
| Request user authorization during installation | Off |
| Webhook, Active | On, if GitHub can reach your server (see [Live updates](#live-updates)); otherwise off |
| Webhook URL | The server's address followed by `/v1/host/events` |
| Webhook secret | A long random text, such as what `openssl rand -hex 32` prints |
| Repository permissions | Metadata, Contents, Pull requests, Checks, Commit statuses: each read-only |
| Organization permissions | Members: read-only |
| Subscribe to events | Push, Pull request, Create, Delete, Check run, Status, Repository |
| Where it can be installed | Only on this account |

The server uses Metadata and Members to see who can read a repository, Contents to show commits and to read `wisdom-team.yaml` when an Admin connects the repository, Pull requests to show those, and Checks and Commit statuses to show whether CI is running, passed or failed. Without Members, GitHub leaves out everyone who reads a repository through the organization, its owners included, and they are shut out. Without Checks and Commit statuses everything else still works. It asks for no write permission, and stores none of the code.

Then, on the App's page, note the **Client ID**, generate a **client secret**, and generate a **private key** (it downloads a `.pem` file). Keep the last two secret: never put them in a repository or a chat.

## 2. Install it

On the App's page: Install App → your organization → Only select repositories → the ones that use Wisdom. You can add more later.

## 3. Tell the server

With the Docker setup in [SETUP.md](SETUP.md), its step 3 covers this: settings in `.env`, secrets as files. Otherwise:

| Setting | Value |
|---|---|
| `WISDOM_PUBLIC_URL` | The server's address, as in the callback URL |
| `WISDOM_GITHUB_OWNER` | The organization's name on GitHub |
| `WISDOM_GITHUB_CLIENT_ID` | The Client ID |
| `WISDOM_GITHUB_CLIENT_SECRET_FILE` | A file holding the client secret |
| `WISDOM_GITHUB_PRIVATE_KEY_FILE` | The `.pem` file |
| `WISDOM_GITHUB_WEBHOOK_SECRET_FILE` | A file holding the webhook secret, if the webhook is on |
| `WISDOM_GITHUB_URL` | Only for GitHub Enterprise Server: its address |

The server has to be reached over HTTPS, except when trying it on one machine (`http://127.0.0.1:8787`).

Check the setup, on the server's machine, in the setup folder:

```sh
docker compose exec wisdom wisdom-admin github
```

It lists each repository the App sees, how many people can read it, whether it has a `wisdom-team.yaml`, and whether the App may read pull requests and checks.

## 4. The first Admin

```sh
docker compose exec wisdom wisdom-admin add asha --admin --github asha-dev
```

They open the server's address, sign in with GitHub, and on the Team page connect the repositories and add people. Everyone then runs `wisdom server login <server address>` once on their laptop.

Someone who already had a token signs in with it once more and chooses **Connect GitHub**. Only they can do that; nobody can do it for them.

## Live updates

Open pages show a push, a pull request, a merge or a check within seconds.

- **With the webhook**, GitHub calls the server when something happens. After setting it up, the App's page on GitHub lists each call under Advanced → Recent Deliveries, with the server's answer (200 is right).
- **Without it** (a server on one laptop, or inside a private network), the server asks GitHub about every 10 seconds instead, only for the projects someone has open on their screen. With more than 10 projects open at once it asks each a little less often, to stay within GitHub's hourly limit.

With the webhook on, the server still asks every two minutes, in case a call was lost. If calls stop arriving, it goes back to asking every 10 seconds by itself.

A proxy in front of the server must not hold back answers. The `Caddyfile` here does not; in nginx, `proxy_buffering off` for `/v1/live`, and `proxy_read_timeout` above 25 seconds.

## If GitHub cannot be reached

Its last answer holds for 30 minutes. After that, people can still read their own sessions, but not a repository's, until GitHub answers again.
