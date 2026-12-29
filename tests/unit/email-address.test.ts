import { describe, expect, it } from "vitest";

import { isUsableFromAddress, splitFromAddress } from "@/server/domain/email-address";

/**
 * card:
 *   protects: the From-address rule shared by the Settings form and the API
 *   fails_when: an address a provider would refuse is saved, or a plain or
 *     "Name <address>" form it accepts is refused
 *   no_claim: does not ask a provider whether the domain is verified
 */

describe("isUsableFromAddress", () => {
  it("accepts a plain address and the Name <address> form", () => {
    expect(isUsableFromAddress("alerts@test.co")).toBe(true);
    expect(isUsableFromAddress("Test Co <alerts@test.co>")).toBe(true);
  });

  it("refuses a host with no dot and a malformed bracket form", () => {
    expect(isUsableFromAddress("no-reply@localhost")).toBe(false);
    expect(isUsableFromAddress("x <<>>")).toBe(false);
  });
});

describe("splitFromAddress", () => {
  // protects: the name and the address of a From setting reach the mail library as they do today, quoted names included
  // fails_when: a quoted name keeps its quotes or escapes, so a mail program shows them twice
  // no_claim: does not send a message; tests/unit/smtp-mailer.test.ts does
  it("takes the name and the address apart", () => {
    expect(splitFromAddress("alerts@test.co")).toEqual({ name: "", address: "alerts@test.co" });
    expect(splitFromAddress("Test Co <alerts@test.co>")).toEqual({ name: "Test Co", address: "alerts@test.co" });
    expect(splitFromAddress('"Acme, Inc." <alerts@test.co>')).toEqual({ name: "Acme, Inc.", address: "alerts@test.co" });
    expect(splitFromAddress('"A \\"B\\" C" <alerts@test.co>')).toEqual({ name: 'A "B" C', address: "alerts@test.co" });
  });
});
