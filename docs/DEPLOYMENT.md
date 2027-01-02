# Deployment

Waycheck is not yet safe for real Travellers (`AGENTS.md`). Deployment status and what
blocks launch are in `docs/planning/IMPLEMENTATION-PLAN.md`. This is how the production
stack is built and run.
One image runs `web`, `worker` and `watchdog` on Bun; Postgres runs beside them.
Everything is driven by Kiri (`kiri compose …`), never Docker Desktop, Colima or
OrbStack. Why Bun, and why the image carries its own time zone files:
`docs/adr/0012-bun-runtime-and-package-manager.md`.

Files: `Dockerfile`, `.dockerignore`, `docker-compose.prod.yml`. Every command
below runs from the repository root with this prefix:

```bash
P="kiri compose --env-file .env.production -f docker-compose.prod.yml"
B=~/waycheck-backups # outside the checkout: images are built from everything in it
mkdir -p "$B" && chmod 700 "$B"
```

## `.env.production`

Never committed (`.gitignore` covers `.env*`, `.dockerignore` keeps it out of the
image). Compose reads it for the variables in `docker-compose.prod.yml`, and every
app container gets it through `env_file`.

| Key                                                                   | Value                                                                                                                            |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `WAYCHECK_TAG`                                                        | image tag to build or run, for example the commit hash                                                                           |
| `POSTGRES_PASSWORD`                                                   | database owner password, for the migrate service                                                                                 |
| `APP_DB_PASSWORD`                                                     | password of the app login `waycheck_app` (`openssl rand -hex 24`)                                                                |
| `AUTH_DB_PASSWORD`                                                    | password of the sign-in login `waycheck_auth` (`openssl rand -hex 24`)                                                           |
| `WORKER_DB_PASSWORD`                                                  | password of the queue login `waycheck_worker` (`openssl rand -hex 24`)                                                           |
| `BETTER_AUTH_SECRET`                                                  | at least 32 characters (`openssl rand -hex 32`). Also signs declaration links: changing it voids open ones                                                                                  |
| `WAYCHECK_CREDENTIALS_KEY`                                            | required, at least 16 characters; `openssl rand -base64 32`. Seals Company credentials and sensitive data; see "The credentials key"|
| `BUG_REPORT_RETENTION_DAYS`                                           | optional; days a bug report is kept, 90 when unset, at least 30                                                                 |
| `OPERATOR_EMAIL`                                                      | where Undelivered Alerts go. To sign in, this address needs a Console user like anybody else                                    |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` | Resend: `smtp.resend.com`, `465`, `true`, `resend`, the API key (ADR 0009)                                                       |
| `MAIL_FROM`                                                           | sender address on a domain verified in Resend                                                                                    |
| `PUBLIC_BASE_URL`                                                     | the HTTPS address users reach                                                                                                    |
| `BUG_REPORT_PROXY_SECRET`                                             | at least 32 random characters; generate with `openssl rand -hex 32`, shared with the HTTPS proxy                                 |
| `DEADMAN_URL`                                                         | external dead-man ping; the Watchdog warns when unset                                                                            |
| `SENTRY_DSN`                                                          | optional: the DSN of your own Sentry project. Errors from `web`, `worker` and `watchdog` are reported there; unset sends nothing |
| `SMS_PROVIDER`                                                        | `fake` until "Before the first real Traveller" in the implementation plan is complete                                                                                        |
| `MAPS_PROVIDER`                                                       | `google` for real Routes, required with `SMS_PROVIDER=twilio`; unset means `fake`. See "Google Maps"                             |

`NODE_ENV=production` and `DEV_TOOLS_ENABLED=false` are set in the compose file
and cannot be overridden by the env file. So are blank values, in `web`, `worker`
and `watchdog`, for `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `AUTH_DB_PASSWORD`,
`WORKER_DB_PASSWORD` and the `MIGRATION_` URLs: only `db` and `migrate` receive
the database owner's secrets. A new owner secret in the env file needs the same
blank line. The web service publishes port 3000 on
`127.0.0.1` only (`WEB_PORT` changes host port); whatever terminates HTTPS on
the host forwards to it. Generate `BUG_REPORT_PROXY_SECRET` with
`openssl rand -hex 32` and configure that same value in the web environment
and the HTTPS proxy's secret store. For every request under `/api/`, the proxy
must overwrite `X-Real-IP` with the connecting client's address (behind a
Cloudflare Tunnel, see below) and overwrite `X-Waycheck-Proxy-Secret` with the
shared secret; never pass either client-supplied header through.

