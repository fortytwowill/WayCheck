import { describe, expect, it } from "vitest";

import { DECLARATION_STEPS, answerStep } from "@/server/domain/declaration";
import type { DeclaredSoFar } from "@/server/domain/declaration";
import type { RouteOption } from "@/server/domain/route";

/**
 * card:
 *   protects: the declaration question order, the validation of every answer,
 *     the Route choice that sets the arrival (`docs/adr/0014`), and the hands-free
 *     block that keeps a Journey from starting
 *   fails_when: a step accepts an out-of-range answer, the order drifts from
 *     docs/BACKEND.md, a Route number sets the wrong arrival, hands-free NO stops
 *     blocking, or a step mutates the values declared so far
 *   no_claim: does not touch the database, the strike count or the idle timer;
 *     those live in the inbound handler in child 2
 */

const ZONE = "America/Edmonton";
// 10:00 MST. November is past the daylight-saving change, so the offset is -7.
const NOW = new Date("2026-07-15T16:00:00.000Z");

function ctx(declared: DeclaredSoFar = {}, routes?: readonly RouteOption[]) {
  return { now: NOW, zone: ZONE, declared, routes };
}

function route(description: string, estimatedDurationSec: number): RouteOption {
  return {
    description,
    durationSec: estimatedDurationSec,
    distanceKm: 100,
    estimatedDurationSec,
    polyline: null,
  };
}

describe("question order", () => {
  it("matches docs/BACKEND.md and holds the twelve steps", () => {
    expect(DECLARATION_STEPS).toEqual([
      "start_point",
      "destination",
      "departure",
      "route",
      "hours_slept",
      "physical_condition",
      "mental_condition",
      "weather",
      "road_conditions",
      "night_travel",
      "phone_coverage",
      "hands_free",
    ]);
  });
});

describe("start_point and destination", () => {
  it("accepts a place", () => {
    const outcome = answerStep("start_point", "Calgary", ctx());
    expect(outcome).toEqual({
      kind: "accepted",
      declared: { startPoint: "Calgary" },
    });
  });

  it("trims surrounding whitespace before storing", () => {
    const outcome = answerStep("start_point", "  Calgary  ", ctx());
    if (outcome.kind !== "accepted") throw new Error("expected accepted");
    expect(outcome.declared.startPoint).toBe("Calgary");
  });

  // protects: a place goes into the texts Waycheck sends a Monitor and an Approver
  // fails_when: it can start a new line there and pass for another message
  // no_claim: does not check that the place exists
  it("keeps a place and a note to one line", () => {
    const place = answerStep(
      "destination",
      "Red\nDeer\r\n\u202EWaycheck: all is well",
      ctx(),
    );
    if (place.kind !== "accepted") throw new Error("expected accepted");
    expect(place.declared.destination).toBe("Red Deer Waycheck: all is well");

    const note = answerStep("weather", "7 smoke\n\nfrom fires", ctx());
    if (note.kind !== "accepted") throw new Error("expected accepted");
    expect(note.declared.declaredWeatherNote).toBe("smoke from fires");
  });

  it("refuses a single character", () => {
    expect(answerStep("start_point", "C", ctx()).kind).toBe("invalid");
  });

  it("refuses over 100 characters", () => {
    expect(answerStep("destination", "x".repeat(101), ctx()).kind).toBe(
      "invalid",
    );
  });

  it("accepts exactly 2 and exactly 100 characters", () => {
    expect(answerStep("destination", "Ab", ctx()).kind).toBe("accepted");
    expect(answerStep("destination", "x".repeat(100), ctx()).kind).toBe(
      "accepted",
    );
  });

  it("carries the start point forward when answering the destination", () => {
    const outcome = answerStep(
      "destination",
      "Red Deer",
      ctx({ startPoint: "Calgary" }),
    );
    if (outcome.kind !== "accepted") throw new Error("expected accepted");
    expect(outcome.declared).toEqual({
      startPoint: "Calgary",
      destination: "Red Deer",
    });
  });
});

