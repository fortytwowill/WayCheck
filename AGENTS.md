# Waycheck agent instructions

Journey management by SMS or Prompted Call for people who travel by road. A Traveller declares a Journey, checks in while driving, and the Monitor is alerted when a Check-in or an Arrival is missed. No app to install: the Traveller declares on a web page reached by a texted link (`docs/adr/0016`); everything after that is a text message or a phone call.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Status

What is built, partly built or not started is recorded only in `docs/planning/IMPLEMENTATION-PLAN.md`.

**Not yet safe for real Travellers.** `SMS_PROVIDER` defaults to `fake`, and sending for real takes an explicit `SMS_PROVIDER=twilio` plus credentials. **Leave it as `fake`.** Use test phone numbers only. Do not point Waycheck at a real Twilio number, or enrol a real Traveller, until "Before the first real Traveller" in that plan is complete.

## Source of truth

| File | Read it when |
| --- | --- |
| `docs/planning/PRD.md` | You need what Waycheck does, for whom, and what is out of scope |
| `docs/planning/TRD.md` | You touch the stack, a process, an integration, hosting or secrets |
| `docs/planning/FLOW.md` | You change a screen, a text, a call or a step |
| `docs/planning/DESIGN-BRIEF.md` | You change how something looks or its accessibility |
| `docs/planning/BACKEND-SCHEMA.md` | You touch a table, a role or an access rule |
| `docs/planning/IMPLEMENTATION-PLAN.md` | You start, finish or look for work |

- Read the matching file before a change.
- Update it in the same pull request.
- If a file and the code disagree, the code is what runs. Say so and fix the file.
- Build status lives only in the implementation plan.
- Do not start an open item without its own issue.

## Read order

1. `GLOSSARY.md`: the vocabulary. Use these terms exactly.
2. The planning file that matches the task, from the table above.
3. `SPEC.md`: the detailed behaviour contract. Code and test comments cite its sections, so keep its section names and Reliability numbers.
4. `docs/adr/`: decisions already made. Do not reverse one without asking.
5. The reference for the area you touch: `docs/BACKEND.md`, `docs/DATABASE.md`, `docs/FRONTEND.md`, `docs/TESTING.md`, `docs/DEVTOOLS.md`, `docs/DEPLOYMENT.md`.

## Language

- Canadian English in code comments, docs, UI text and SMS text: colour, centre, licence (noun), travelling.
- Domain names follow the glossary. Identifiers: `traveller`, `monitor`, `journey`, `check_in`, `arrival`. Never use user, driver, employee, trip, ping, manager or contact point for these concepts.
- SMS and UI copy lives in one file per surface, `src/server/domain/messages.ts` for SMS. Never inline copy in handlers.

## Stack

TypeScript (strict), Next.js App Router, Postgres, Drizzle ORM with `postgres` driver, `pg-boss` for durable jobs, zod at every boundary, vitest, Bun (runtime and package manager; coverage runs on Node), containers run by Kiri (`kiri compose`, see "Containers"). Better Auth for sign-in, Mantine v9 for the UI, Twilio for SMS and voice, Google Maps for Routes. Versions and reasons: `docs/planning/TRD.md`.

Process model: `web` (Next.js), `worker` (job runner), `watchdog`, `db`. In development, web, worker and watchdog run on Bun and only the databases and tools run in containers. The Watchdog is started independently of the worker on purpose (`docs/adr/0006`). Development tools: Mailpit, a dev console, Drizzle Studio and a tunnel, all switchable off (`docs/DEVTOOLS.md`).

## Containers