Where the proxy sits behind a Cloudflare Tunnel, its TCP peer is `cloudflared`,
not the visitor. Then set `X-Real-IP` from `CF-Connecting-IP`, which Cloudflare
sets at its edge, not from the peer address. Trust `CF-Connecting-IP` only when
the proxy listener is reachable solely by `cloudflared` (loopback or a private
Docker network). Any other peer must have that header dropped, or a caller could
forge it. Setting `X-Real-IP` from the peer behind a tunnel gives every visitor
one rate-limit bucket.

Production rejects bug reports with a missing or
incorrect proxy secret and refuses to start without the configured secret. Crash
reports and sign-in requests are accepted without the two headers, but then every
visitor shares one rate limit instead of having their own. Local development
without that secret stores the IP as `unknown` rather than trusting the
client-supplied address. Next.js does not expose the network peer address in a
Route Handler, so it cannot safely derive the IP itself.

`next.config.ts` sends the security headers with every answer: a Content Security
Policy, `X-Frame-Options: DENY`, `X-Content-Type-Options`, `Referrer-Policy`,
`Permissions-Policy` and `Strict-Transport-Security` (one year, this host only).
The proxy must pass them through unchanged. A page that loads something from
another origin needs that origin added to the policy first.

No route reads a body over 4 MiB (`src/server/config.ts`), so the proxy can refuse
anything larger.

## A database on another machine

The bundled `db` service is reached over the compose network and needs no TLS.
For a database elsewhere, put `?sslmode=verify-full` on every database URL
(`DATABASE_URL`, `AUTH_DATABASE_URL`, `WORKER_DATABASE_URL` and
`MIGRATION_DATABASE_URL`), and `&sslrootcert=<path>` as well when the server's
certificate comes from a private authority. For a remote host, production and the
migrate step accept only `verify-full`, `verify-ca` together with `sslrootcert`,
or `disable`, which sends everything in clear text on purpose (inside a private
tunnel, for example). `require` and `prefer` are refused: the app's driver
encrypts with them but does not check the certificate.

## The credentials key

`WAYCHECK_CREDENTIALS_KEY` seals each Company's service keys, and the emergency
contacts and sleep and condition answers, so that a database dump does not show
them. Production refuses to start without it, and the migrate step needs it to
seal what was stored before.

- Keep a copy of it apart from the database dumps: a dump and its key together
  are as readable as the database.
- Restoring a dump needs the key the dump was written with.
- Losing it loses the sealed values for good: Companies enter their keys again,
  and emergency contacts and condition answers cannot be recovered.
- Changing it has the same effect. There is no rotation yet.

The migrate step refuses, before changing anything, a key shorter than 16
characters or one that does not open what is already sealed.

## Build

```bash
$P --profile migrate build
```

Builds two images: `waycheck:$WAYCHECK_TAG` (web, worker, watchdog) and
`waycheck-migrate:$WAYCHECK_TAG` (the build stage, which still holds drizzle-kit
and the migrations). The build fails on purpose if the image's time zone files
stop loading (see "Time zone files" below).

A checkout on an ExFAT volume cannot be built while macOS has left `._*`
companion files in it: the build stops at once with `failed to xattr …/._<name>:
operation not permitted`, because the build engine reads every file's attributes
before `.dockerignore` applies. Run `dot_clean -m .` in the checkout first, or
build from a checkout on an APFS disk.

