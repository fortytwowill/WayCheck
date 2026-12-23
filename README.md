<p align="center">
  <img src=".github/assets/waycheck-banner.jpg" alt="Waycheck: Journey management by SMS or Prompted Call, for people who travel by road. A Traveller leans on a pickup parked beside an empty prairie highway and texts a Check-in.">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
</p>

---

## What is Waycheck?

A Traveller declares a Journey, checks in while driving, and the Monitor is
alerted when a Check-in or an Arrival is missed. Nothing to install on the
Traveller's side: everything they touch is a text message or a phone call.

Waycheck is open source (MIT). **Self-host it, extend it, or read it as a worked
example of a no-silent-failure escalation system.**

> [!WARNING]
> Waycheck is **not yet safe for real travellers**. It has never been deployed,
> and its Twilio paths are tested only up to the SDK call. See
> [Not yet safe for a real Traveller](#not-yet-safe-for-a-real-traveller).

## Why Waycheck is different

- **SMS-first.** A Traveller needs only a phone that texts. No app, no login.
- **The promise is that someone is watching.** Every failed send, failed job or
  skipped step leaves a visible record. A failed alert escalates; it never just
  disappears.
- **A separate Watchdog.** A small process, started apart from the job worker,
  detects a dead worker and raises Degraded Mode, texting every Traveller on a
  Journey underway.
- **Fail closed.** A Journey that cannot be monitored cannot start. If Google
  Maps fails, a Journey cannot be declared. If messaging is down, START is refused.
- **Risk Score from answers, not guesses.** The score counts only what the
  Traveller texts. Outside sources (weather, road conditions, daylight) are
  stored with the check but never add points.
- **Per-Company credentials.** Each Company stores its own Twilio, Resend and
  Maps keys, sealed at rest. Texts go out from that Company's own Twilio account.

## Features

### Travellers (SMS and voice)

- **Enrolment.** The Traveller replies YES to join. STOP ends every text and
  tells the Monitor and Admin.
- **Declare a Journey** by text: start, destination, departure time, Route,
  hours slept, physical and mental condition, Declared Weather, road conditions,
  driving in the dark, phone coverage and hands-free device.
- **Choose a Route.** Up to three numbered driving Routes with Estimated Duration.
  The chosen Route sets the expected arrival.
- **Check-ins** at the Check-in Frequency. A missed text is followed by a
  Voice Confirmation call, answered by keypress.
- **Arrival.** "Have you arrived?" YES closes the Journey. NO, or no reply,
  alerts the Monitor.
- **Incident.** Text INCIDENT and pick a type. The ladders pause until the
  Monitor resolves it.
- **STATUS** at any time shows the next Check-in and whether monitoring is healthy.

### Approvals

- An Approval is required when the Risk Score is above threshold, any part of
  the Journey falls outside the Daylight Window, or phone coverage is not full.
- The Approver gets an SMS and a web card, and replies YES or NO. No answer moves
  to the next Fallback, then auto-denies.

### Web console

- **Live Board** for Monitors and Admins. Every Journey underway with its
  Check-ins, flags, Incidents and Undelivered Alerts. Refreshes every 15 seconds;
  turns grey when data is stale.
- **Monitor actions** from the board: acknowledge a flagged Check-in, close a Journey,
  set an Arrival Extension, review risk. Each close or extension needs a written reason.
- **Reports** with Journey totals and a per-Journey table, including Undelivered
  Alerts and outage periods.
- **Settings** for per-Company email, sources and credentials, Fallback contacts
  and watchdog thresholds.
- **Travellers** enrolment and invitations.
- Sign-in is by magic link (Better Auth).

### Reliability

- **Delivery tracking.** Every text and call has a Twilio status callback. An
  alert counts as delivered only on a "delivered" receipt.
- **Retry and channel switch.** An unconfirmed alert is retried by SMS, then
  placed as a voice call, then sent to the next Fallback. If all fail, it becomes
  an **Undelivered Alert**, emailed to Admins and the platform operator.
- **Messaging health check.** Each Company's Twilio setup is tested on a schedule.
  Failure refuses new Journeys until it passes.
- **Recovery after an outage.** Overdue jobs run on restart, oldest first.
  Escalations resume at their next step, and alerts say how long the outage lasted.
- **Duplicate-safe.** Inbound webhooks are deduplicated by message ID, and every
  job is idempotent and state-checked, so running one twice sends one message.

## Screenshots

| Sign in — light | Sign in — dark |
| --- | --- |
| ![Waycheck sign-in page in light theme](docs/img/sign-in-light.png) | ![Waycheck sign-in page in dark theme](docs/img/sign-in.png) |

| Live Board | Reports |
| --- | --- |
| ![Live Board with three underway Journeys: one flagged Check-in, one acknowledged, and a red risk score above the threshold](docs/img/console-live-board.png) | ![Reports page with Journey totals and a per-Journey table](docs/img/console-reports.png) |

| Travellers |
| --- |
| ![Travellers page with the invitation form and Traveller list](docs/img/console-travellers.png) |

## Not yet safe for a real Traveller

Keep these settings until the finish plan in
[`docs/BUILD-PLAN-CONSOLE.md`](docs/BUILD-PLAN-CONSOLE.md) is complete:

- `SMS_PROVIDER` defaults to `fake`. Real sending needs `SMS_PROVIDER=twilio`,
  `WAYCHECK_CREDENTIALS_KEY`, `PUBLIC_BASE_URL`, `MAPS_PROVIDER=google` and the
  Twilio credentials each Company saves in Settings.
- Use test phone numbers only.
- Do not point Waycheck at a real Twilio number, and do not enrol a real
  Traveller, until one tour against a real Twilio number has checked the
  per-Company gateway, the messaging health check and the webhook signature checks.

The Approver's reply path is verified end to end. Monitor acknowledge is in place
(`POST /api/console/journeys/:journeyId/acknowledge`).

## Tech stack

| Layer | Choice |
| --- | --- |
| Framework | Next.js 16.5 (App Router) + React 19.3 |
| Language | TypeScript 6 (strict), zod 4 at every boundary |
| Database | PostgreSQL 19 |
| ORM | Drizzle ORM with the `postgres` driver |
| Durable jobs | pg-boss 12 (on Postgres, no Redis) |
| Auth | Better Auth 1.7 (magic link) |
| UI | Mantine 9 |
| SMS and voice | Twilio, behind a per-Company gateway |
| Email | Resend over SMTP (Mailpit in development) |
| Maps and daylight | Google Maps; sunrise and sunset source |
| Runtime and package manager | Bun |
| Tests and checks | Vitest, ESLint, `tsc --noEmit` |
| Containers | Kiri (`kiri compose`), not Docker Desktop, Colima or OrbStack |
| Mobile shell | Capacitor (`mobile/`) |

## Architecture

Four processes share one Postgres database:

| Process | Command | Role |
| --- | --- | --- |
| `web` | `bun run dev` | Next.js: Console, sign-in, webhooks, API |
| `worker` | `bun run worker` | Job runner: outbox, escalation timers, retries |
| `watchdog` | `bun run watchdog` | Detects a dead worker and raises Degraded Mode |
| `db` | `kiri compose up -d db` | PostgreSQL |

The Watchdog runs independently of the worker on purpose
([ADR 0006](docs/adr/0006-independent-watchdog-and-fail-closed.md)). It alerts
through its own Twilio and email calls, never through the queue it watches.

```
app/            Next.js routes: console, sign-in, enrol, API, dev tools (guarded)
src/
  server/
    domain/     Journey, Check-in and Approval rules; transitions; SMS copy (messages.ts)
    console/    Console data and actions (Live Board, Reports, Settings)
    gateway/    Twilio gateway, FakeGateway for dev and tests
    db/         Drizzle schema and repositories
    jobs/       pg-boss job handlers, idempotent and state-checked
    watchdog/   Watchdog checks and alerts
    crypto/     Sealed per-Company credentials
  worker.ts     Worker entry point
  watchdog.ts   Watchdog entry point
drizzle/        Migrations
mobile/         Capacitor shell
scripts/        seed, sim
docs/           Architecture, database, testing, deployment, ADRs
```

Every state change and the outgoing message that announces it commit in one
transaction (the outbox pattern). One transition function per entity rejects
any edge not in the tables in [`docs/BACKEND.md`](docs/BACKEND.md).

## Documentation

Read in this order:

1. [`GLOSSARY.md`](GLOSSARY.md): the vocabulary. The code and docs use these terms exactly.
2. [`SPEC.md`](SPEC.md): product behaviour.
3. [`docs/adr/`](docs/adr/): decisions already made.
4. [`docs/BUILD-PLAN.md`](docs/BUILD-PLAN.md): what is built, what remains, and in what order.
5. [`CLAUDE.md`](CLAUDE.md): working rules, safety invariants and the full command
   list, then the doc for the area you are touching: [`docs/BACKEND.md`](docs/BACKEND.md),
   [`docs/DATABASE.md`](docs/DATABASE.md), [`docs/FRONTEND.md`](docs/FRONTEND.md),
   [`docs/TESTING.md`](docs/TESTING.md) or [`docs/DEVTOOLS.md`](docs/DEVTOOLS.md).

## Quick start

Postgres and the development tools run in Kiri containers. The application
processes run with Bun.

```bash
bun install
kiri compose up -d db db-test     # Postgres for development and for the tests
cp .env.example .env              # works as shipped for local development
bun run db:migrate
bun run seed                      # a Company, a Monitor, a Traveller, a Fallback
bun run dev                       # web, in one terminal
bun run worker                    # job runner, in a second terminal
bun run watchdog                  # Watchdog, in a third terminal
```

Sign in as `owner@example.com` (Admin) or `monitor@example.com` (Monitor). The
seed creates them without a password; the magic link arrives in Mailpit. Start
Mailpit with `bun run dev:tools` and open `http://127.0.0.1:8025`.

Simulate an inbound text, and watch the fake gateway print every outbound message:

```bash
bun run sim --from +14035550101 --body JOURNEY
```

## Development

The three gates, which CI runs on every push:

```bash
bun run typecheck    # tsc --noEmit
bun run lint         # eslint .
bun run test         # vitest run, with the coverage floor on src/server/domain
```

Other commands: `bun run db:generate`, `bun run db:studio`.

Always run scripts with `bun run <script>`. A bare `bun test` starts Bun's own
runner and skips Vitest.

Safety invariants that a change must not weaken are listed in
[`CLAUDE.md`](CLAUDE.md). A change that does needs an ADR first.

## Contributing

Contributions are welcome: issues, discussion and pull requests.

1. Fork the repo and create a feature branch.
2. Run `bun install` and follow the [Quick start](#quick-start).
3. Write a failing test first for a bug fix or a new behaviour.
4. Keep the three gates green: `bun run typecheck`, `bun run lint`, `bun run test`.
5. Commit as `<type>: <description>`, where type is `feat`, `fix`, `refactor`,
   `docs`, `test`, `chore`, `perf` or `ci`.
6. Open a pull request that describes the change and includes a test plan.

Use the vocabulary in [`GLOSSARY.md`](GLOSSARY.md) and Canadian English in code
comments, docs and UI text.

If you run a check-in programme and something here does not match how your
travellers actually work, that feedback is useful. Open an issue.

## Security

- Secrets come from the environment and are validated at startup. Never commit `.env`.
- Per-Company credentials are sealed at rest with `WAYCHECK_CREDENTIALS_KEY`.
- Phone numbers are logged masked to the last four digits.
- Unknown senders get no reply. Sender identity is the enrolled number only.
- Development tools are guarded and refuse to start in production
  ([`docs/DEVTOOLS.md`](docs/DEVTOOLS.md)).

Do not report vulnerabilities in a public issue. Email the maintainer privately at
[willgomes@gmx.com](mailto:willgomes@gmx.com).

## Licence

Waycheck is released under the **[MIT Licence](LICENSE)**. Copyright © 2026 Will Gomes.
See [`docs/adr/0005-mit-licence.md`](docs/adr/0005-mit-licence.md).

---

<p align="center">
  <em>Pre-launch. Self-host it, extend it, or tell us where it does not match how your travellers work.</em>
</p>
