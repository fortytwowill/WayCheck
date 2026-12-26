import { describe, expect, it } from "vitest";

import {
  classifyIbiResponse,
  classifyOpen511Response,
  classifySunResponse,
  classifyWeatherResponse,
  probeSource,
} from "@/server/sources/probes";
import { classifyGeocodeResponse } from "@/server/sources/routes";

/**
 * card:
 *   protects: how the Settings "Test" button reads each outside service's
 *     answer, on response shapes recorded from the real services on 2026-11-07
 *   fails_when: a refused key reads as working (Google answers HTTP 200 for a
 *     bad key), or a working answer reads as refused
 *   no_claim: makes no network call; says nothing about whether a service is up today
 */

describe("511 Alberta, Saskatchewan and Manitoba (one vendor API)", () => {
  it("reads HTTP 400 Invalid Key as a refused key", () => {
    expect(
      classifyIbiResponse(400, "<Error><Message>Invalid Key</Message></Error>"),
    ).toEqual({ ok: false, detail: "The key was refused." });
  });

  it("reads a JSON array as working", () => {
    expect(classifyIbiResponse(200, "[]")).toEqual({
      ok: true,
      detail: "Answered with 0 current events.",
    });
  });

  it("does not call an unexpected 200 working", () => {
    expect(classifyIbiResponse(200, "<html>maintenance</html>").ok).toBe(false);
  });
});

describe("Google", () => {
  it("reads a REQUEST_DENIED body as refused even though the HTTP status was 200", () => {
    expect(
      classifyGeocodeResponse({
        status: "REQUEST_DENIED",
        error_message: "The provided API key is invalid.",
      }),
    ).toEqual({
      ok: false,
      detail: "Geocoding refused: The provided API key is invalid.",
    });
  });

  it("reads status OK as working", () => {
    expect(classifyGeocodeResponse({ status: "OK" }).ok).toBe(true);
  });

  it("reads a weather 403 as refused and quotes the reason", () => {
    expect(
      classifyWeatherResponse(403, { error: { message: "API not enabled" } }),
    ).toEqual({
      ok: false,
      detail: "Weather refused: API not enabled",
    });
  });

  it("reads a weather condition as working", () => {
    expect(
      classifyWeatherResponse(200, {
        weatherCondition: { description: { text: "Sunny" } },
      }),
    ).toEqual({ ok: true, detail: "Weather works (Sunny)." });
  });
});

describe("Google Maps Test button", () => {
  const probe = (routesStatus: number, routesBody: unknown) =>
    probeSource(
      "google_maps",
      { key: "k", zone: "America/Edmonton", now: new Date("2026-11-07T12:00Z") },
      async (url) => {
        const href = String(url);
        if (href.startsWith("https://routes.googleapis.com/")) {
          return Response.json(routesBody, { status: routesStatus });
        }
        return Response.json(
          href.includes("geocode")
            ? { status: "OK" }
            : { weatherCondition: { description: { text: "Sunny" } } },
        );
      },
    );

  it("fails when Routes is refused though Geocoding and Weather work", async () => {
    const result = await probe(403, { error: { message: "API not enabled" } });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("Routes refused: API not enabled");
  });

  it("passes when all three answer", async () => {
    expect(await probe(200, { routes: [{ duration: "100s" }] })).toEqual({
      ok: true,
      detail: "Geocoding works. Weather works (Sunny). Routes work.",
    });
  });
});

describe("DriveBC and sunrise-sunset.org", () => {
  it("reads an events list as DriveBC working", () => {
    expect(classifyOpen511Response(200, { events: [] }).ok).toBe(true);
  });

  it("shows sunrise and sunset in the Company zone across UTC midnight", () => {
    expect(
      classifySunResponse(
        {
          status: "OK",
          results: {
            sunrise: "2026-11-07T14:39:38+00:00",
            sunset: "2026-11-08T00:00:19+00:00",
          },
        },
        "UTC",
        "2026-11-07",
      ),
    ).toEqual({
      ok: true,
      detail: "Calgary today: sunrise 14:39, sunset 00:00.",
    });
  });

  it("rejects an OK answer with neither endpoint on the requested Company day", () => {
    expect(
      classifySunResponse(
        {
          status: "OK",
          results: {
            sunrise: "2026-11-07T14:39:38+00:00",
            sunset: "2026-11-08T00:00:19+00:00",
          },
        },
        "UTC",
        "2026-11-09",
      ),
    ).toEqual({
      ok: false,
      detail: "sunrise-sunset.org returned invalid daylight times.",
    });
  });

  it("keeps the non-OK status text", () => {
    expect(
      classifySunResponse({ status: "INVALID_DATE" }, "UTC", "2026-11-07"),
    ).toEqual({
      ok: false,
      detail: "sunrise-sunset.org answered INVALID_DATE.",
    });
  });

  it.each([
    [
      "a timestamp with no offset",
      "2026-11-07T14:39:38",
      "2026-11-08T00:00:19+00:00",
    ],
    [
      "a reversed window",
      "2026-11-08T00:00:19+00:00",
      "2026-11-07T14:39:38+00:00",
    ],
    [
      "a window of 24 hours or more",
      "2026-11-07T00:00:00+00:00",
      "2026-11-08T00:00:00+00:00",
    ],
  ])("rejects %s", (_name, sunrise, sunset) => {
    expect(
      classifySunResponse(
        { status: "OK", results: { sunrise, sunset } },
        "UTC",
        "2026-11-07",
      ),
    ).toEqual({
      ok: false,
      detail: "sunrise-sunset.org returned invalid daylight times.",
    });
  });
});
