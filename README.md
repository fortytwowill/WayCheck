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

- **SMS-first.** A Traveller needs a phone that texts and can open a web page to declare a Journey. No app, no login.
- **The promise is that someone is watching.** Every failed send, failed job or
  skipped step leaves a visible record. A failed alert escalates; it never just
  disappears.
- **A separate Watchdog.** A small process, started apart from the job worker,
  detects a dead worker and raises Degraded Mode, texting every Traveller on a
  Journey underway.
- **Fail closed.** A Journey that Waycheck knows it cannot monitor cannot start. If Google
  Maps fails, a Journey cannot be declared. If messaging is down, START is refused.
- **Risk Score from answers, not guesses.** The score counts only what the
  Traveller answers. Outside sources (weather, road conditions, daylight) are
  stored with the check but never add points.
- **Per-Company credentials.** Each Company stores its own Twilio, Resend and
  Maps keys, sealed at rest. Texts go out from that Company's own Twilio account.

## Features

### Travellers (SMS and voice)

- **Enrolment.** An Admin sends a link by text or email. The Traveller fills in a
  short form and gives consent, and the Admin approves it.
- **Declare a Journey** on a web page reached by a texted link: start, destination, departure time, Route,
  hours slept, physical and mental condition, Declared Weather, road conditions,
  driving in the dark, phone coverage and hands-free device.
- **Choose a Route.** Up to three numbered driving Routes with Estimated Duration.
  The chosen Route sets the expected arrival.
- **Check-ins** every hour. A missed text is followed by a Voice Confirmation
  call, answered by pressing 1.
- **Arrival.** "Have you arrived?" YES closes the Journey. NO, or no reply,
  alerts the Monitor.
- **Incident.** Text INCIDENT and pick a type. Check-ins pause until the
  Monitor resolves it.

### Approvals

- An Approval is required when the Risk Score is above the threshold, any part of
  the Journey falls outside the Daylight Window or daylight cannot be confirmed,
  or phone coverage is not full.
- The Approver gets a text and replies YES or NO. No answer moves to the next
  Fallback, then denies.

### Web Console

- **Live Board** for Admins, Monitors and Approvers: every Journey underway, with
  its Check-ins, flags, Incidents and Undelivered Alerts. It refreshes every 15
  seconds and says so in red when its data is stale.
- **Monitor actions** from the board: acknowledge, add time, resolve an Incident,
  close a Journey. All but acknowledge need a written note.
- **Reports** with totals, a timeline per Journey and an Excel workbook.
- **Settings** for each Company's own service credentials, contact lists and
  acknowledgement wait.
- **Travellers** for invitations, approvals and edits.
- Sign-in is by magic link.

### Reliability

- **Delivery tracking.** An alert counts as delivered only on a "delivered" receipt.
- **Escalation.** An unconfirmed or unacknowledged alert climbs from text to voice
  call to the next Fallback. If nobody acknowledges, the Company's Admins and the
  platform operator are emailed.
- **Messaging check.** Each Company's Twilio setup is tested every hour. A failure
  refuses new Journeys until it passes.
- **Duplicate-safe.** Inbound webhooks are deduplicated by message ID, and every
  job is idempotent, so running one twice sends one message.

`STOP`, `STATUS` and an editable Check-in Frequency are planned, not built. The full
status is in the [implementation plan](docs/planning/IMPLEMENTATION-PLAN.md).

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

Keep these settings until "Before the first real Traveller" in the
[implementation plan](docs/planning/IMPLEMENTATION-PLAN.md) is complete:

- `SMS_PROVIDER` defaults to `fake`. Real sending needs `SMS_PROVIDER=twilio`,
  `WAYCHECK_CREDENTIALS_KEY`, `PUBLIC_BASE_URL`, `MAPS_PROVIDER=google` and the
  Twilio credentials each Company saves in Settings.
- Use test phone numbers only.
- Do not point Waycheck at a real Twilio number for real use, and do not enrol a
  real Traveller. One tour (2026-12-25) checked the gateway, messaging check and
  signature checks; `STOP` and creating the first Company in production are still
  missing.

## Tech stack and architecture

TypeScript, Next.js, React, Mantine, PostgreSQL with Drizzle ORM and pg-boss, Better
Auth, Twilio and Google Maps, on Bun. Four processes share one database: `web`,
`worker`, `watchdog` and `db`. The Watchdog runs apart from the worker on purpose
([ADR 0006](docs/adr/0006-independent-watchdog-and-fail-closed.md)).

Versions, hosting, integrations and reasons are in the
[technical requirements](docs/planning/TRD.md). Modules and state machines are in
[`docs/BACKEND.md`](docs/BACKEND.md).

## Documentation

- [`docs/planning/README.md`](docs/planning/README.md): the six planning documents (product, technical, flows, design, schema, implementation plan). Start here.
- [`GLOSSARY.md`](GLOSSARY.md): the vocabulary. The code and docs use these terms exactly.
- [`SPEC.md`](SPEC.md): the detailed behaviour contract.
- [`docs/adr/`](docs/adr/): decisions already made.
- [`AGENTS.md`](AGENTS.md): working rules, safety invariants and the full command list.
- Reference for the area you touch: [`docs/BACKEND.md`](docs/BACKEND.md),
  [`docs/DATABASE.md`](docs/DATABASE.md), [`docs/FRONTEND.md`](docs/FRONTEND.md),
  [`docs/TESTING.md`](docs/TESTING.md), [`docs/DEVTOOLS.md`](docs/DEVTOOLS.md) and
  [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Quick start

Postgres and the development tools run in Kiri containers. The application
processes run with Bun.

```bash
bun install
kiri compose up -d db db-test     # Postgres for development and for the tests
cp .env.example .env              # works as shipped for local development
bun run db:migrate
bun run seed                      # a test Company, its people and Console logins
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

The three gates, which CI runs on every push with a coverage check:

```bash
bun run typecheck    # tsc --noEmit
bun run lint         # eslint .
bun run test         # vitest run
```

Other commands: `bun run db:generate`, `bun run db:studio`.

Always run scripts with `bun run <script>`. A bare `bun test` starts Bun's own
runner and skips Vitest.

Safety invariants that a change must not weaken are listed in
[`AGENTS.md`](AGENTS.md). A change that does needs an ADR first.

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
- Console session tokens are stored only as hashes.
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
