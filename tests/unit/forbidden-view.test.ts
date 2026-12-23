import { MantineProvider } from "@mantine/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ForbiddenContent } from "@/components/forbidden-view";

/**
 * card:
 *   protects: a refused person is told what is closed to them and always has a
 *     way out, with the Live Board offered only to someone who can open it
 *   fails_when: the heading, message or "Sign out" is missing, or the Live
 *     Board link is shown to an account that cannot open it
 *   no_claim: no browser runs here, so this does not prove the button signs out
 *     or that the pages pass the right props. The browser check does.
 */

function render(boardLink: boolean): string {
  return renderToStaticMarkup(
    createElement(
      MantineProvider,
      null,
      createElement(ForbiddenContent, {
        title: "Admins only",
        message: "Ask an Admin for access.",
        boardLink,
        signingOut: false,
        onSignOut: () => {},
      }),
    ),
  );
}

describe("the no-permission page", () => {
  it.each([true, false])(
    "names what is closed and offers sign out (board link: %s)",
    (boardLink) => {
      const html = render(boardLink);

      expect(html.match(/<h1\b/g)).toHaveLength(1);
      expect(html).toMatch(/<h1\b[^>]*>Admins only<\/h1>/);
      expect(html).toContain("Ask an Admin for access.");
      expect(html).toMatch(/<button\b[^>]*>(?:<span[^>]*>)*Sign out/);
      expect(html.includes('href="/console/live-board"')).toBe(boardLink);
    },
  );
});