Always use **Kiri** (`kiri`, <https://runkiri.com/>) for every container task, never Docker Desktop, Colima or OrbStack: `kiri compose …` instead of `docker compose …`, and `kiri run|ps|exec|logs|build|pull|images`. The compose file keeps its standard name, `docker-compose.yml`, which `kiri compose` reads. If `kiri` fails, start its daemon (`kiri daemon`) or app; never fall back to another engine. Tools that shell out to `docker` themselves may keep doing so, because Kiri answers the Docker API.

## Commands

These names are fixed in `package.json`. Do not rename them.

```bash
bun run dev            # web
bun run worker         # job runner
bun run watchdog       # Watchdog: detects a dead worker and raises Degraded Mode
bun run test           # vitest run
bun run typecheck      # tsc --noEmit
bun run lint           # eslint .
bun run db:generate    # drizzle-kit generate
bun run db:migrate     # drizzle-kit migrate
bun run seed           # idempotent: Company, Monitor, Fallback, Approver, Traveller, Console logins
bun run sim            # simulate an inbound SMS: bun run sim --from +14035550101 --body START
bun run dev:tools      # kiri compose --profile dev-tools up -d (Mailpit)
bun run db:studio      # drizzle-kit studio
```

Always `bun run <script>`: a bare `bun test` starts Bun's own test runner and skips vitest. `bunx vitest run --coverage` runs on Node.

Before saying work is done, run `bun run typecheck`, `bun run lint` and `bun run test`, and report the observed result.

## Safety invariants

These protect the product promise that someone is watching. A change that weakens one needs an ADR.

1. **No silent failure.** A failed send, a failed job or a skipped step must leave a visible record: a `message_log` row with status `failed`, an error log line, or a thrown error. Never swallow.
2. **Every state change is atomic with its outgoing message.** A transition and the `message_log` row that announces it commit in one transaction (the outbox pattern in `docs/BACKEND.md`).
3. **Jobs are idempotent and state-checked.** A job re-reads the row, exits if the state moved on, and claims work with a conditional update. Running a job twice sends one message.
4. **One transition function per entity.** Journey, Check-in, Approval, Enrolment, outbox message (`message_log.status`) and consent changes all go through `src/server/domain/transitions.ts`. It rejects edges not in the tables in `docs/BACKEND.md`, and a conditional update takes its `where` from the same table.
5. **No real SMS outside the Twilio gateway.** Dev and tests use `FakeGateway`.
6. **Time is injected.** Domain and job code take a `Clock`. Never call `Date.now()` or `new Date()` outside the clock module.
7. **Secrets come from the environment.** Validate at startup. Never log them. Log phone numbers masked to the last four digits.
8. **Unknown senders get no reply.** An inbound text from a number that is not an enrolled person is logged and ignored.
9. **Development tools never reach production.** All dev-only code lives in `src/dev/`, `app/dev/` and `app/api/dev/`, guarded by `assertDevTools()`. Nothing else imports it. Startup fails if `NODE_ENV=production` and `DEV_TOOLS_ENABLED=true`. See `docs/DEVTOOLS.md`.

## Code rules

- Immutable updates. Return new values, do not mutate inputs.
- Files 200 to 400 lines typical, 800 max. Functions under 50 lines. Nesting under 4 levels.
- Handle errors explicitly at each boundary. Validate external input with zod before use.
- Named constants for every threshold and delay, in `src/server/config.ts`. No magic numbers.
- No `console.log` in committed code. Use the logger in `src/server/log.ts`.
- Parameterised queries only, through Drizzle.

## Tests

Bug fix starts with a failing test that reproduces it. New behaviour starts with a failing test. Aim for 80% coverage on `src/server/domain`. Every test carries a card, see `docs/TESTING.md`.

## Git

- Commit messages: `<type>: <description>` with type feat, fix, refactor, docs, test, chore, perf or ci.
- Do not commit or push unless asked. A pull request summary covers the whole branch and includes a test plan.
- Licence: MIT.

## Skill routing

When the user's request matches an available skill, invoke it via the Skill tool. Route only to skills in the session's available-skills list; answer directly for quick questions or small scoped edits.

Key routing rules:

- Product ideas/brainstorming → invoke /office-hours
- Strategy/scope → invoke /plan-ceo-review
- Architecture → invoke /plan-eng-review
- Design system/plan review → invoke /design-consultation or /plan-design-review
- Full review pipeline → invoke /autoplan
- Bugs/errors → invoke /investigate, unless one read-only check confirms the cause and a narrow fix (then fix it and run the focused test)
- QA/testing site behaviour → invoke /qa or /qa-only
- Code review/diff check → invoke /review
- Visual polish → invoke /design-review
- Ship/deploy/PR → invoke /ship (merge + deploy: the user types /land-and-deploy)
- Save progress → invoke /context-save
- Resume context → invoke /context-restore
- Author a backlog-ready spec/issue → invoke /spec

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
