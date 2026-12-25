<div align="center">

# Postey

**Email for your team, your apps and your agents, installed into your own Cloudflare account.**

A Resend-compatible sending API and a complete mailbox for your team, built on Cloudflare Email Service,
Workers, D1 and R2 — deployed in one click, running entirely under your account.

[![CI](https://github.com/shivamanupadi/postey/actions/workflows/ci.yml/badge.svg)](https://github.com/shivamanupadi/postey/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![Built on Cloudflare](https://img.shields.io/badge/built%20on-Cloudflare-orange)

[Website](https://postey.app) · [Docs](https://postey.app/docs) · [Changelog](https://postey.app/changelog) · [Security](SECURITY.md)

</div>

---

## Contents

- [Why Postey](#why-postey)
- [Features](#features)
- [Architecture](#architecture)
  - [Components](#components)
  - [Data](#data)
  - [Request flows](#request-flows)
  - [Domain setup](#domain-setup)
- [Deployment and updates](#deployment-and-updates)
- [Security model](#security-model)
- [API at a glance](#api-at-a-glance)
- [Design principles](#design-principles)
- [Repository layout](#repository-layout)
- [Local development](#local-development)
- [Releasing](#releasing)
- [Contributing](#contributing) · [License](#license)

## Why Postey

[Cloudflare Email Service](https://developers.cloudflare.com/email-service/) sends and
routes mail cheaply (Workers Paid: 3,000 emails a month included, then $0.35 per
1,000), but it is infrastructure, not a product: no API keys, no email log, no
templates, no suppression list, no webhooks, no inbox. Postey is that product layer,
and it runs **in your Cloudflare account** rather than someone else's:

- **You pay Cloudflare, $0 to Postey.** No per-email markup, no seats.
- **Your data stays yours.** Mail, logs and attachments live in your D1 and R2.
- **Drop-in for Resend.** Point a Resend SDK at your send endpoint and it works.
- **Built for agents.** An MCP server lets coding agents send, read replies and
  answer them — email as data, not a mailbox.

## Features

**Sending**

- Resend-compatible REST API (`POST /emails`, works with Resend's SDKs)
- API keys — SHA-256 hashed at rest, shown once, optionally scoped to one domain
- Idempotency keys with payload checking (a reused key with a different body is
  refused) and safe re-attempts of failed sends
- Inline delivery: the API response is Cloudflare's real answer, not a queue receipt
- Email log with rendered previews, per-recipient status and delivery events
- Templates with `{{variables}}`, per-domain scoping and test sends
- Suppression list, fed automatically by hard bounces and complaints
- Signed webhooks for delivery events, retried through a queue, with a delivery log

**Inbox**

- Receive on any domain; addresses like `support@` are created in the dashboard,
  and `support+tag@` lands in `support@`
- Replies threaded to the email they answer (`References` / `In-Reply-To`), and
  follow-ups threaded to earlier mail
- Mail-client-clean rendering: sanitized HTML, inline `cid:` images, collapsed
  quoted history, remote images behind a click
- Folders: Inbox, Starred, Snoozed, Sent, Drafts, Scheduled, All mail, Spam and Trash
- Write, reply, reply all and forward, with formatting, attachments, signatures and
  autosaved drafts; undo send and schedule send
- Full-text search with `from:`, `to:`, `has:attachment`, `is:unread` and more
- Contacts, filters, blocked senders, auto-reply and keyboard shortcuts
- `email.reply.received` webhook with the parsed text and attachment manifest
- Live updates across open tabs

**Teams**

- Members: invite people with a mailbox of their own (sam@yourdomain.com); they
  sign in with it. Invites and password resets by email or a copyable link
- Admins run everything; a member's own mailbox stays private, even from admins
  and admin API keys
- Shared inboxes: choose who can open an address like `support@`; every reply
  shows who sent it
- Inbox keys: members connect their own AI client to their mailboxes through the
  Replies API and five MCP tools
- Pause, resume or remove members; no seats or per-user pricing

**Agents (MCP)**

- 12 tools on the send Worker: `send_email`, `get_email`, `list_emails`,
  `list_templates`, `create_template`, `list_replies`, `get_reply`,
  `get_reply_attachment`, `get_conversation`, `reply_to`, `suppress_address`,
  `list_suppressions`
- Same API key, domain scoping and idempotency as the REST API

```sh
claude mcp add --transport http postey https://<instance>-send.<subdomain>.workers.dev/api/mcp \
  --header "Authorization: Bearer pk_live_…"
```

**Operations**

- Guided domain setup that checks each Cloudflare step itself (DNS, a proof send,
  mail actually arriving)
- Nightly backup of the database to your R2 bucket, 14 days kept
- One-click updates from postey.app, with release notes

## Architecture

Postey has two halves. The **platform** is what gets installed into your account:
three Workers sharing one D1 database and one R2 bucket. **postey.app** is the
control plane that installs, updates and removes it — it never sees your mail and
keeps no credentials.

```mermaid
flowchart LR
  APP["Your app or agent"]
  OP["Operator's browser"]
  NET["Senders on the internet"]
  HOME["postey.app<br/>wizard + release registry"]

  subgraph Account["Your Cloudflare account"]
    direction LR
    subgraph Workers
      direction TB
      SEND["send Worker<br/>REST API · MCP · queue consumer"]
      API["api Worker<br/>dashboard + API · InboxHub · cron"]
      INB["inbound Worker<br/>Email Routing handler"]
    end
    subgraph ESVC["Cloudflare Email Service"]
      direction TB
      ES["Email Sending"]
      ER["Email Routing"]
    end
    subgraph Store["Shared by all three Workers"]
      direction TB
      D1[("D1 database")]
      R2[("R2 bucket")]
      Q[["Queue: delivery events<br/>+ webhook jobs"]]
    end
  end

  APP -- "Bearer pk_… key" --> SEND
  OP -- "session cookie" --> API
  SEND -- "send" --> ES
  API -- "test emails, replies" --> ES
  ES -- "delivery events" --> Q
  Q -- "consume" --> SEND
  NET --> ER -- "email()" --> INB
  INB -. "new mail" .-> API
  HOME -. "deploys with your token, then discards it" .-> Account
```

### Components

| Worker | Name in your account | Serves | Auth | Bindings |
| --- | --- | --- | --- | --- |
| **send** | `<instance>-send` | Public send API, MCP server, delivery-event and webhook consumer | `Authorization: Bearer pk_…` | D1, R2, Email Sending, Queue (producer + consumer) |
| **api** | `<instance>-api` | Dashboard SPA (static assets) and its `/api/*`, the `InboxHub` Durable Object, nightly cron | Session cookie (admins and members) | D1, R2, Assets, Email Sending, Durable Object |
| **inbound** | `<instance>-inbound` | `email()` handler for Email Routing | Mail is accepted only for registered addresses | D1, R2, Queue producer, `InboxHub` (cross-script) |

Shared code lives in `packages/shared`: zod schemas for send payloads, webhook
event types and signing, the webhook fan-out and queue consumer, template
rendering, and small helpers.

### Data

**D1** (`<instance>-db`) holds all structured data:

| Area | Tables |
| --- | --- |
| Access | `users`, `sessions`, `api_keys` |
| Domains | `domains` (status, zone, `receiving_seen_at`), `settings` (setup, test-email and lease state) |
| Sending | `messages`, `message_recipients`, `message_events`, `templates`, `suppressions`, `quota_usage` |
| Webhooks | `webhooks`, `webhook_deliveries` |
| Mailbox | `inbox_addresses`, `inbox_messages`, `mail_threads` (one row per conversation and mailbox), `mail_docs` + `mail_fts` (search) |
| Per person | `mail_drafts`, `mail_uploads`, `mail_contacts`, `mail_filters`, `mail_blocks`, `user_prefs` |

Every message carries a `thread_id` (the id of its thread's first message), so a
conversation is two indexed reads. Migrations live in
`apps/platform/api/src/db/migrations` and are **additive only**: an update runs them
before deploying the new Workers, so the running version must keep working on the
new schema.

**R2** (`<instance>-bodies`) holds everything large:

```
bodies/<msg_id>.json            outbound html/text + attachment manifest
bodies/<msg_id>/att/<n>         outbound attachments
inbox/<inb_id>.json             inbound html/text + attachment manifest
inbox/<inb_id>/att/<n>          inbound attachments (up to 20 per message)
uploads/<id>                    files added to an email being written
backups/<YYYY-MM-DD>/*.jsonl    nightly table exports + manifest.json
```

### Request flows

**Sending**

```mermaid
sequenceDiagram
  autonumber
  participant App
  participant Send as send Worker
  participant D1
  participant R2
  participant CF as Email Sending
  App->>Send: POST /api/emails (pk_ key, Idempotency-Key)
  Send->>D1: key, domain, suppressions, idempotency checks
  Send->>D1: insert message + recipients (status: sending)
  Send->>R2: body + attachments
  Send->>CF: env.EMAIL.send()
  alt accepted
    CF-->>Send: messageId
    Send->>D1: status: sent
    Send-->>App: 200 { id }
  else refused
    CF-->>Send: error code
    Send->>D1: status: failed or suppressed
    Send-->>App: 422 · 429 + Retry-After · 502
  end
```

There is no send queue: delivery happens inline. Once Cloudflare has accepted a
message nothing downgrades it to failed, so a retry under the same idempotency key
replays the success instead of sending twice.

**Delivery events and webhooks**

Cloudflare publishes `delivered`, `deferred`, `bounced`, `failed`, `rejected` and
`complained` events to the instance's queue. The send Worker applies each one in a
single atomic batch (event row, recipient status, suppression for hard bounces and
complaints), rolls the message status up, and fans out webhooks (deferrals are
logged, not sent as webhooks). Webhook deliveries
are jobs on the same queue: one attempt each, retried after 30 s, 2 min and 10 min,
and logged in `webhook_deliveries`. Events that arrive without Cloudflare's message
id are matched on recipient and subject only when exactly one email fits.

**Receiving**

```mermaid
sequenceDiagram
  autonumber
  participant Sender
  participant ER as Email Routing
  participant Inb as inbound Worker
  participant D1
  participant R2
  participant Hub as InboxHub (DO)
  Sender->>ER: mail to support@yourdomain
  ER->>Inb: email() via catch-all or rule
  Inb->>D1: stamp domains.receiving_seen_at
  Inb->>D1: look up address (support+tag@ → support@)
  alt unknown address
    Inb-->>ER: reject
  else registered
    Inb->>R2: body + attachments
    Inb->>D1: insert, threaded by References / In-Reply-To
    Inb->>Hub: notify open dashboards
    Inb->>Inb: queue email.reply.received webhooks
  end
```

Any mail that reaches the inbound Worker for a domain proves that domain's routing
works, so receiving is verified by mail actually arriving — Postey's own test email
(carrying a nonce header, dropped on arrival) or real mail.

**Background work**

- **Nightly cron** (`0 2 * * *`, api Worker): exports every table to
  `backups/<date>/` as JSON Lines through fixed-size multipart uploads, prunes
  backups older than 14 days, and removes expired sessions.
- **Live updates:** the dashboard keeps a WebSocket to the `InboxHub` Durable Object
  (hibernating); new mail and replies refresh the open views.
- **Undo send, schedule send and snooze:** the message waits in D1 and the `InboxHub`
  alarm sends it when its time comes. The nightly cron picks up anything missed.

### Domain setup

Postey holds no Cloudflare token, so every Cloudflare-side step is done by the
operator and **proven** by Postey without one:

| Capability | You do (in Cloudflare) | Postey proves it by |
| --- | --- | --- |
| **Sending** | Onboard the domain to Email Sending | Public DNS shows the `cf-bounce` DKIM key, then one test email from the domain to you is accepted — proof it's onboarded in *this* account |
| **Receiving** | Turn on Email Routing for the domain, and point the zone's catch-all (or a rule per address) at the inbound Worker | Email Routing's MX records in DNS, then mail for the domain arriving at the inbound Worker |

Each domain's page in the dashboard shows these as two cards with the exact clicks,
deep links to the right Cloudflare page, and live checks under each step. If
Cloudflare later refuses a domain's sends, the domain moves back to setup and says
why.

## Deployment and updates

**Installing.** The wizard on [postey.app](https://postey.app) takes an API token
(or "Sign in with Cloudflare") and provisions, in order: account checks, D1 and its
migrations, the sending domain record, the R2 bucket, the events queue, the send
Worker and its event subscription, the dashboard assets, the api and inbound
Workers, secrets and the nightly cron, a health check, and a one-time claim link for
the operator account. Every step checks for existing resources first, so a failed
run can simply be run again. Requires the **Workers Paid** plan.

**Installing without postey.app.** If you'd rather not give a website a Cloudflare
token, install the same Workers yourself with `wrangler`:
[docs/self-hosting.md](docs/self-hosting.md) covers the resources, configs, the
first-sign-up lock, updates and removal.

**Releases.** Prebuilt Worker bundles, dashboard assets and migrations are published
to a release bucket by `installer/`:

1. `build-release` typechecks every platform package, builds the dashboard, bundles
   the Workers and writes a manifest (version, migrations, required **engine**
   version).
2. `upload-release` writes the files to a write-once `releases/v<version>/` folder,
   then points `current/manifest.json` at it last, so a failed upload leaves the
   previous release intact.
3. The wizard's engine refuses a release that needs a newer engine than it has, so
   Workers never deploy without the bindings or steps they expect.

**Updating.** Instances show an update link when a new version is out. An update
re-runs the same idempotent steps with the new release: migrations first (additive),
then the Workers. Only one run per instance at a time, locked across tabs and
sessions.

**Removing.** The same wizard deletes the Workers, the event subscription, the
queues, the bucket (after emptying it) and the database, and reports anything it
couldn't remove instead of claiming success.

## Security model

- **Your Cloudflare token is never stored.** The wizard uses the token you paste, or
  the one "Sign in with Cloudflare" issues (kept in the URL fragment), only for the
  duration of a deploy, update or destroy.
- **postey.app keeps a small registry** of wizard runs: account id, instance name,
  instance URLs, sending domain, deployed version and step logs, which its
  maintainer can view. No mail, no API keys, no credentials, and no access to your
  instance after a run.
- **Your instance holds no Cloudflare token.** Everything that would need one is a
  guided step you do in Cloudflare.
- **Dashboard:** admins and members, PBKDF2 password hashes, rate-limited sign-in,
  same-origin checks on writes and the live socket, HttpOnly `SameSite=Lax` session
  cookies, and "sign out everywhere".
- **Received mail is treated as hostile input:** sanitized with DOMPurify,
  positioning styles stripped and the message clipped to its box, remote images held
  back, attachments served with `nosniff` and a `default-src 'none'` CSP.
- **Webhooks** are signed with HMAC-SHA256 using a per-endpoint secret.

Report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

## API at a glance

Base URL: your send Worker, `https://<instance>-send.<subdomain>.workers.dev`.
Authenticate with `Authorization: Bearer pk_…`.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/emails` | Send an email (Resend-shaped payload, templates, attachments) |
| `GET` | `/api/emails` · `/api/emails/:id` | List sends · one send with recipients and events |
| `GET` | `/api/replies` · `/api/replies/:id` | Received mail · one message with its body |
| `GET` | `/api/replies/:id/attachments/:idx` | Attachment content |
| `POST` | `/api/replies/:id/reply` | Reply as the receiving address (idempotent) |
| `GET` | `/api/conversations/:id` | A whole thread around any `msg_` or `inb_` id |
| `GET` · `POST` | `/api/templates` | List · create templates |
| `GET` · `POST` | `/api/suppressions` | List · add suppressions |
| `POST` | `/api/mcp` | MCP server (Streamable HTTP, JSON-RPC 2.0) |

The email, reply, conversation and MCP routes also answer without the `/api`
prefix (`/emails`, `/mcp`, …), as Resend's SDKs expect.

```sh
curl https://<instance>-send.<subdomain>.workers.dev/emails \
  -H "Authorization: Bearer pk_live_…" \
  -H "Idempotency-Key: order-1042-shipped" \
  -H "Content-Type: application/json" \
  -d '{"from": "Acme <hello@mail.acme.com>", "to": "jane@example.com",
       "subject": "Your order shipped", "html": "<p>It is on its way.</p>"}'
```

**Responses** are Cloudflare's real answer: `200` accepted · `422` validation or
suppression · `429` with `Retry-After` for Cloudflare's daily or rate limit ·
`502` upstream failure (safe to retry with the same key) · `409` an idempotency key
reused with a different payload, still in use by a request that hasn't finished, or
(`outcome_unknown`) tied to an attempt that stopped before its outcome was recorded.
Error bodies follow Resend's `{ statusCode, name, message }` shape (the text is also
in `error`).

**Limits:** 50 recipients per email · 4 MiB of attachments and 4.5 MiB in all per email · 25 MB per
received message (Email Routing) · up to 100 results per list page, paged with
`?after=<last id>` (lists answer `{ object: "list", has_more, data }`).

**Webhook events:** `email.sent`, `email.delivered`, `email.bounced`,
`email.complained`, `email.rejected`, `email.failed`, `email.suppressed`,
`email.reply.received`. Every request carries `Postey-Event`, `Postey-Event-Id`
(the same on every retry of an event), `Postey-Timestamp` (Unix seconds) and
`Postey-Signature-V2: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>">`. Reject
timestamps older than 5 minutes to stop replays. `Postey-Signature` (the body alone)
is still sent for existing receivers.

Full reference: [postey.app/docs](https://postey.app/docs).

## Design principles

Postey stays small on purpose. It does **not** do:

- **Scheduling or send queues in the API** — delivery is inline, so the response is the
  truth. Schedule send is for people writing in the mailbox.
- **Quota modelling** — Cloudflare's daily cap is reputation-gated and per account;
  its own rejection is the only honest signal, and Postey passes it straight
  through.
- **Newsletters, audiences or campaigns** — it is a transactional layer.
- **Changes to your mail routing** — MX records and routing rules change only when
  you change them.
- **Settings for things with one sensible answer.**

## Repository layout

```
apps/
  platform/          installed into your Cloudflare account
    api/             dashboard API, InboxHub Durable Object, cron, D1 migrations
    send/            public send API, MCP server, events + webhook consumer
    inbound/         Email Routing handler
    web/             dashboard SPA (React, TanStack Router + Query, Tailwind)
  home/              postey.app
    web/             marketing site, docs, deploy / update / destroy wizard
    api/             wizard backend: deploy engine, instance registry, releases
packages/
  shared/            types, zod schemas, webhook signing and fan-out
installer/           build-release, upload-release, release and changelog tooling
tests/               bun test suites (shared schemas and signing, auth, mail sanitizer)
docs/                self-hosting without postey.app
```

Bun workspaces and Turborepo, TypeScript throughout. Requires Node ≥ 20 and Bun.

## Local development

```sh
bun install
bun run --cwd apps/platform/api db:migrate:local   # create the local D1 schema
bun run dev                                         # every app via Turborepo
```

| App | Port |
| --- | --- |
| send Worker | 6010 |
| api Worker (dashboard API) | 6011 |
| dashboard (Vite, proxies `/api` to 6011) | 6012 |
| postey.app site (Vite) | 6013 |
| postey.app API | 6014 |
| inbound Worker | 6015 |

The platform Workers share state through `--persist-to .wrangler-state`, so the
dashboard, send and inbound Workers see the same local D1 and R2. The local
`send_email` binding simulates delivery. To exercise the inbound Worker, POST a raw
RFC 5322 message to `http://localhost:6015/cdn-cgi/handler/email?from=…&to=…`.

If `bun run dev` fights over the inspector port, start the Workers you need one at a
time with `wrangler dev --port <port> --inspector-port <free port>`.

Before opening a pull request:

```sh
bun run type-check
bun run test
bun run build
```

CI runs the same checks, plus `bun audit`, on every pull request.

## Releasing

Releases are published by the maintainer: they upload to postey.app's release
bucket, so contributors don't need (and can't run) this step. From a clean working
tree:

```sh
bun run postey:release patch   # or minor / major
```

It anchors the version to the one live on postey.app, promotes the `Unreleased`
section of [CHANGELOG.md](CHANGELOG.md), builds and uploads the release, then
commits, tags and creates the GitHub release. When a release needs a new deploy step
or binding, bump `RELEASE_ENGINE` in `installer/build-release.mjs` and
`ENGINE_VERSION` in `apps/home/api/src/deploy/engine.ts` together, and deploy
postey.app's API before releasing.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for
setup and the checklist, and the [Code of Conduct](CODE_OF_CONDUCT.md). Proposals
in the directions listed under [Design principles](#design-principles) will likely
be declined — Postey's value is in staying small.

## License

[MIT](LICENSE) © 2026 Shivaprasad Manupadi
