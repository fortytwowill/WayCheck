# Technical requirements

Checked against `86240ce` on 2026-12-23.

This file owns the stack, versions, architecture, hosting shape, integrations and reasons. Module-level detail is in [`docs/BACKEND.md`](../BACKEND.md). Tables are in [BACKEND-SCHEMA.md](BACKEND-SCHEMA.md).

## Where it runs

Four processes share one Postgres database (`docker-compose.prod.yml`):

| Process | Entry | Job |
| --- | --- | --- |
| `web` | Next.js, `app/` | Console, sign-in, Enrolment form, declaration form, API routes, Twilio webhooks. It never sends a text |
| `worker` | `src/worker.ts` | Runs every job: sends, timers, escalation, source checks. Writes a heartbeat every 30 seconds |
| `watchdog` | `src/watchdog.ts` | Checks the worker, the job queue and the database, and sends its own alerts |
| `db` | PostgreSQL | Data and the job queue (`pgboss` schema) |

People reach Waycheck in two ways:

- **Travellers** use SMS and voice, and declare a Journey on a web form that a temporary link opens in the phone's browser.
- **Monitors, Approvers and Admins** use the Console in a browser, on a phone or a computer.

`mobile/` is a Capacitor shell for Android and iOS that opens a running Waycheck over HTTPS. It exists for emulator and simulator testing and holds no app logic (`mobile/README.md`).

How a text moves:

1. `POST /api/sms` checks the Twilio signature, then calls `handleInbound` (`src/server/inbound/handle-inbound.ts`). `bun run sim` calls the same function.
2. One transaction stores the inbound text, changes the state and writes the reply as a `pending` row in `message_log`.
3. After the commit, a `message.send` job in the worker sends the row through the Company's gateway.

The Watchdog uses neither the job queue nor this outbox, because it watches both (`docs/adr/0006-independent-watchdog-and-fail-closed.md`).

## Stack

Versions are from `package.json`, `docker-compose.yml`, `Dockerfile` and `mobile/package.json`.

| Part | Choice | Version |
| --- | --- | --- |
| Language | TypeScript, strict | 6.0.3 |
| Runtime and package manager | Bun | 1.5.0 (`engines` allows 1.4.4 or newer) |
| Coverage runs only | Node.js | 22 in CI |
| Web framework | Next.js, App Router | 16.5.3 |
| UI library | React | 19.3.1 |
| Components | Mantine core and notifications | 9.9.2 |
| Icons | `lucide-react` | ^1.96.0 |
| Database | PostgreSQL | 19.0 (`postgres:19.0-alpine`) |
| ORM and migrations | Drizzle ORM, drizzle-kit | 0.45.4, 0.31.11 |
| Postgres driver | `postgres` | 4.4.0 |
| Jobs | pg-boss | 12.43.0 |
| Validation | zod | 4.6.7 |
| Login | Better Auth | 1.7.32 |
| SMS and voice | `twilio` | 6.4.1 |
| Email | nodemailer | 11.4.1 |
| Workbook | `write-excel-file` | 4.1.24 |
| Errors | `@sentry/node` | 11.29.0 |
| Traces | OpenTelemetry SDK | 0.303.0 |
| AI assistant | Vercel AI SDK (`ai`, `@ai-sdk/react`), Anthropic and OpenAI-compatible providers | Pinned in `package.json` |
| Tests | Vitest | 5.1.2 |
| Lint | ESLint | 10.17.0 |
| Mobile shell | Capacitor | ^8.7.1 |
| Containers | Kiri (`kiri compose`) | Not pinned in the repository |

## Database

PostgreSQL 19 holds everything, including the job queue. The schema is `src/server/db/schema.ts`; migrations are in `drizzle/` (37 files, `0000` to `0036`).

- Every process switches to the role `waycheck_app` when it connects, so row-level security applies. The Company id is set per connection as `app.company_id` (`src/server/db/client.ts`).
- Each process keeps up to 10 unscoped connections, plus up to 8 Company pools of 2 connections.
- A startup guard refuses to run when two processes compute different time zone offsets (`src/server/tz-guard.ts`).
- Migrations run by hand with `bun run db:migrate`, never on startup.

## Login and roles

