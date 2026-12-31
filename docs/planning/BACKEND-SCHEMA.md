# Backend schema

Checked against `86240ce` on 2026-12-23.

This file owns the tables, relationships, roles and access rules. The source is `src/server/db/schema.ts`. Constraints, indexes and the reasons behind them are in [`docs/DATABASE.md`](../DATABASE.md). State changes are in [`docs/BACKEND.md`](../BACKEND.md).

## What the app stores

- Companies, their people and their contact lists.
- Journeys, the Traveller's answers, Check-ins, Arrival Extensions, Approvals and Incidents.
- Every text and call, with its delivery status, and every Monitor alert.
- What outside sources said about a Journey.
- Encrypted service credentials for each Company.
- Console logins and sessions.
- System health: heartbeats, outages and time zone checks.
- Bug reports.

It does not store payments, live location, or files other than an optional bug-report screenshot.

## Tables

There are 27 tables, counted as the number of `pgTable(` definitions in `src/server/db/schema.ts` and confirmed by 27 distinct `CREATE TABLE` names in `drizzle/`. The job library adds its own tables in a separate `pgboss` schema.

Domain ids are `uuid`. Login ids are `text`. All times are `timestamptz` in UTC. "Required" means `NOT NULL`. Most tables also have `created_at` and `updated_at`; they are left out below.

### company

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | uuid | Yes | Same value as `auth_organization.id` |
| `name` | text | Yes | |
| `time_zone` | text | Yes | IANA name |
| `sms_number` | text | Yes | E.164, unique |
| `monitor_ack_timeout_min` | integer | Yes | 1 to 60, default 5 |

### person

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | uuid | Yes | |
| `company_id` | uuid | Yes | |
| `name` | text | Yes | |
| `email` | text | No | |
| `phone` | text | Yes | E.164, unique in the Company |
| `role` | enum | Yes | `traveller`, `monitor`, `approver` |
| `consent` | enum | Yes | `pending` (default), `granted`, `revoked` |
| `emergency_contact_name`, `_phone`, `_relationship` | text | No | All three or none, sealed |

### journey

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id`, `company_id` | uuid | Yes | |
| `traveller_id`, `monitor_id` | uuid | Yes | The Monitor is fixed at declaration |
| `state` | enum | Yes | `declaring`, `ready`, `underway`, `arrived`, `cancelled`, `expired` |
| `declaration_step` | enum | While declaring | One of the twelve steps |
| `bad_input_count` | integer | Yes | Default 0 |
| `start_point`, `destination` | text | No | Set during declaration |
| `planned_departure`, `expected_arrival` | timestamptz | No | Arrival must be later |
| `route_offer` | jsonb | No | Places and up to three Routes |
| `route_choice` | smallint | No | 1 to 3 |
| `hands_free` | boolean | No | |
| `declared_weather`, `declared_weather_note` | enum, text | No | |
| `declared_road`, `declared_road_note` | enum, text | No | |
| `night_travel`, `phone_coverage` | enum | No | `yes`, `no`, `unsure` |
| `risk_score` | integer | No | 0 to 16 |
| `started_at`, `arrived_at` | timestamptz | No | |
| `arrival_prompt_sent_at`, `arrival_alert_sent_at` | timestamptz | No | Cleared by an Arrival Extension |
| `close_reason` | text | No | `arrived`, `monitor_closed`, `traveller_cancelled`, `no_hands_free`, `idle_timeout`, `not_started`, `bad_input`, `no_routes`, `approval_denied` |
| `closed_by_user_id`, `close_note` | text | When a Monitor closes | Note 1 to 500 characters |
| `arrival_extended_to` | timestamptz | No | Latest Arrival Extension |
| `extension_count` | integer | Yes | Default 0 |
| `last_inbound_at` | timestamptz | Yes | |

A Traveller can have one Journey in `declaring`, `ready` or `underway`. A unique index enforces it.

### declared_condition

The sensitive answers, kept apart from `journey`. One row per Journey.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `journey_id` | uuid | Yes | Primary key |
| `minutes_slept` | text | No | 0 to 1440, sealed |
| `physical_condition`, `mental_condition` | text | No | 1 to 3, sealed |
| `retain_until` | timestamptz | Yes | 365 days after the first answer |

### check_in

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id`, `journey_id` | uuid | Yes | |
| `seq`, `total` | integer | Yes | `seq` is unique in the Journey |
| `due_at` | timestamptz | Yes | |
| `state` | enum | Yes | `scheduled`, `prompted`, `confirmed`, `flagged`, `acknowledged`, `skipped` |
| `reprompted` | boolean | Yes | Default false |
| `prompt_sent_at`, `voice_called_at`, `replied_at`, `flag_alerted_at`, `acknowledged_at` | timestamptz | No | |

