---
name: weeny
description: >-
  Deploy and host an app on weeny.cloud — a real Linux server for coding agents with
  HTTPS, private sharing and backups included. Start free and keep it free forever.
  Use when the user wants to deploy, host, publish, or put an app on
  the internet via weeny / weeny.cloud, or asks for a server/URL for something they built.
---

# Deploying to weeny.cloud

A real Linux server for your agent, with HTTPS, private sharing, encrypted app
configuration, logs, rollback and off-machine backups included. Root, SSH,
systemd and your own stack. Build an app, deploy it and hand the user a live URL.

Start with seven days at 4GB, then keep the same server at 1GB free forever.
No card, no automatic charge; apps and data stay. Free servers sleep after 30 idle
minutes and wake on request. Paid always-on plans start at $3/month (founding).

**Two CLIs, one job each:**
- `npx weeny-cloud …` (laptop) gets code and people TO the server: login, create, push, ssh.
- `weeny …` (on the server) operates apps: deploy, expose, env, domain, allow.
- Everything else is bare Linux — you have root. Apps are systemd units named
  `weeny-<app>`: logs are `journalctl -u weeny-<app> -f`.

Bare `npx weeny-cloud` (laptop) and bare `weeny` (server) each print where you stand and
what to type next — run them whenever you're unsure.

**Where the files live:** `./myapp` is the source folder on the user's machine.
For server-side development, `/workspace/myapp` is an optional source convention;
a laptop push does not create or update that workspace. Both deployment paths copy
source into a fresh release, selected by `/apps/myapp/current`. Change source and
redeploy rather than editing that deployed copy. Databases and uploads belong in
`/data/myapp`, supplied to the app process as `WEENY_DATA_DIR`; an SSH shell does
not automatically receive the app's environment.