- **Console:** Better Auth with an emailed magic link. No password, no single sign-on, no sign-up (`src/server/auth.ts`). An email address may ask for 3 links in 5 minutes and a client address for 10 a minute; the limits live in the `web` process. Only the magic-link plugin is loaded; Waycheck writes the organization and member rows itself. Session and link tokens are stored only as hashes. The Better Auth endpoints that list sessions or end a chosen one need the stored token back, so they are switched off; signing out and ending every session work.
- **Link and session lifetimes:** Better Auth defaults. The repository does not set them.
- **Roles:** `admin`, `monitor`, `approver`, checked on the server on every request (`src/server/console/access.ts`). One role per person per Company. A person in several Companies is served from the first one, so approving them in a second is refused.
- **Traveller:** no login. The enrolled phone number is the identity. The declaration form's link carries the Journey id signed with `BETTER_AUTH_SECRET` (`src/server/crypto/declaration-token.ts`).
- **Enrolment form:** the random token in the link is the credential. Only its SHA-256 hash is stored. It works for 7 days.
- **Platform operator:** the signed-in Admin whose email equals `OPERATOR_EMAIL`. Only they can change the Watchdog interval.
- **Changes from the Console** must come from the Console's own origin and send JSON (`src/server/console/api.ts`).

The access matrix is in [BACKEND-SCHEMA.md](BACKEND-SCHEMA.md).

## Payments

None. There is no payment provider, price or plan in the code. Each Company pays its own Twilio, Google Maps and Resend bills because it supplies its own keys (`docs/adr/0001-companies-supply-their-own-service-keys.md`).

## Hosting

- One image runs `web`, `worker` and `watchdog` (`Dockerfile`). A second image runs migrations. PostgreSQL runs beside them.
- `docker-compose.prod.yml` publishes the web port on `127.0.0.1:3000` only. An HTTPS proxy, which the repository does not provide, must sit in front.
- The proxy must overwrite `X-Real-IP` and `X-Waycheck-Proxy-Secret` on bug-report requests ([`docs/DEPLOYMENT.md`](../DEPLOYMENT.md)).
- `public/maintenance.html` is a static page for the proxy to show while the app is down.
- Continuous integration runs the gates, coverage and a production build (`.github/workflows/ci.yml`, `.woodpecker/ci.yaml`).
- The host, domain and region are not chosen: Not decided.

Production refuses to start without `BUG_REPORT_PROXY_SECRET`, or with `DEV_TOOLS_ENABLED=true` (`src/server/config.ts`). The sign-in code throws without `BETTER_AUTH_SECRET` in production (`src/server/crypto/session-token.ts`).

## External integrations

| Service | What it does | Who holds the key | Required or optional |
| --- | --- | --- | --- |
| Twilio | Sends and receives texts, places calls, sends delivery receipts | Each Company, in Settings | Required for real messages; not used while `SMS_PROVIDER=fake` |
| Google Maps Platform (Geocoding, Routes, Weather) | Finds places, offers up to three Routes, reads current weather at both ends | Each Company, one key | Required when `SMS_PROVIDER=twilio`, which needs `MAPS_PROVIDER=google`. Setup: `docs/DEPLOYMENT.md`, "Google Maps" |
| sunrise-sunset.org | Sunrise and sunset for the Daylight Window | No key | Required in practice: if it fails, the Journey needs Approval |
| 511 Alberta | Road events near the Route | Each Company | Optional |
| Saskatchewan Highway Hotline | Road events near the Route | Each Company | Optional |
| Manitoba 511 | Road events near the Route | Each Company | Optional |
| DriveBC (Open511) | Road events near the Route | No key, a switch per Company | Optional |
| SMTP, meant for Resend | Sign-in links, Undelivered Alerts, Degraded Mode, messaging health and bug-report email | Platform operator, environment | Required for real email; without `SMTP_HOST` mail is not sent and the log says so, with the text only in development |
| Resend, Company key | Invitations, welcome email and the Settings test email | Each Company | Optional; the operator's SMTP is used otherwise |
| Dead-man URL | An outside service that notices when the Watchdog's pings stop | Platform operator, `DEADMAN_URL` | Optional; the Watchdog warns when it is unset |
| Sentry | Error reports | Platform operator, `SENTRY_DSN` | Optional |
| Anthropic or OpenAI-compatible AI provider | Company-configured, read-only Console assistant; receives each submitted question and only the data returned by its read-only tools | Each Company, encrypted provider key | Optional; only used when Ask AI is enabled |
| OpenTelemetry collector | Traces with ids only | Platform operator, `OTEL_EXPORTER_OTLP_ENDPOINT` | Optional |

Outside sources never change the Risk Score. They are stored for audit (`docs/adr/0011-risk-score-from-traveller-answers.md`). Sun times do decide whether Approval is needed.

Setting names and defaults are in `.env.example` and [`docs/BACKEND.md`](../BACKEND.md), "Config and constants".

## Sensitive data and who sees it