## Backup before every migration

A dump holds every Company's data. Keep it in `$B`, never in the checkout. If an
earlier dump was in the checkout when an image was built, delete that
`waycheck-migrate` image and its build cache.

```bash
$P exec -T db pg_dump -U waycheck -Fc waycheck > "$B/waycheck-$(date +%Y%m%d-%H%M%S).dump"
```

Restore, only on purpose and only into a stopped app, and always into an empty
database. `pg_restore --clean` cannot undo a migration: the dump does not know
the constraints and functions added after it, so old and new data end up mixed.

```bash
$P stop web worker watchdog
$P up -d db
# New cluster only: a dump carries the grants but not the roles.
$P --profile migrate run --rm migrate bun run db:migrate --roles-only
# Deletes the current database. Make sure the dump file is complete first.
$P exec -T db dropdb -U waycheck --force waycheck
$P exec -T db createdb -U waycheck waycheck
$P exec -T db pg_restore -U waycheck -d waycheck --single-transaction < "$B/waycheck-<date>.dump"
```

`pg_restore` ends without output. Any error means nothing was restored: the
database is then empty, so fix the cause and run the last command again.

## Migrate

Migrations never run on `up`. They run as an explicit one-shot:

```bash
$P up -d db
$P --profile migrate run --rm migrate
```

The migrate service connects as the database owner (`MIGRATION_DATABASE_URL`)
and also sets the passwords of the app's logins: `waycheck_app`, which web,
worker and watchdog use (they refuse to start as anyone else);
`waycheck_auth`, which only web gets, as `AUTH_DATABASE_URL`, and which alone can
read sessions and sign-in links; and `waycheck_worker`, which only the worker gets,
as `WORKER_DATABASE_URL`, to run the job queue.

Upgrading from an earlier release: add `APP_DB_PASSWORD`, `AUTH_DB_PASSWORD`,
`WORKER_DB_PASSWORD` and `WAYCHECK_CREDENTIALS_KEY` to `.env.production`, take a
dump, stop `web`, `worker` and `watchdog`, run the migrate service, then start
the new images. Nobody is signed out. An image from before these changes does not
work against the migrated database.

A login now belongs to one Company only. The migrate step stops, changing
nothing, when one already has two; this lists them:

```bash
$P exec -T db psql -U waycheck -d waycheck -c \
  'select user_id from auth_member group by 1 having count(*) > 1;'
```

Never run `scripts/seed.ts` in production: it writes test people.

## Start and health

```bash
$P up -d web worker watchdog
$P ps                                   # web healthy; worker and watchdog running
curl http://127.0.0.1:3000/api/health   # {"status":"ok","database":"up",…}
```

`worker` and `watchdog` have no container health check: neither serves HTTP,
`restart: unless-stopped` covers a crash, and the Watchdog is itself the
product's liveness check. `worker` gets 40 s to stop because pg-boss waits up to
30 s for running jobs.

## Google Maps

Waycheck uses Google Maps to find the start and destination (Geocoding API), offer
Routes (Routes API) and read the weather at both ends (Weather API). Each Company
uses its own key and pays its own bill (`docs/adr/0001`). Real texting requires it:
`SMS_PROVIDER=twilio` refuses to start without `MAPS_PROVIDER=google`. Without a
working key a Journey cannot be declared.

Set up in this order. Progress is tracked in issue #67.

1. **Google Cloud project.** Create one for the Company and turn on billing.
2. **APIs.** Enable the Geocoding API, Routes API and Weather API. No others are
   needed.
3. **Test key.** Create a key limited to those three APIs. On a local stack, set
   `MAPS_PROVIDER=google`, `SMS_PROVIDER=fake` and a `WAYCHECK_CREDENTIALS_KEY`
   in `.env`, save the key in Settings, press Test, then declare a test Journey and
   confirm that Routes are offered.