### message_log

Every text and call, both directions. Outbound rows are the outbox.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id`, `company_id` | uuid | Yes | |
| `person_id`, `journey_id` | uuid | No | |
| `to_phone` | text | When outbound with no person | Enrolment invitations |
| `direction` | enum | Yes | `inbound`, `outbound` |
| `channel` | enum | Yes | `sms` (default), `voice` |
| `purpose`, `body` | text | Yes | |
| `status` | enum | Yes | `pending`, `sending`, `sent`, `delivered`, `undelivered`, `failed`, `cancelled`, `received` |
| `monitor_alert_id`, `monitor_alert_step` | integer | No | Both or neither |
| `provider_sid`, `dedupe_key` | text | No | Each unique when set |
| `attempts` | integer | Yes | Default 0 |
| `error` | text | No | |

### monitor_alert

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | integer | Yes | Alert reference; Monitors text a bare `ACK` |
| `company_id`, `journey_id`, `subject_id` | uuid | Yes | |
| `purpose` | text | Yes | Missed Check-in, not arrived, Incident, or extension denied |
| `origin_key` | text | Yes | Unique in the Company |
| `arrival_round` | integer | No | |
| `current_step` | integer | Yes | Default 1 |
| `stage` | enum | Yes | `sms`, `sms_retry`, `voice` |
| `ack_due_at` | timestamptz | No | |
| `ever_delivered` | boolean | Yes | Default false |
| `acknowledged_at` with `acknowledged_by_person_id` or `acknowledged_by_user_id` | timestamptz, uuid, text | No | One actor: by text or in the Console |
| `exhausted_at`, `exhaustion_reason` | timestamptz, text | No | `undelivered` or `unacknowledged` |

### arrival_extension

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id`, `journey_id` | uuid | Yes | |
| `seq` | integer | Yes | Unique in the Journey |
| `requested_by_user_id` | text | Yes | |
| `previous_arrival`, `new_arrival` | timestamptz | Yes | New must be later |
| `reason` | text | Yes | 1 to 500 characters |
| `risk_score_before`, `risk_score_after` | integer | No | |

### approval

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id`, `company_id`, `journey_id` | uuid | Yes | |
| `reference` | integer, identity | Yes | The number in the Approver's text, as in `YES 41` |
| `arrival_extension_id` | uuid | For an extension | Unique |
| `departure_at`, `arrival_at`, `reasons` | timestamptz, text | For a departure | One pending departure Approval per Journey |
| `state` | enum | Yes | `pending`, `approved`, `denied`, `withdrawn` |
| `asked_person_id`, `asked_position`, `asked_at` | uuid, integer, timestamptz | No | Who is being asked now |
| `decided_by_person_id`, `decided_at` | uuid, timestamptz | No | |
| `denial_cause` | text | When denied | `approver_no`, `timeout`, `no_approver` |

### incident

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id`, `company_id`, `journey_id` | uuid | Yes | One open Incident per Journey |
| `state` | enum | Yes | `open`, `resolved` |
| `type` | text | No | `breakdown`, `road_closure`, `accident`, `weather_change`, `other` |
| `reported_at` | timestamptz | Yes | |
| `resolved_at`, `resolution` | timestamptz, text | When resolved | `resumed`, `closed`, `arrived` |
| `resolved_by_user_id`, `note` | text | When a Monitor resolves | Note 1 to 500 characters |

### enrolment

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id`, `company_id` | uuid | Yes | |
| `role` | enum | Yes | Default `traveller` |
| `invited_phone`, `invited_email` | text | At least one | |
| `token_hash` | text | Yes | Unique. The token is never stored |
| `token_expires_at`, `link_sent_at` | timestamptz | Yes | |
| `invited_by_user_id` | text | Yes | |
| `state` | enum | Yes | `invited`, `submitted`, `approved`, `rejected`, `cancelled` |
| `name`, `phone`, `email`, `consented_at`, `submitted_at` | text, timestamptz | Once submitted | |
| `emergency_contact_name`, `_phone`, `_relationship` | text | Traveller, once submitted | |
| `duties_accepted_at` | timestamptz | Monitor or Approver, once submitted | |
| `decided_by_user_id`, `decided_at` | text, timestamptz | No | |
| `person_id` | uuid | Once approved | |

### fallback

The two ordered contact lists. Position 1 is the Monitor or Approver.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id`, `company_id`, `person_id` | uuid | Yes | A person appears once per list |
| `ladder` | enum | Yes | `monitor` (default), `approver` |
| `position` | integer | Yes | Above 0, unique in the list |

