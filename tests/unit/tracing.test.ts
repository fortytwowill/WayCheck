import { trace, type Span } from "@opentelemetry/api";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * card:
 *   protects: invariant 7 for traces. An exception recorded on a span is
 *     redacted, and the caller still gets the original error
 *   fails_when: a full phone number is recorded on a span, or the error the
 *     caller catches has been changed
 *   no_claim: the span is a stand-in; nothing is exported to a collector
 */

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("withSpan", () => {
  it("records a redacted exception and rethrows the original", async () => {
    const recordException = vi.fn();
    const span = { recordException, setStatus: vi.fn(), end: vi.fn() };
    vi.spyOn(trace, "getTracer").mockReturnValue({
      startActiveSpan: (
        _name: string,
        _options: unknown,
        fn: (span: Span) => unknown,
      ) => fn(span as unknown as Span),
    } as unknown as ReturnType<typeof trace.getTracer>);
    vi.resetModules();
    const { withSpan } = await import("@/server/tracing");
    const refused = new Error("+14035550101 is not a valid phone number");

    await expect(
      withSpan("gateway.sendSms", () => Promise.reject(refused)),
    ).rejects.toBe(refused);

    const [recorded] = recordException.mock.calls[0] as [Error];
    expect(recorded.message).toBe("***0101 is not a valid phone number");
    expect(recorded.stack).not.toContain("4035550101");
    expect(refused.message).toContain("+14035550101");
  });
});