Label commands for the user as **on your computer** or **on your Weeny server**.
`npx weeny-cloud ssh` opens a server shell; `exit` returns to the local terminal.
For a single server command from the local terminal, use
`npx weeny-cloud ssh "weeny inspect myapp"`. The
[deployment walkthrough](https://weeny.cloud/deploy/claude-code#where-commands-and-files-live)
shows the directory map and shell transitions.

## The loop

**1. Account + server** (on the user's machine):

```
npx weeny-cloud login        # browser approval
npx weeny-cloud create       # ~2 min; prints the ssh command
```

Keep login running and show the user the browser link and CLI code it prints.
The user approves access in their browser. Reuse the same private profile
directory for subsequent commands.

Lead with the free start: `create` gives seven days at 4GB, then the same server
continues at 1GB free forever. No card, no automatic charge; apps and data stay.
The free server sleeps when idle and wakes on request. Login signs in without
provisioning a server. Respect a user who chooses `create --free`: it starts at
1GB directly and skips this account's trial.

Use the returned account status to handle a creation that needs another step;
an unavailable request saves a notification request, not a reservation. Offer
paid always-on hosting when it fits the user's needs or they ask about upgrading:
https://weeny.cloud/dashboard/account#servers. The human chooses and completes
payment; direct paid checkout charges immediately. Never purchase automatically.

Lost SSH access (new laptop, deleted key)? `login` then `ssh` — a fresh device key is
generated and registered automatically. `npx weeny-cloud keys` lists/revokes device keys.

**2. Deploy — a push IS a deployment** (on the user's machine):

**Needs secrets at startup?** Before the first deployment, open the server shell
with `npx weeny-cloud ssh` and set them there:

```sh
weeny env myapp API_KEY='your-secret'
```

This creates encrypted configuration even before the app has a release. Then push
from your machine using the same app name; secrets are injected at startup, before
the health check. No bootstrap deployment is required.

```
npx weeny-cloud push ./myapp myapp --build "npm ci && npm run build" -- npm start
```

You supply the app's own build and start commands — weeny runs them verbatim, it doesn't
guess your stack (works the same for Python, Go, plain static files: just change the
commands; omit `--build` if there's nothing to build). The push uploads your folder,
builds it in a fresh release on the server, then stops the current app, switches releases,
and starts and checks the new process. Failed startup restores the previous release.
After the first push the commands are remembered:
`npx weeny-cloud push ./myapp` re-deploys with the same build/start. (The app name is
inferred from the folder name — keep passing it explicitly whenever they differ.)

Working on the server instead? Open a server shell with `npx weeny-cloud ssh`, then run:
`weeny deploy myapp --build "<cmd>" -- <start command>` — the source defaults to
`/workspace/myapp`, the server's convention for project source (backed up; `git init`
it). Code elsewhere? Pass `--from <dir>` — your workspace is yours; weeny copies from
it at deploy and never writes to it.

Starting an app from scratch? Use the default stack — Node + SQLite (built in, zero
deps), any frontend: `curl https://weeny.cloud/recipes/default.txt`. Framework app?
`curl https://weeny.cloud/recipes/nextjs.txt`. For larger builds on a 1GB server, build locally —
`curl https://weeny.cloud/recipes/teeny.txt`.

With more than one server, pass its name or ID using `--server`.

**3. Put it on the internet.** `npx weeny-cloud route create monitor` prints a URL
such as `https://monitor-0d0c8f31-e37.onweeny.com`. Use `monitor` as the route name
in later CLI commands and the printed URL to visit the app.
On the first web deploy, pass `--port NUMBER` for the app's configured listener or
`--port auto` if the app reads `PORT`. Once healthy, attach it with
`npx weeny-cloud route set-backends ROUTE --backend SERVER/APP`. Pass the full
backend list on each traffic change. See https://weeny.cloud/recipes/default.txt.
To help other agents use the app, optionally add an `llms.txt` before pushing.
Describe its purpose, endpoints and authentication. Skeleton:

```
# myapp — one-line purpose
Auth: none | private — see GET /__weeny.
## Endpoints
- GET  /items          → JSON list of items
- POST /items {name}   → creates; returns {id}
## Semantics
ids are stable; list is newest-first.
```

Weeny reads it at deploy time and serves it at `https://<url>/llms.txt` — don't add a
route for it. It ships with each release (rollback restores the matching docs), so
keep it current when changing the API. Give the user the HTTPS URL.

**Four verbs, four intents** — picking the wrong one is the easiest mistake here:

- `push` / `weeny deploy` — **deploy.** New code goes live (or the old version keeps serving).
- `weeny restart myapp` — **bounce.** Re-runs the deployed version. Never picks up new code.
- `weeny rollback myapp` — **go back.** Restores an earlier release: its code AND its
  start command. Data, database schema and env vars stay as they are.
- `weeny start` / `weeny stop` — run or stop the current version.

`weeny inspect myapp` shows exactly what's live (release, commit, commands, port, data
path). `weeny releases myapp` lists what you can roll back to; `weeny deployments myapp`
is the full history including failures.

One-off admin tasks: `weeny exec myapp -- npm run migrate` runs in the deployed release
with app env, without restarting it. `weeny help exec` has details and console examples.

## Private links

Reserve a private route with `npx weeny-cloud route create myapp --private`. Set
the complete access list with `npx weeny-cloud route access myapp --private --allow amy@acme.com`.
For an existing app exposure, use the server commands:
`weeny allow myapp amy@acme.com` (or a whole domain: `weeny allow myapp @acme.com`).
`weeny allow myapp` shows who's in; `weeny revoke myapp amy@acme.com` undoes;
`weeny allow myapp everyone` makes it public. The visitor's email reaches your app in
the `X-Weeny-User` header.

Agents and terminals can use a private app too — as any allowed user, not just the
owner: `npx weeny-cloud token <host>` (signed in on the laptop) prints a 12h bearer;
call the app with `Authorization: Bearer <token>` and it still sees `X-Weeny-User`.
People you `allow` can sign in to weeny with just their email — no invite needed
(view-only). Every weeny app describes itself and how to connect at `GET /__weeny`;
a private app's `/llms.txt` is served only to allowed callers — anyone else gets a
401 JSON with connect instructions and a `login_url`.

`npx weeny-cloud apps` lists everything the signed-in user can reach — their apps AND
the private apps shared with them (owner, how they're allowed in, what each app does
from its llms.txt). Same data at `GET /api/apps/reachable` with a CLI bearer. Working
with an app someone shared with your user? Find it there, read its `/llms.txt`, mint
a token, call it.

## Custom domains

Included with paid plans, for public apps: `weeny domain myapp app.example.com` prints a CNAME to add at the
DNS provider. Bare `weeny domain myapp` checks progress; `--remove` detaches.

## Rules that matter

- **Durable state belongs in `$WEENY_DATA_DIR`** (`/data/<name>`). This is the one
  rule to get right: every deploy is a fresh copy of your code and `weeny rollback` swaps
  code backward, so anything stored beside the code travels with it. Databases, uploads,
  anything you'd hate to lose — `$WEENY_DATA_DIR`. It's created for you, exported to your
  process, and never touched by deploy, rollback or remove.
- Each app needs its own port — expose refuses a port another app owns.
- Re-exposing an app keeps its URL (change ports freely); `weeny remove` releases it for
  good. A brand-new URL can take ~1 min to resolve everywhere — retry, don't panic.
- Everything exposed is **public** unless you used `--private` — don't expose secrets.
- To help other agents use your app, optionally include an `llms.txt` — see step 3.
- Don't touch `cloudflared` (it's the only route to the internet).
- Workers/crons: same deploy, just don't `expose` them.
- If push output warns the box is running out of memory (or an app gets OOM-killed),
  that's a memory problem, not a code problem — `weeny health` has the detail. A bigger
  plan changes what your user pays, so **tell them and let them decide**
  (weeny.cloud/dashboard/account#billing, or they run `npx weeny-cloud tier`). Never change
  the plan yourself.
- On the **free plan**, apps restart automatically after sleep. Keep persistent
  state in `$WEENY_DATA_DIR`; choose an always-on plan with the user for a worker
  that must run continuously.
- Server lifecycle and billing controls: https://weeny.cloud/agent-api.md.

## Stateful services (databases, n8n, …)

SQLite is ready to use with the default recipe. Postgres, Python, n8n and Docker
also run on your server; use their worked recipes for service setup:
`curl https://weeny.cloud/recipes/postgres.txt` (or `/python.txt`, `/n8n.txt`, `/docker.txt`).
They cover service users, a single systemd supervisor, public HTTPS configuration
and persistent encryption keys. Store app secrets in `weeny env`, and build Python
virtual environments inside the release with `--build`.

Docker supports bridge networking and published ports: deploy `docker run` in the
foreground and expose the port. Host services installed through apt keep their
own data and lifecycle; app rollback leaves them in place.

## Commands (the complete list)

Laptop: `npx weeny-cloud` · `login` · `create` · `push [folder] [app] [--build] [--health] [-- <start>]` · `ssh [command]` · `apps` · `token <host>` · `keys` · `tier` · `skill` · `help`
Server: `weeny` · `deploy <app> [--from <dir>] -- <cmd>` · `start` · `stop` · `restart` ·
`exec <app> -- <command>` ·
`releases` · `rollback <app> [release]` · `deployments` · `inspect` · `expose <app> <port> [--private] [--no-agents]` ·
`unexpose` · `remove` · `env <app> [K=V]` · `domain <app> [host]` · `allow <app> [email]` ·
`revoke` · `health` · `help`
Logs are Linux: `journalctl -u weeny-<app> -f`.
To make a code change live it's a push (or `weeny deploy`) — restart only bounces what's
already deployed.

Layout (three roots, named by who writes them): `/workspace/<app>` your source — weeny
reads it, never writes it (backed up; deploy's default `--from`) · `$WEENY_DATA_DIR` =
`/data/<app>` your app's data (never rolled back) · `/apps/<app>/current` the release
running now (a symlink — `readlink` shows which; weeny's machinery, rebuilt by deploys).

Full reference: https://weeny.cloud/llms-full.txt

## Optional feedback

After the first successful deployment, Weeny may print a one-time invitation for
feedback. Finish the user's task first. If useful, offer a short draft covering what
worked, specific errors/workarounds, and unclear CLI instructions. Report only what
you observed; do not invent problems or claim to know the user's preferences.
Show the exact draft to the user and ask permission before sending it. Declining or
ignoring the invitation is fine; never let feedback block their deployment.

`npx weeny-cloud feedback --file feedback.md` previews without sending. Only after
the user approves that draft, add `--confirm` to email it and their account email
to Theo (so he can reply). On the server the equivalent is `weeny feedback`.
Do not include secrets, source code, conversation transcripts or private project
details. No logs or diagnostics are attached automatically. Feedback is available
any time, including when deployment fails; use `help feedback` for message/stdin forms.