### company_credential

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `company_id` | uuid | Yes | Primary key |
| `twilio_account_sid` | text | No | |
| `twilio_auth_token_encrypted` | text | No | Sealed |
| `google_maps_key_encrypted` | text | No | Sealed. Geocoding, Routes and Weather |
| `road_alberta_key_encrypted`, `road_saskatchewan_key_encrypted`, `road_manitoba_key_encrypted` | text | No | Sealed |
| `road_bc_enabled` | boolean | Yes | Default false |
| `resend_api_key_encrypted`, `resend_from` | text | No | The key is sealed; the address is not |
| `ai_enabled`, `ai_provider`, `ai_model`, `ai_base_url`, `ai_api_key_encrypted` | boolean, enum, text | No | Ask AI (`docs/adr/0017`); the key is sealed |
| `updated_by` | text | No | |

### ai_conversation

Ask AI conversations (`docs/adr/0017`), private to the Console user who started them in one Company.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | uuid | Yes | Primary key |
| `company_id` | uuid | Yes | Cascade delete with the Company |
| `user_id` | text | Yes | `auth_user.id`; cascade delete |
| `title` | text | Yes | Default `New chat` |
| `created_at`, `updated_at` | timestamptz | Yes | `updated_at` orders the sidebar |

### ai_message

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | uuid | Yes | Primary key |
| `company_id` | uuid | Yes | Cascade delete with the Company |
| `conversation_id` | uuid | Yes | Composite FK to `ai_conversation (company_id, id)`; cascade delete |
| `role` | enum | Yes | `user` or `assistant` |
| `content` | text | Yes | Joined text of the message |
| `parts` | jsonb | Yes | Stored UI message parts |
| `created_at` | timestamptz | Yes | |

### Other tables

| Group | Table | Purpose |
| --- | --- | --- |
| Company | `source_check` | Weather, sun times and road events for one Journey, as JSON |
| Company | `messaging_health` | Latest Twilio check for one Company |
| Platform | `heartbeat` | Last beat of the worker and the Watchdog |
| Platform | `outage` | Periods in Degraded Mode; one open at a time |
| Platform | `tz_baseline` | Time zone offset every process must agree on |
| Platform | `platform_setting` | One row: Watchdog interval and check request |
| Platform | `bug_report` | Reports, screenshot, page, browser and IP address |
| Login | `auth_user`, `auth_session`, `auth_account`, `auth_verification` | Better Auth identity |
| Login | `auth_organization`, `auth_member`, `auth_invitation` | Companies and Console roles. `auth_invitation` is not used by Waycheck's own Enrolment |

## Relationships

```mermaid
erDiagram
  company ||--o{ person : has
  company ||--o{ fallback : orders
  person ||--o{ fallback : "listed in"
  company ||--o| company_credential : stores
  company ||--o{ ai_conversation : has
  ai_conversation ||--o{ ai_message : has
  company ||--o| messaging_health : has
  company ||--o{ enrolment : invites
  enrolment |o--o| person : creates
  person ||--o{ journey : "travels or monitors"
  journey ||--o| declared_condition : has
  journey ||--o| source_check : has
  journey ||--o{ check_in : has
  journey ||--o{ arrival_extension : has
  journey ||--o{ approval : needs
  arrival_extension |o--o| approval : "decided by"
  journey ||--o{ incident : has
  journey ||--o{ monitor_alert : raises
  monitor_alert |o--o{ message_log : "sent as"
  journey |o--o{ message_log : has
  auth_organization ||--o{ auth_member : has
  auth_user ||--o{ auth_member : is
```

`company.id` and `auth_organization.id` hold the same UUID, with no foreign key between them (`scripts/seed.ts`). A Monitor or Approver has both a `person` row, for texts and calls, and an `auth_user` row, for the Console. The two are matched by email.

## Who owns each record

