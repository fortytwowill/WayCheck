# Waycheck mobile shell

A Capacitor wrapper so the [mobile-agent-testers](https://github.com/pierridotite/mobile-agent-testers)
Android emulator and iOS Simulator jobs can open Waycheck on a phone.

Waycheck is a Next.js server-rendered app, so there is nothing to bundle: `capacitor.config.ts`
points the WebView at a running Waycheck over HTTPS (`server.url`). The `www/` folder is a
placeholder the CLI needs to exist; the app never shows it.

`server` is omitted unless `WAYCHECK_MOBILE_SERVER_URL` is set to an absolute HTTPS origin
(no credentials, query, fragment or non-root path; a port is allowed). For a local test run,
pass it into the existing sync workflow:

```bash
cd mobile && WAYCHECK_MOBILE_SERVER_URL=https://dev.example.test bun run sync
```

In CI, set the same variable in the job environment before Capacitor sync. Never set it for a
release build: the release app must use the real deployment, not a local test server.