describe("departure", () => {
  it("accepts a lenient time and stores an instant", () => {
    const outcome = answerStep(
      "departure",
      "3pm",
      ctx({ startPoint: "A", destination: "B" }),
    );
    if (outcome.kind !== "accepted") throw new Error("expected accepted");
    expect(outcome.declared.departure?.toISOString()).toBe(
      "2026-07-15T21:00:00.000Z",
    );
  });

  it("refuses a bare hour", () => {
    expect(answerStep("departure", "3", ctx()).kind).toBe("invalid");
  });

  it("refuses a departure well in the past", () => {
    const outcome = answerStep("departure", "09:00", ctx());
    expect(outcome.kind).toBe("invalid");
  });

  it("allows a departure inside the past tolerance", () => {
    expect(answerStep("departure", "09:50", ctx()).kind).toBe("accepted");
  });
});

describe("route", () => {
  const declared: DeclaredSoFar = {
    startPoint: "Calgary",
    destination: "Red Deer",
    departure: new Date("2026-07-15T20:30:00.000Z"),
  };
  // Estimated Durations of 3 h and 3 h 30 min: arrivals of 17:30 and 18:00 from a 14:30 departure.
  const routes = [route("Test Route A", 10800), route("Test Route B", 12600)];

  it("sets the arrival from the chosen Route", () => {
    const outcome = answerStep("route", "2", ctx(declared, routes));
    if (outcome.kind !== "accepted") throw new Error("expected accepted");
    expect(outcome.declared.routeChoice).toBe(2);
    expect(outcome.declared.arrival?.toISOString()).toBe(
      "2026-07-16T00:00:00.000Z",
    );
  });

  it("reads the first Route as number 1", () => {
    const outcome = answerStep("route", "1", ctx(declared, routes));
    if (outcome.kind !== "accepted") throw new Error("expected accepted");
    expect(outcome.declared.arrival?.toISOString()).toBe(
      "2026-07-15T23:30:00.000Z",
    );
  });

  it("refuses a number that names no offered Route", () => {
    expect(answerStep("route", "3", ctx(declared, routes)).kind).toBe(
      "invalid",
    );
    expect(answerStep("route", "0", ctx(declared, routes)).kind).toBe(
      "invalid",
    );
  });

  it("refuses every answer when no Route was offered", () => {
    expect(answerStep("route", "1", ctx(declared)).kind).toBe("invalid");
    expect(answerStep("route", "1", ctx(declared, [])).kind).toBe("invalid");
  });
});

describe("hands_free", () => {
  const declared: DeclaredSoFar = {
    startPoint: "Calgary",
    destination: "Red Deer",
    departure: new Date("2026-07-15T20:30:00.000Z"),
    arrival: new Date("2026-07-16T00:00:00.000Z"),
  };

  it("completes the declaration on YES", () => {
    const outcome = answerStep("hands_free", "YES", ctx(declared));
    if (outcome.kind !== "accepted") throw new Error("expected accepted");
    expect(outcome.declared.handsFree).toBe(true);
  });

  it("accepts the short form Y", () => {
    const outcome = answerStep("hands_free", "y", ctx(declared));
    if (outcome.kind !== "accepted") throw new Error("expected accepted");
    expect(outcome.declared.handsFree).toBe(true);
  });

  it("blocks the Journey on NO", () => {
    expect(answerStep("hands_free", "NO", ctx(declared))).toEqual({
      kind: "blocked",
      reason: "no_hands_free",
    });
  });

  it("refuses anything that is not yes or no", () => {
    expect(answerStep("hands_free", "maybe", ctx(declared)).kind).toBe(
      "invalid",
    );
  });
});

describe("immutability", () => {
  it("never mutates the values declared so far", () => {
    const declared: DeclaredSoFar = { startPoint: "Calgary" };
    const frozen = Object.freeze({ ...declared });

    const outcome = answerStep("destination", "Red Deer", ctx(frozen));

    if (outcome.kind !== "accepted") throw new Error("expected accepted");
    expect(frozen).toEqual({ startPoint: "Calgary" });
    expect(outcome.declared).not.toBe(frozen);
  });
});

describe("invalid answers carry a hint", () => {
  it("returns copy the handler can send without writing its own", () => {
    const outcome = answerStep("departure", "nonsense", ctx());
    if (outcome.kind !== "invalid") throw new Error("expected invalid");
    expect(outcome.hint.length).toBeGreaterThan(0);
    expect(outcome.hint).toContain("What time are you leaving today?");
  });
});