- **A Company** owns 15 tables. `company` is matched by `id`; ten more carry `company_id`; `check_in`, `declared_condition`, `source_check` and `arrival_extension` are owned through their Journey.
- **The platform** owns `heartbeat`, `outage`, `tz_baseline`, `platform_setting` and `bug_report`.
- **A login** belongs to a person and may be a member of several Companies in the schema. Approval gives it one only (`src/server/console/enrolment.ts`).

All 27 tables have row-level security with a policy for the `waycheck_app` role. A Company table shows no rows until the connection carries that Company's id. The owner connection, used for migrations, seeding, the development console and tests, bypasses it (`drizzle/0033_worried_mole_man.sql`, `drizzle/0035_auth_global_rls.sql`).

## Login

1. The person enters an email at `/sign-in`. Better Auth stores a one-use link in `auth_verification`, with its token hashed. It is emailed only when an `auth_user` with that address exists; the answer is the same either way. Nobody can sign up: signing in never creates an `auth_user` (`src/server/auth.ts`).
2. In the browser that asked, the link creates an `auth_session` and sets a cookie. Any other browser is first shown the account's email and asked to continue (`src/server/sign-in-link.ts`), so nobody is signed in to a sender's account unasked. The cookie holds the token; the row holds only its SHA-256 (`src/server/auth-session-storage.ts`).
3. Each Console request looks up the session by that hash, its expiry and the first `auth_member` row (`src/server/console/access.ts`).
4. A person with no membership can sign in but opens nothing.

Approving a Monitor or Approver creates their `auth_user` and `auth_member`. Removing them from a list deletes the membership, so access ends on the next request. An Admin membership is never removed this way.

## Who can view, create, edit and delete

V view, C create, E edit, D delete. "None" means no access. Every Console right is limited to the person's own Company.

| Record | Admin | Monitor | Approver | Traveller, by SMS | Person with an Enrolment link |
| --- | --- | --- | --- | --- | --- |
| Journeys underway | V, E (add time, close) | V, E (add time, close) | V | C, E (own) | None |
| Check-ins | V, E (acknowledge) | V, E (acknowledge) | V | E (answer own) | None |
| Monitor alerts | V, E (acknowledge) | V, E (acknowledge) | V | None | None |
| Incidents | V, E (resolve) | V, E (resolve) | V | C, E (type) | None |
| Arrival Extensions | V, C | V, C | V | None | None |
| Approvals | V | V | V, E (by SMS, when asked) | None | None |
| Condition answers, risk evaluation | V | V | V | C (own) | None |
| Finished Journeys, Reports | V | V | V | None | None |
| Travellers | V, C, E, D (revoke) | V, without email | V, without email or emergency contact | None | None |
| Enrolments | V, C, E (approve, reject, cancel) | None | None | None | E (submit once) |
| Contact lists | V, E, D | None | None | None | None |
| Service credentials | V (saved or not), C, E | None | None | None | None |
| Acknowledgement wait | V, E | None | None | None | None |
| Watchdog interval | V; E only as platform operator | None | None | None | None |

The declaration link (`/journey/<token>`) lets its holder submit one open declaration, including the condition answers, without a login. `message_log.body` keeps an Enrolment or declaration link's token only until the text is sent, failed or cancelled. Reports and bug reports never hold it.

Anyone who can open a page other than sign-in can create a bug report. Nobody can edit or delete a Report, a message or a finished Journey in the interface. `declared_condition` is the only sensitive-answer table.

## When things are deleted

- Almost nothing. Foreign keys between domain tables use `RESTRICT`.
- Removing a Traveller sets `consent` to `revoked`. The row and past Journeys stay.
- Removing a Monitor or Approver deletes their `fallback` row and their `auth_member` row. The `person` row stays.
- Signing out deletes the session.
- `company_credential` and `messaging_health` would be deleted with their Company, but nothing deletes a Company.
- Sessions, accounts and memberships are deleted with their `auth_user`; `bug_report.reporter_user_id` becomes empty.
- `declared_condition.retain_until` records when the sensitive answers should be deleted. The daily `conditions.purge` job deletes the row; the Journey stays.

## Open questions

- How long should messages and finished Journeys be kept? Not decided. Bug reports, screenshots included, are deleted after `BUG_REPORT_RETENTION_DAYS` (default 90).
- How does a person ask for their data to be deleted, given that rows are kept for Reports?
- How is a Company closed and its data removed?
- `SPEC.md` asks for an append-only audit log. Should `message_log` and the state tables count as one?
- May one person hold two roles? `SPEC.md` says yes; the access check accepts one role value.
