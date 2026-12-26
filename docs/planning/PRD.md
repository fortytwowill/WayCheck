# Product requirements

Checked against `86240ce` on 2026-12-23.

This file owns what Waycheck does, for whom, and what is out of scope. The detailed behaviour contract is [`SPEC.md`](../../SPEC.md). Terms are defined in [`GLOSSARY.md`](../../GLOSSARY.md). What is built is recorded only in [IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md).

> Waycheck is not yet safe for real Travellers. Keep `SMS_PROVIDER=fake`, use test phone numbers only, and do not enrol a real Traveller.

## Name and idea

**Waycheck** is journey management by SMS or phone call for people who travel by road. A Traveller declares a Journey on a web form, checks in while on the road, and the Monitor is alerted when a Check-in or an Arrival is missed. The Traveller installs nothing.

The promise is that someone is watching. A failure must be visible, never silent, and a Journey that cannot be monitored must not start (`AGENTS.md`, "Safety invariants").

Waycheck is open source under the MIT licence and serves many Companies from one installation. Each Company's data is separate.

## Who uses it and what they need

| Person | How they use Waycheck | What they need |
| --- | --- | --- |
| Traveller | SMS, voice calls and a temporary web form, no login | To declare a Journey, confirm they are safe with one short reply, and know who is watching |
| Monitor | SMS, voice calls and the Console | To be told quickly when a Traveller is silent, with the number to call, and to record what happened |
| Fallback | Same as the Monitor or Approver above them | To be tried in order when the person above does not respond |
| Approver | SMS, and a read-only Console | To approve or refuse a higher-risk Journey or Arrival Extension with YES or NO |
| Admin | Console | To invite people, approve Enrolments, save service credentials and order the contact lists |
| Platform operator | Server environment, plus an Admin login | To run the installation and be told when an alert reached nobody |

A Fallback is not a separate role. It is a person with the `monitor` or `approver` role below the top of a list (`src/server/db/schema.ts`, table `fallback`).

## Problem today

A Company with people driving alone needs to know they are still fine (Inferred from `docs/archive/BUILD-PLAN.md`, "Context"). What Companies use today instead, and how often it fails, is not recorded in the repository: Not decided.

## Features (most to least important)

The status of each feature is in [IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md). The order below is Inferred from `SPEC.md` and `AGENTS.md`; the owner has not ranked the features.

1. **Declare a Journey.** `JOURNEY` is answered with a temporary link to a web form. Twelve steps: start, destination, departure, Route, hours slept, physical condition, mental condition, weather, roads, driving in the dark, phone coverage, hands-free device (`src/server/domain/declaration.ts`).
2. **Check-ins with escalation.** A text, then a Voice Confirmation call, then an alert to the Monitor (`src/server/jobs/handlers/`).
3. **Arrival.** Waycheck asks "Have you arrived?" at the expected time. NO, or silence, alerts the Monitor.
4. **Monitor alerts that keep climbing.** SMS, one SMS retry when delivery fails, a voice call, then the next Fallback, until someone acknowledges. If nobody does, the Company's Admins and the operator are emailed (`src/server/monitor-alerts.ts`).
5. **Watchdog and Degraded Mode.** A separate process notices a dead worker, overdue jobs or a dead database, and tells Travellers, Monitors and Admins (`src/server/watchdog/cycle.ts`).
6. **Fail closed.** START is refused while an outage is open or the Company's messaging check fails. With no usable Route the form says so and the Journey cannot be declared.
7. **Live Board.** Every Journey underway, most urgent first, with the health of the system (`app/console/live-board/`).
8. **Monitor actions.** Acknowledge, add time (Arrival Extension), resolve an Incident, close a Journey. The last three need a written note of 1 to 500 characters.
9. **Numbered Routes.** Up to three driving Routes. The chosen one sets the expected arrival (`docs/adr/0014-the-route-sets-the-expected-arrival.md`).
10. **Risk Score and Approval.** A score from 0 to 16 from the Traveller's answers only. Approval is needed above 5, outside the Daylight Window, when sun times cannot be confirmed, or when phone coverage is not full.
11. **Incidents.** `INCIDENT` alerts the Monitor and pauses Check-in and arrival timers until the Monitor resolves it.
12. **Enrolment.** Invitation, form with consent, Admin approval, for Travellers, Monitors and Approvers.
13. **Per-Company settings and credentials.** Twilio, Google Maps, road feeds and Resend keys, sealed at rest.
14. **Reports.** Totals, a table, a timeline per Journey and an Excel workbook.
15. **Bug reports** to the platform operator from every page except sign-in.

Planned and not built: `STOP`, `STATUS`, an editable Check-in Frequency table, CSV output, and the other open items in [IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md).

## Out of scope

- An app or a web login for the Traveller. `mobile/` is a shell that shows the web Console for device testing, not a Traveller app (`mobile/README.md`).
- Journeys that span several days. Each day is a new Journey (`docs/adr/0002-one-journey-per-daylight-window.md`).
- Languages other than English (`SPEC.md`, "Scope").
- Phone numbers outside the North American Numbering Plan (`src/server/domain/phone.ts`).
- Places outside Canada: place lookup is limited to Canada (`src/server/sources/routes.ts`).
- Payments. There is no payment code.
- Protection against a forged sender number. It is an accepted version 1 risk; a PIN may come later (`SPEC.md`, "Escalation ladders").
- Live location tracking. No location is collected from the Traveller's phone.

## Success signal

**No missed Check-in goes unnoticed: every flagged Check-in is acknowledged by a person or ends as an Undelivered Alert, and at least 95% are acknowledged within 15 minutes.**

Working target, chosen on 2026-12-23 and not yet measured. Change it here once real use shows it is wrong.

- **How to measure:** for each flagged Check-in, the time from `flag_alerted_at` to `acknowledged_at` in the `check_in` table (`src/server/db/schema.ts`). A flagged Check-in with neither an acknowledgement nor an Undelivered Alert is a failure of the product, and the target for those is zero.
- **Why this one:** the promise is that someone is watching. The number of Journeys or texts does not show that.
- **Before launch:** not measured in the 2026-12-25 tour against a real Twilio number (issue #61); measure it in a later tour. It does not replace the launch blockers in [IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md).

## User stories

1. As a Traveller, I text `JOURNEY` and fill in a short web form so that someone knows my route and arrival time.
2. As a Traveller, I reply `OK` at a Check-in, or press 1 on a call, so that my Monitor is not alerted.
3. As a Traveller, I text `INCIDENT` when something goes wrong so that my Monitor calls and the Check-ins pause.
4. As a Traveller, I text `ABORT` before I start so that nobody expects me.
5. As a Monitor, I get a text with the Traveller's name, Journey and number when a Check-in is missed, so that I can call at once.
6. As a Monitor, I text `ACK`, or press Acknowledge on the Live Board, so that Waycheck stops trying other people.
7. As a Monitor, I add time or close a Journey with a note so that the record shows what the Traveller told me.
8. As an Approver, I get the reasons an Approval is needed and answer YES or NO by text.
9. As an Admin, I invite people, approve what they send, and order who is tried first.
10. As an Admin, I save my Company's own service keys, and nobody can read them back.
11. As any Console role, I open a Report for a period and download the workbook.
12. As the platform operator, I am emailed when an alert reached nobody.

## Open questions

- Which Companies or sectors come first, and what do they use today?
- Is the feature order above the owner's order?
- Must `STOP` and `STATUS` exist before the first real Traveller, or can they follow?
- Will Waycheck be offered as a hosted service, or only self-hosted?
