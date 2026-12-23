import { MantineProvider } from "@mantine/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { reportCrash } from "@/components/crash-report";
import { CrashContent } from "@/components/crash-view";
import GlobalError from "../../app/global-error";

/**
 * card:
 *   protects: both crash pages name themselves and offer a way out, the root one
 *     needs none of the app's styles, and a browser crash is reported once,
 *     cut to size and without the page's address
 *   fails_when: a heading or button is missing, the root crash page leans on
 *     Mantine classes, a server crash is reported twice, or the report carries
 *     more than the message, stack and scope
 *   no_claim: no browser runs here, so this does not prove Next.js shows these
 *     pages or that the buttons recover. The browser check does.
 */

const noop = () => {};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the crash pages", () => {
  it("names the problem and offers a retry and a way home", () => {
    const html = renderToStaticMarkup(
      createElement(
        MantineProvider,
        null,
        createElement(CrashContent, { onRetry: noop }),
      ),
    );

    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toMatch(/<h1\b[^>]*>Something went wrong<\/h1>/);
    expect(html).toMatch(/<button\b[^>]*>(?:<span[^>]*>)*Try again/);
    expect(html).toMatch(
      /<a\b[^>]*href="\/"[^>]*>(?:<span[^>]*>)*Back to home/,
    );
  });

  it("draws the root crash page as its own document without Mantine", () => {
    const html = renderToStaticMarkup(
      createElement(GlobalError, { error: new Error("x"), retry: noop }),
    );

    expect(html).toContain("<html");
    expect(html).toContain("<body");
    expect(html).toMatch(/<h1\b[^>]*>Something went wrong<\/h1>/);
    expect(html).toMatch(/<button\b[^>]*>Try again<\/button>/);
    expect(html).toMatch(/<button\b[^>]*>Back to home<\/button>/);
    expect(html).not.toContain("mantine-");
  });
});

describe("the browser crash report", () => {
  it("leaves a server crash to the server", () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);

    reportCrash(Object.assign(new Error("x"), { digest: "123" }), "page");

    expect(fetched).not.toHaveBeenCalled();
  });

  it("sends a cut message and the scope, never the address", () => {
    const fetched = vi.fn(() => Promise.resolve(new Response()));
    vi.stubGlobal("fetch", fetched);

    reportCrash(new Error("x".repeat(2000)), "app");

    expect(fetched).toHaveBeenCalledTimes(1);
    const [, init] = fetched.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.message).toBe("x".repeat(500));
    expect(body.scope).toBe("app");
    expect(Object.keys(body).sort()).toEqual(["message", "scope", "stack"]);
  });
});
