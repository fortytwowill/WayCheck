import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { WaycheckLogo } from "@/components/waycheck-logo";

/**
 * card:
 *   protects: the pages that load without the app carry the current logo and
 *     need no second file, and the phone error page gets the server address
 *   fails_when: the logo's shapes change and a copy is left behind, a page
 *     links another file, or the copy hook leaves the placeholder in place
 *   no_claim: does not run Capacitor or a phone, so it does not prove the hook
 *     is called or that the shell shows these pages. The device run does.
 */

const PAGES: ReadonlyArray<{ file: string; hrefs: readonly string[] }> = [
  { file: "mobile/www/error.html", hrefs: ["__WAYCHECK_SERVER_URL__"] },
  { file: "mobile/www/index.html", hrefs: [] },
  { file: "public/maintenance.html", hrefs: ["/"] },
];

const logoPaths = [
  ...renderToStaticMarkup(
    createElement(WaycheckLogo, { state: "loading", size: 96 }),
  ).matchAll(/ d="[^"]*"/g),
].map((match) => match[0]);

describe("the standalone pages", () => {
  it.each(PAGES)("$file is self-contained and shows the logo", (page) => {
    const html = readFileSync(page.file, "utf8");

    expect(logoPaths).toHaveLength(3);
    for (const path of logoPaths) expect(html).toContain(path);
    for (const loader of ["<link", "<script", "src=", "url("]) {
      expect(html).not.toContain(loader);
    }
    expect([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(
      page.hrefs,
    );
  });
});

describe("the Capacitor copy hook", () => {
  it.each([
    ["android", "android/app/src/main/assets/public"],
    ["ios", "ios/App/App/public"],
  ])("writes the server address into the %s error page", (platform, dir) => {
    const tmp = mkdtempSync(join(tmpdir(), "waycheck-hook-"));
    try {
      mkdirSync(join(tmp, dir), { recursive: true });
      copyFileSync("mobile/www/error.html", join(tmp, dir, "error.html"));

      execFileSync(
        process.execPath,
        [resolve("mobile/scripts/inject-server-url.mjs")],
        {
          cwd: tmp,
          env: {
            ...process.env,
            CAPACITOR_PLATFORM_NAME: platform,
            CAPACITOR_CONFIG: JSON.stringify({
              server: { url: "https://waycheck.example" },
            }),
          },
        },
      );

      const html = readFileSync(join(tmp, dir, "error.html"), "utf8");
      expect(html).toContain('href="https://waycheck.example"');
      expect(html).not.toContain("__WAYCHECK_SERVER_URL__");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
