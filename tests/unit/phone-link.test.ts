import { MantineProvider } from "@mantine/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CallButton, PhoneLink } from "@/components/phone-link";

/**
 * card:
 *   protects: only a valid E.164 stored number becomes a `tel:` dial destination;
 *     legacy noncanonical values stay readable but inert
 *   fails_when: a noncanonical value is turned into a `tel:` link or an enabled
 *     Call button, or a valid +14035550101 loses its link
 *   no_claim: React server markup only; no browser and no call is made
 */

const VALID = "+14035550101";
const NONCANONICAL = "403-555-0101";

function render(node: ReactElement): string {
  return renderToStaticMarkup(createElement(MantineProvider, null, node));
}

describe("PhoneLink", () => {
  it("links a valid E.164 number and shows it grouped for reading", () => {
    const html = render(createElement(PhoneLink, { phone: VALID }));

    expect(html).toMatch(/<a\b[^>]*href="tel:\+14035550101"/);
    expect(html).toContain("403 555 0101");
  });

  it("shows a stored noncanonical value escaped and inert, with no tel link", () => {
    const html = render(createElement(PhoneLink, { phone: NONCANONICAL }));

    expect(html).toContain(NONCANONICAL);
    expect(html).not.toContain("href=");
    expect(html).not.toContain("tel:");
    expect(html).not.toMatch(/<a\b/);
  });
});

describe("CallButton", () => {
  it("keeps the tel link for a valid E.164 number", () => {
    const html = render(
      createElement(CallButton, { name: "Taylor", phone: VALID }),
    );

    expect(html).toMatch(/<a\b[^>]*href="tel:\+14035550101"/);
    expect(html).toContain("Call Taylor");
  });

  it("renders a disabled native button with no href for a noncanonical value", () => {
    const html = render(
      createElement(CallButton, { name: "Taylor", phone: NONCANONICAL }),
    );

    expect(html).toContain("Call Taylor");
    expect(html).not.toContain("href=");
    expect(html).not.toContain("tel:");
    expect(html).toMatch(/<button\b[^>]*\bdisabled\b/);
  });
});