| Data | Where | Who sees it |
| --- | --- | --- |
| Hours slept, physical and mental condition | `declared_condition` | Admin, Monitor and Approver of the Company, in the risk evaluation |
| Traveller name, phone, Journey places and times | `person`, `journey` | Admin, Monitor and Approver. The Monitor also gets the phone number by text |
| Traveller email | `person` | Admin only on the Travellers page |
| Emergency contact | `person`, `enrolment` | Admin, Monitor and Approver |
| Text of every message | `message_log` | Admin, Monitor and Approver, in the timeline and the workbook |
| Twilio token, map, road and Resend keys | `company_credential`, encrypted columns | Nobody. Write-only; opened only on the server |
| Twilio Account SID, sending number, Resend From address | `company_credential`, `company` | Admin |
| Bug report text, screenshot, IP address | `bug_report` | Platform operator, by email and in the database |
| Sign-in sessions, IP address, browser | `auth_session` | Nobody in the interface |

Rules that protect it:

- Secrets come from the environment and are validated at startup. Company keys are sealed with AES-256-GCM under a key that scrypt derives from `WAYCHECK_CREDENTIALS_KEY` and a salt per value (`src/server/crypto/credentials.ts`).
- Emergency contacts and the sleep and condition answers are sealed with AES-256-GCM under a key per Company that HKDF derives from the same secret (`src/server/crypto/field-seal.ts`). Production requires it. This protects dumps and backups, not a compromised app.
- Logs mask phone numbers to the last four digits and email addresses to the first character and domain (`src/server/log.ts`).
- Unknown senders are logged and get no reply.
- Condition answers carry a delete-by date 365 days after they are given. The daily `conditions.purge` job deletes them, and the bug reports older than `BUG_REPORT_RETENTION_DAYS` (default 90, at least 30; the database refuses the app any newer delete).

## Choices, reasons and what was rejected

| Choice | Reason | Rejected |
| --- | --- | --- |
| Companies supply their own keys (`docs/adr/0001-companies-supply-their-own-service-keys.md`) | Cost and rate limits stay with the Company | Shared operator keys |
| One Journey per Daylight Window (`docs/adr/0002-one-journey-per-daylight-window.md`) | Simple Check-in timing and night rules | One Journey with overnight stops |
| Timers as Postgres jobs (`docs/adr/0003-postgres-durable-timers.md`) | A restart must not lose an alert | In-memory timers, Puter.js |
| Better Auth, organizations as Companies (`docs/adr/0004-better-auth-organizations-as-companies.md`) | Tenant boundary equals access boundary; already known to the maintainer | Not decided |
| MIT licence (`docs/adr/0005-mit-licence.md`) | Maximum adoption | AGPL-3.0 |
| Separate Watchdog, fail closed (`docs/adr/0006-independent-watchdog-and-fail-closed.md`) | A stalled queue looks the same as everyone being safe | Trusting the queue to report its own death |
| Outbox and pg-boss (`docs/adr/0007-outbox-and-pg-boss.md`) | A crash between state change and send would lose an alert | Sending in the handler, a hand-written jobs table |
| Weather as one number of seven (`docs/adr/0008-declared-weather-answer-set.md`) | An answer must be scorable | Free text, a "cloudy" option |
| Resend over SMTP, operator key (`docs/adr/0009-resend-over-smtp-for-email.md`) | Same code in development and production | Resend HTTP SDK, a Company key for alerts |
| Company Resend key for Company mail only (`docs/adr/0010-company-resend-key-for-company-mail.md`) | A sign-in link must never pass through a tenant's key | Company key for all mail |
| Risk Score from answers only (`docs/adr/0011-risk-score-from-traveller-answers.md`) | The score can be explained to the person | Mixing in outside sources |
| Bun (`docs/adr/0012-bun-runtime-and-package-manager.md`) | Faster start, less idle memory | Node.js with pnpm |
| Optional Sentry, operator key (`docs/adr/0013-sentry-as-an-optional-operator-credential.md`) | An error belongs to the installation | A key per Company |
| The Route sets the arrival (`docs/adr/0014-the-route-sets-the-expected-arrival.md`) | The arrival is one the Traveller could keep | A typed arrival time |
| Incidents pause the ladders (`docs/adr/0015-incidents-pause-the-ladders.md`) | A stopped Traveller must not be flagged as missing | A new Journey state |
| Next.js, Mantine, Drizzle, Twilio | Not decided in an ADR | Not decided |

Do not reverse a decision in `docs/adr/` without asking the owner.

## Open questions

- Which host, domain, region and HTTPS proxy will run production?
- Which service will answer `DEADMAN_URL`?
- Which Better Auth link and session lifetimes should apply? Today they are library defaults.
- How is the first Company and its first Admin created in production? Only `scripts/seed.ts` creates them, and it must not run there.
- How many worker replicas should run? The Compose file starts one; `SPEC.md` asks for at least two, and all replicas share one heartbeat row.
- Why were Next.js, Mantine, Drizzle and Twilio chosen, and what was compared?
