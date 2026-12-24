# Planning documents

Checked against `86240ce` on 2026-12-23.

Six documents that describe Waycheck for a person or an AI about to change it. They were written from the source code. Together they are enough to work without guessing; where the owner has not decided something, they say "Not decided".

> Waycheck is not yet safe for real Travellers. Keep `SMS_PROVIDER=fake` and use test phone numbers only.

| File | What it answers |
| --- | --- |
| [PRD.md](PRD.md) | What Waycheck does, for whom, and what is out of scope |
| [TRD.md](TRD.md) | Stack, processes, hosting, integrations, sensitive data and reasons |
| [FLOW.md](FLOW.md) | Every screen, text, call and step |
| [DESIGN-BRIEF.md](DESIGN-BRIEF.md) | Colours, fonts, spacing, usability and states |
| [BACKEND-SCHEMA.md](BACKEND-SCHEMA.md) | Tables, relationships, roles and access |
| [IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md) | What is built, what is left, and how to test each step |

## How this relates to the other docs

| Document | Role |
| --- | --- |
| [`GLOSSARY.md`](../../GLOSSARY.md) | Owns the words. These files use its terms |
| [`SPEC.md`](../../SPEC.md) | Detailed behaviour contract. Says what must happen, not what is built |
| [`AGENTS.md`](../../AGENTS.md) | Rules for coding agents, commands and safety invariants. `CLAUDE.md` only imports it |
| [`docs/adr/`](../adr/) | Lasting decisions and their reasons |
| [`BACKEND.md`](../BACKEND.md), [`DATABASE.md`](../DATABASE.md), [`FRONTEND.md`](../FRONTEND.md) | Detailed references for code |
| [`TESTING.md`](../TESTING.md), [`DEVTOOLS.md`](../DEVTOOLS.md), [`DEPLOYMENT.md`](../DEPLOYMENT.md) | How to test, develop and deploy |
| [`docs/archive/`](../archive/) | Old build plans, kept as history only |

## Consistency check

### Where documents or code still disagree

The code is what runs. In each row the owner must decide whether to change the code or the contract.

| Topic | Document says | Code does |
| --- | --- | --- |
| Joining | `SPEC.md`, "Journey lifecycle" 1: first text asks for YES | A link, a form with consent and an Admin's approval (`src/server/console/enrolment.ts`) |
| `STOP`, `STATUS` | `SPEC.md`: both work | No handling (`src/server/domain/reply.ts`) |
| Approval | `SPEC.md`, "Journey lifecycle" 5: a text and a web card | Text only (`src/server/approval-flow.ts`) |
| Extension past sunset | `SPEC.md`, "Journey lifecycle" 8: needs Approval | Only the Risk Score is checked (`src/server/console/journey-actions.ts`) |
| Unacknowledged Approver alert | `SPEC.md`, Reliability 2: retried, then called | Only the Approval timeout moves it on (`src/server/domain/delivery.ts`) |
| Failed weather or daylight source | `SPEC.md`, Reliability 9: stored only | Missing sun times also require Approval (`src/server/domain/departure-approval.ts`) |
| Check-in Frequency, thresholds, timers | `SPEC.md`, "Company configuration": editable per Company | Constants or environment values (`src/server/config.ts`), except the acknowledgement wait |
| Late alerts after an outage | `SPEC.md`, Reliability 5: say "delayed by an outage" | No such wording (`src/server/domain/messages.ts`) |
| Stale Live Board | `SPEC.md`, Reliability 7: turns grey | Turns red (`src/server/domain/live-board.ts`) |
| Reports | `SPEC.md`, "Reports": CSV, and Incidents | Excel workbook, no Incidents (`src/server/domain/report-workbook.ts`) |
| Period picker | `SPEC.md`, "UI": calendar dialog | Two date fields (`app/console/reports/ReportsView.tsx`) |
| Bug report link | `SPEC.md`, "UI": every page | Hidden on `/sign-in` (`src/components/bug-report-footer.tsx`) |
| Several roles per person | `SPEC.md`, "Roles and auth": allowed | One role value (`src/server/console/access.ts`) |
| Worker replicas | `SPEC.md`, "Stack": at least two | One in `docker-compose.prod.yml`, and one shared heartbeat row |
| UI copy | `AGENTS.md`, "Language": one file per surface | UI text sits in each component; only SMS has its file |
| Voice Confirmation key | Welcome email in `src/server/domain/messages.ts`: "press any key" | Only 1 confirms (`app/api/voice/checkin/route.ts`) |

### What is missing to build without guessing

- The rule for a Journey underway when the Traveller texts `STOP`.
- The wording and content of a `STATUS` reply.
- The default Check-in Frequency table above the Risk Score threshold.
- How the first Company and Admin are created in production.
- What the retention job deletes, and how long messages and bug reports are kept.
- The production host, domain, proxy and dead-man service.

### What is still open for the owner

- The first Companies to serve.
- The three design words and any reference apps.
- Who does the real Twilio tour, and with which account.
- Which open items in [IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md), step 4, are required for launch.
- The full lists are under "Open questions" at the end of each file.

## Maintenance rule

When the app changes, update the matching document in the same pull request. Build status changes only in [IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md). When a disagreement above is settled, remove its row.