4. **Production key.** Create a second key. Under API restrictions choose the three
   APIs. Under application restrictions choose IP addresses and enter the server's
   outbound IP address (IPv4, and IPv6 if the server has one). The host needs a
   fixed address. Do not use a website (referrer) restriction: the server makes
   these calls, not the browser.
5. **Spending limits.** Set a daily quota limit on each of the three APIs, well
   above normal use, and a budget alert. A budget alert only warns. A quota limit
   stops requests, and so stops new declarations until it resets.
6. **Turn it on.** Set `MAPS_PROVIDER=google` in `.env.production`, then
   `$P up -d web worker watchdog`.
7. **Save the key.** An Admin opens Console, Settings, "Outside services", pastes
   it into "Google Maps Platform key", saves and presses Test.
8. **Check the result.** Test calls Geocoding, Routes and Weather from the
   server, so it must report all three as working. A Journey cannot be declared
   on production while `SMS_PROVIDER=fake`. Once texting is real, also confirm
   that a declaration offers Routes.
9. **Clean up.** Delete the test key.

To replace a key, create the new one with the same restrictions, save it in
Settings, press Test, then delete the old one. To turn Google Maps off while
`SMS_PROVIDER=fake`, set `MAPS_PROVIDER=fake` and restart.

## Upgrade PostgreSQL 16 to 19 (one-time)

Postgres 16 to 19 is a logical backup and restore, not a Drizzle migration. The
PG16 Compose file mounted `db-data` at `/var/lib/postgresql/data`; the PG19 file
mounts `db-data` at `/var/lib/postgresql`. The old cluster cannot be mounted by
the new image. The report's silent-reset outcome was not reproduced; the
incompatible layout alone requires this runbook.

Keep the old PG16 Compose file, `.env.production` and the old `db-data` volume.
Never delete or reuse the old volume. Save the PG16 file before updating (it is
in history at `2f687fb`) and use two project identities:

```bash
OLD="kiri compose --env-file .env.production -f docker-compose.pg16.prod.yml"
NEW="kiri compose --env-file .env.production -f docker-compose.prod.yml -p waycheck-prod-pg19"
```

1. Stop the old app's processes, keeping its database running for the dump:

```bash
$OLD stop web worker watchdog
```

2. Dump `waycheck` into a protected archive and check the archive:

```bash
umask 077
dump="$B/waycheck-pg16-$(date +%Y%m%d-%H%M%S).dump"
$OLD exec -T db pg_dump -U waycheck -Fc waycheck > "$dump"
$OLD exec -T db pg_restore --list < "$dump" > /dev/null
```

3. Start only the new PG19 database with a fresh named volume and the same app
   credentials. `-p waycheck-prod-pg19` creates the fresh volume
   `waycheck-prod-pg19_db-data`; do not attach the old volume:

```bash
$NEW up -d db
```

4. Restore into the empty database without `--clean`. Create the app's roles
   first; the dump does not carry them:

```bash
$NEW --profile migrate run --rm migrate bun run db:migrate --roles-only
$NEW exec -T db pg_restore --single-transaction -U waycheck -d waycheck < "$dump"
```

5. Before running migrate or starting the new app, compare the source and target
   major versions, Company/Traveller/Journey and message counts, and the
   migration ledger:

```bash
counts="SELECT (SELECT count(*) FROM company) AS companies, (SELECT count(*) FROM person WHERE role = 'traveller') AS travellers, (SELECT count(*) FROM journey) AS journeys, (SELECT count(*) FROM message_log) AS messages, (SELECT count(*) FROM drizzle.__drizzle_migrations) AS migrations;"

$OLD exec -T db psql -U waycheck -d waycheck -Atc 'SHOW server_version_num'
$NEW exec -T db psql -U waycheck -d waycheck -Atc 'SHOW server_version_num'
$OLD exec -T db psql -U waycheck -d waycheck -Atc "$counts"
$NEW exec -T db psql -U waycheck -d waycheck -Atc "$counts"
```

