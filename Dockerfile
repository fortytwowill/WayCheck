# One image for web, worker and watchdog: src/server/tz-guard.ts refuses to
# start processes whose runtimes disagree about a time zone.
ARG BUN_VERSION=1.5.0
FROM oven/bun:${BUN_VERSION}-slim AS base
WORKDIR /app

FROM base AS deps
COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile

FROM base AS prod-deps
COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile --production

FROM deps AS build
COPY . .
ENV NODE_ENV=production
# next.config.ts reads it at build, and again by `next start` below.
ARG DEPLOYMENT_VERSION=""
ENV DEPLOYMENT_VERSION=${DEPLOYMENT_VERSION}
RUN bun run build && rm -rf .next/cache

FROM base AS runtime
ENV NODE_ENV=production
ARG DEPLOYMENT_VERSION=""
ENV DEPLOYMENT_VERSION=${DEPLOYMENT_VERSION}
COPY --from=prod-deps --chown=bun:bun /app/node_modules ./node_modules
COPY --from=build --chown=bun:bun /app/.next ./.next
COPY --chown=bun:bun package.json tsconfig.json next.config.ts ./
COPY --chown=bun:bun public ./public
COPY --chown=bun:bun src ./src
USER bun
# Fails the build if Bun's built-in time zone data goes stale: at 2027-01-15T12:00Z
# Edmonton is 06:00 with tzdata 2026e or later and 05:00 with older data.
RUN bun -e 'const h = new Intl.DateTimeFormat("en-US", { timeZone: "America/Edmonton", hour12: false, hour: "2-digit" }).format(new Date("2027-01-15T12:00:00Z")); if (h !== "06") { console.error("Bun time zone data is stale: Edmonton reads hour " + h); process.exit(1); }'
EXPOSE 3000
CMD ["bun", "--bun", "node_modules/next/dist/bin/next", "start"]
