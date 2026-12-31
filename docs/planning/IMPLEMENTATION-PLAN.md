# Implementation plan

Checked against `86240ce` on 2026-12-23.

This is the only file that records what is built, partly built or not started. It replaces `docs/archive/BUILD-PLAN.md` and `docs/archive/BUILD-PLAN-CONSOLE.md`.

> Waycheck is not yet safe for real Travellers. Keep `SMS_PROVIDER=fake`, use test phone numbers only, and do not enrol a real Traveller until "Before the first real Traveller" below is complete.

## Rule (one step at a time, test, then next)

1. Take one open item. Give it its own issue.
2. Write a failing test, then the change.
3. Run `bun run typecheck`, `bun run lint` and `bun run test`. All must pass.
4. Update the planning file that owns the topic, and this file, in the same pull request.
5. Only then start the next item.

"Done" below means that code and tests exist. The tests were read, not run, for this file.

## Where the project is now

The whole product loop exists in code and is tested against a fake gateway: declaration, Routes, Approval, Check-ins, Voice Confirmation, Arrival, Incidents, alerts, Watchdog, Console and Enrolment. It has never been deployed (`docs/DEPLOYMENT.md`). A tour on 2026-12-25 proved texts and calls on a real Twilio number (issue #61), before the changes of PR #65.

| Feature | Status | Evidence |
| --- | --- | --- |
| Declaration in twelve steps | Done | `src/server/domain/declaration.ts`, `tests/integration/declaration.test.ts` |
| Declaration on a web form, from a temporary link | Done, the only way to declare (`docs/adr/0016`) | `src/server/inbound/declaration-web.ts`, `app/journey/[token]/`, `tests/integration/declaration-web.test.ts` |
| Numbered Routes | Done | `src/server/sources/route-offer.ts`, `tests/integration/declaration-web.test.ts` |
| Risk Score | Done | `src/server/domain/risk-score.ts`, `tests/unit/risk-score.test.ts` |
| Daylight Window gate and Approval before departure | Done | `src/server/inbound/departure-gate.ts`, `tests/integration/departure-approval.test.ts` |
| Approval of an Arrival Extension by Risk Score | Done | `src/server/approval-flow.ts`, `tests/e2e/approval.test.ts` |
| Check-ins and Voice Confirmation | Done | `src/server/jobs/handlers/checkin-window.ts`, `tests/integration/checkin.test.ts` |
| Arrival | Done | `src/server/jobs/handlers/arrival-prompt.ts`, `tests/integration/arrival.test.ts` |
| Incidents | Done | `src/server/inbound/incident-flow.ts`, `tests/integration/incident.test.ts` |
| Monitor alerts, `ACK` by text and Fallbacks | Done | `src/server/monitor-alerts.ts`, `tests/integration/monitor-alert.test.ts` |
| Watchdog and Degraded Mode, with Admin email | Done | `src/server/watchdog/cycle.ts`, `tests/integration/watchdog.test.ts` |
| Hourly messaging check | Done; failure and recovery seen against Twilio (issue #61) | `src/server/jobs/handlers/messaging-check.ts`, `tests/integration/messaging-check.test.ts` |
| Per-Company Twilio credentials used to send | Done; texts and a call sent through Twilio (issue #61) | `src/server/gateway/twilio-gateway.ts`, `tests/integration/twilio-gateway.test.ts` |
| Twilio webhooks with signature checks | Done; delivery receipt and refused signature seen with Twilio (issue #61) | `src/server/gateway/twilio-webhook.ts`, `tests/integration/twilio-webhook.test.ts` |
| Live Board and Monitor actions | Done | `app/console/live-board/`, `tests/integration/live-board.test.ts` |
| Reports and Excel workbook | Partly done: no Incidents, and departure Approvals only as counts | `src/server/domain/report-workbook.ts`, `tests/integration/reports.test.ts` |
| Enrolment | Done | `src/server/console/enrolment.ts`, `tests/integration/enrolment.test.ts` |
| Settings | Partly done: thresholds and most timers are not editable | `app/console/settings/`, `tests/integration/console-settings.test.ts` |
| Ask AI | Done: Company-configured read-only assistant page with saved per-user conversations, Markdown answers and Traveller disclosure shown when enabled | `app/console/assistant/`, `app/api/console/ask-ai/route.ts` |
| Bug report | Done | `src/components/bug-report-footer.tsx`, `tests/integration/bug-report.test.ts` |
| Phone shell for testing | Done | `mobile/` |
| `STOP`, `STATUS` | Not started | No handling in `src/server/domain/reply.ts` |
| Editable Check-in Frequency | Not started | Fixed at 60 minutes in `src/server/domain/schedule.ts` |
| CSV output | Not started | None in `src/` or `app/` |
| Retention job for the condition answers | Done | `src/server/jobs/handlers/conditions-purge.ts`, `tests/integration/conditions-purge.test.ts` |
| Production deployment | Not started | `docs/DEPLOYMENT.md` |

### Before the first real Traveller

These block real use, in this order.

1. **First Company and Admin in production.** Only `scripts/seed.ts` creates them, and it must not run in production. Accept: a documented, repeatable command or screen creates one Company, its organization with the same id, and one Admin.
2. **One tour against a real Twilio number.** Done 2026-12-25 (issue #61). Not tried on a phone since PR #65: the link-only declaration, bare `ACK`, `ABORT`, the "did not recognize" replies. Not tested: `STOP`, Incidents, an Approver answer, Fallbacks, Degraded Mode, Monitor enrolment, production setup.
3. **`STOP`.** See step 4.

## Steps 1 to 6

### Step 1: project on a test link

**Status:** Partly done.

**What goes in:** the repository, `.env` copied from `.env.example`, Kiri and Bun.

**What comes out:** Waycheck running locally, and later at a private HTTPS address.

**How to test it:**

```bash
bun install
kiri compose up -d db db-test
cp .env.example .env
bun run db:migrate
bun run seed
bun run dev
curl http://127.0.0.1:3000/api/health
```

The health check answers 200 with `"database":"up"`. `kiri compose --profile tunnel up -d tunnel` gives a temporary public HTTPS address.

**What is left:**

- A shared test link. No host is chosen.
- The production stack has not been run on a server.

### Step 2: database and login

**Status:** Partly done.

**What goes in:** `src/server/db/schema.ts`, `drizzle/`, `src/server/auth.ts`.

**What comes out:** 27 tables with row-level security, magic-link sign-in and three roles.

**How to test it:**

```bash
bun run db:migrate
bun run dev:tools
bun run test tests/integration/console-access.test.ts
```

Sign in at `http://localhost:3000/sign-in` as a seeded user from `scripts/seed.ts`. The link arrives in Mailpit.

**What is left:**

- The HTTPS cookie and the first Company and Admin (items 1 and 2 above).
- Production credentials rotation: changing `WAYCHECK_CREDENTIALS_KEY` makes saved credentials unreadable, and there is no re-sealing tool.
- Single sign-on and several roles per person, both in `SPEC.md` and not started.

### Step 3: main user path

**Status:** Done. A Journey was run on a real phone on 2026-12-25; the changes of PR #65 have not been tried on one.

**What goes in:** texts from an enrolled Traveller.

**What comes out:** a Journey from `JOURNEY` to `ARRIVED`, with alerts when the Traveller is silent.

**How to test it:** run `bun run worker` and `bun run watchdog` in their own terminals, then:

```bash
bun run test tests/e2e/full-journey.test.ts
bun run sim --from <traveller number from scripts/seed.ts> --body JOURNEY
```

The simulator prints the queued reply, and the worker prints each text it would send.

**What is left:**

- A phone check of the link-only declaration, bare `ACK`, `ABORT` and the "did not recognize" replies.
- The Traveller's welcome email says "press any key" on the call, but only 1 confirms (`src/server/domain/messages.ts`, `app/api/voice/checkin/route.ts`).
- Approver duties and welcome texts describe Approval only for added time, not for departures (`app/enrol/[token]/EnrolForm.tsx`).

### Step 4: remaining features

**Status:** Partly done.

**What goes in:** the open items below, each as its own issue.

**What comes out:** the rest of `SPEC.md`.

**How to test it:** each item's acceptance line, plus:

```bash
bun run typecheck
bun run lint
bun run test
```

**What is left:**

| Item | Detail and acceptance |
| --- | --- |
| `STOP` | Ends all texts and tells the Monitor and the Admins (`SPEC.md`, "Journey lifecycle" 1). Accept: consent becomes `revoked`, nothing more is sent, both are told once, and a Journey underway is handled by a rule the owner has set |
| `STATUS` | Replies with the next Check-in time and whether monitoring is healthy (`SPEC.md`, Reliability 6). Accept: correct answer when underway, with no Journey, during an Incident and during an outage |
| Check-in Frequency table | Editable per Company, one step tighter above the Risk Score threshold (`SPEC.md`, "Journey lifecycle" 7). Accept: today's schedule is the default, and a high score tightens it |
| Rest-stop Check-in | One every 4 hours on Journeys over 6 hours |
| CSV Report | The on-screen Report as CSV. Accept: same rows and period as the workbook |
| Incidents and departure Approvals in Reports | `SPEC.md` "Reports" lists Incidents. The workbook sheets are Summary, Journeys, Check-ins, Messages, Arrival Extensions and Outages. `src/server/domain/report.ts` also lacks labels for Incident and departure messages, so their raw names show |
| Configurable thresholds and timers | Risk weights and threshold, Break Allowance, reply windows, Approval timeout and start expiry per Company (`SPEC.md`, "Company configuration"). Today they are constants or environment values |
| Approver message delivery | An Approval request is not tracked, retried or called when undelivered (`src/server/domain/delivery.ts`). Silence is covered by the 15-minute timeout |
| Approval visible in the Console | `SPEC.md` "Journey lifecycle" 5 asks for a web card. The board shows a badge for extensions only and no Journey that has not started |
| Road Conditions and Daylight Window shown to the Traveller | `SPEC.md`, "Journey lifecycle" 3 and 4. The Route list has neither; sun times appear only in Approval texts |
| Risk Score in the start confirmation | An open item from the archived plan. The text gives the Check-in times and the Monitor only |
| Outage wording in late alerts | "Delayed by an outage from … to …" (`SPEC.md`, Reliability 5) |
| Hand a live Journey to another Monitor | A Journey keeps the Monitor it was declared with |
| Numbers outside North America | `src/server/domain/phone.ts` accepts `+1` only. Needed for the first Company elsewhere |
| PIN against a forged sender | Accepted risk for version 1 |
| Console login for several Companies | A person has a Console login in one Company only: approving them in a second is refused until they give another email address (`src/server/console/enrolment.ts`). The owner of an address is not asked to accept a membership |
| Test tools | A mock maps and weather server, a stub dead-man endpoint and Playwright (`docs/DEVTOOLS.md`) |

Known gap in tests: `docs/archive/BUILD-PLAN-CONSOLE.md` says no test drives a late `OK` that confirms an acknowledged Check-in end to end. `tests/integration/journey-loop.test.ts` covers a nearby case, where the `OK` answers a newer prompt.

### Step 5: errors, security and speed

**Status:** Partly done.

**What goes in:** failure cases, access rules and load.

**What comes out:** visible failures, separate Companies and acceptable response times.

**How to test it:**

```bash
bun run test tests/integration/watchdog.test.ts
bun run test tests/integration/outbox.test.ts
bunx vitest run --coverage
bun run build
```

Coverage must stay at 80% of lines or more on `src/server/domain` (`vitest.config.ts`).

**What is left:**

- A second worker replica with its own heartbeat. All workers write the row named `worker`, so one can hide another's death (`src/server/db/repo/watchdog.ts`).
- Browser end-to-end tests. View tests cover error pages and links only.
- A measured load target. `docs/adr/0012-bun-runtime-and-package-manager.md` has laptop measurements, not a target.

### Step 6: launch and roll back

**Status:** Not started.

**What goes in:** a host, a domain, an HTTPS proxy, `.env.production` and a database backup.

**What comes out:** a running production stack and a tested way back.

**How to test it:** from [`docs/DEPLOYMENT.md`](../DEPLOYMENT.md):

```bash
P="kiri compose --env-file .env.production -f docker-compose.prod.yml"
$P --profile migrate build
$P up -d db
$P --profile migrate run --rm migrate
$P up -d web worker watchdog
curl http://127.0.0.1:3000/api/health
```

To roll back, set `WAYCHECK_TAG` to the previous tag and run `$P up -d --no-build web worker watchdog`. The schema does not roll back. If a migration was not additive, restore the dump taken before it.

**What is left:**

- Everything under "Before the first real Traveller".
- A restore drill, scheduled backups and a place to keep them.
- Google Maps keys and limits (issue #67; `docs/DEPLOYMENT.md`, "Google Maps").
- `DEADMAN_URL` pointed at a real service, and a test that it raises an alarm.
- The switch to `SMS_PROVIDER=twilio`, which also needs `WAYCHECK_CREDENTIALS_KEY`, `PUBLIC_BASE_URL` and `MAPS_PROVIDER=google`. Set `TWILIO_STATUS_CALLBACK_URL` too, or no alert can be confirmed as delivered.
- Removing the "not yet safe" warnings, only after the owner agrees.

## Open questions

- Does `STOP` close a Journey underway, or alert the Monitor and leave it open?
- Which items in step 4 are required for launch?
- What load and response time are good enough?
- Who is on call when the Watchdog or the dead-man service raises an alarm?