6. Only once the restore and comparisons agree, use `waycheck-prod-pg19` for the
   existing one-shot migrate and start the new app:

```bash
$NEW --profile migrate run --rm migrate
$NEW up -d web worker watchdog
```

Before admitting writes, a failed restore or verification means keep the new app
off and resume the old project with `$OLD up -d web worker watchdog`. After
admitting writes, restarting the old cluster is not a safe rollback: restore the
archive instead. All new-stack operations must use `-p waycheck-prod-pg19`; the
existing image and mount pins stay.

## Update

```bash
# set WAYCHECK_TAG to the new tag in .env.production
$P --profile migrate build
$P exec -T db pg_dump -U waycheck -Fc waycheck > "$B/waycheck-$(date +%Y%m%d-%H%M%S).dump"
$P --profile migrate run --rm migrate
$P up -d web worker watchdog
```

Between the migration and the start of the new `web`, a migration that changes how
sessions are stored (`0039_hash_session_tokens`) makes the old `web` ask for a
sign-in. Cookies keep working once the new one runs; somebody who signed in during
those moments signs in once more. Stop `web` before migrating to avoid it.

## Rollback

When no migration ran between the two releases, set `WAYCHECK_TAG` back to the
previous tag, then:

```bash
$P up -d --no-build web worker watchdog
```

The schema is never rolled back automatically. Drizzle migrations only move
forward; an older image runs against a newer schema only if the migrations in
between were additive. Otherwise restore the dump taken before the migration.

### Across migrations `0042` to `0052`

An image from before them cannot sign anybody in, run the job queue or read
condition answers and emergency contacts on the migrated database, and the newer
compose file does not suit it. Restore the dump taken before the migration, and
run the older image with its own compose file. What was written since the dump is
lost.

1. Restore the dump as in "Backup before every migration": stop `web`, `worker`
   and `watchdog`, drop and recreate the `waycheck` database, then `pg_restore`
   without `--clean`. The roles exist already.
2. Set `WAYCHECK_TAG` back to the previous tag in `.env.production`.
3. Start the previous images with the compose file of that release:

```bash
git show <previous commit>:docker-compose.prod.yml > docker-compose.rollback.yml
kiri compose --env-file .env.production -f docker-compose.rollback.yml up -d --no-build web worker watchdog
```

Changes an image from before them does not know:

- A Company key is stored in the format of the image that saved it. An image from
  before the `v3:` format cannot open a `v3:` value, and one from before `v2:`
  opens neither, so that Company's texts would fail. Enter the key again in
  Settings after such a rollback. Keys not saved since the update still open.
- Sessions are looked up by the token's hash since migration
  `0039_hash_session_tokens`. An older image does not find them, so everybody signs
  in again after such a rollback. The sessions it creates hold the token itself:
  before going forward again, run that file's one statement once more, which
  converts them and leaves the others alone.

Rolling the source back from Bun to Node and pnpm before the change is committed:
the two `git show`/`rm` loops in the plan that introduced Bun restore every file
from the `pre-bun-migration` tag; after a commit, `git revert` it.

## Time zone data

The image uses Bun's built-in time zone data. Bun 1.4.4's data predated tzdata
2026e and read `America/Edmonton` an hour off for dates after October 2026; Bun
1.5.0 reads it correctly. The last `Dockerfile` build step fails unless Edmonton
reads 06:00 at 2027-01-15T12:00Z, so a Bun release with stale data fails the build.

After a Bun upgrade that changes time zone data on purpose, rebuild and clear the
time zone baseline once:

```bash
$P exec -T db psql -U waycheck -d waycheck -c 'delete from tz_baseline;'
```

Warning: `src/server/tz-guard.ts` makes every process refuse to start when its
offsets differ from the recorded baseline. Clearing it accepts the new data, so
do it only after a deliberate data change, with all three services stopped, and
re-check upcoming Check-in times afterwards (`docs/TESTING.md`).
