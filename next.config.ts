import { isIP } from "node:net";

import type { NextConfig } from "next";

const DEV_ORIGINS_ERROR =
  "WAYCHECK_DEV_ORIGINS must contain bare hostnames or IP addresses.";

/** A bare DNS hostname, IPv4 literal, or bracketed IPv6 literal; no scheme, port, path or wildcard. */
function isDevOrigin(value: string): boolean {
  if (value.startsWith("[") && value.endsWith("]")) {
    return isIP(value.slice(1, -1)) === 6;
  }
  if (isIP(value) !== 0) {
    return isIP(value) === 4;
  }
  if (value.length > 253) {
    return false;
  }
  const labels = value.split(".");
  if (
    labels.some(
      (label) => !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label),
    )
  ) {
    return false;
  }
  return /[A-Za-z]/.test(labels[labels.length - 1] ?? "");
}

function devOrigins(): string[] | undefined {
  if (process.env.NODE_ENV !== "development") {
    return undefined;
  }
  const raw = process.env.WAYCHECK_DEV_ORIGINS;
  if (!raw) {
    return undefined;
  }
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) {
    return undefined;
  }
  for (const entry of entries) {
    if (!isDevOrigin(entry)) {
      throw new Error(DEV_ORIGINS_ERROR);
    }
  }
  return entries;
}

const origins = devOrigins();

// A tab opened before a release reloads when the server's id differs from the one
// it was built with. The id is the image tag; Next.js allows only letters,
// digits, `-` and `_` in it.
const deploymentId = process.env.DEPLOYMENT_VERSION?.replace(
  /[^A-Za-z0-9_-]/g,
  "-",
);

const isDevelopment = process.env.NODE_ENV === "development";

/**
 * What a page may load. Everything Waycheck shows comes from its own origin:
 * maps, weather and Sentry are called by the server, never by the browser.
 *
 * `'unsafe-inline'` stays for scripts because Next.js and Mantine's
 * `ColorSchemeScript` write inline ones, and a nonce would make every page
 * dynamic. Mantine also writes inline styles. The dev server needs `eval` and a
 * WebSocket for hot reload.
 */
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${isDevelopment ? " ws: wss:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * Sent with every answer, pages and API alike. No page is meant to be framed:
 * the phone shell in `mobile/` loads the site as its top-level document.
 */
const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  // Browsers ignore it over plain HTTP. Subdomains are the operator's to decide.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];

const nextConfig: NextConfig = {
  headers: async () => [{ source: "/:path*", headers: securityHeaders }],
  // The server bundle talks to Postgres through the `postgres` driver, which is
  // a native-ish socket client and must never be traced into the edge runtime.
  // The Sentry SDK must likewise be loaded from node_modules, never bundled:
  // its @sentry/server-runtime-injection dependency patches module loading,
  // which only works unpackaged.
  serverExternalPackages: ["postgres", "@sentry/node"],
  // Next dev asset requests from another local origin. This setting does not
  // authenticate the app; dev tools still require their own session cookie.
  ...(origins ? { allowedDevOrigins: origins } : {}),
  ...(deploymentId ? { deploymentId } : {}),
  typescript: {
    // `bun run typecheck` is the gate. Letting the build also fail on type errors
    // keeps a broken type from reaching a deploy if typecheck is skipped.
    ignoreBuildErrors: false,
  },
};

export default nextConfig;
