import { timingSafeEqual } from "node:crypto";

/**
 * Who sent a request, as far as this process can know. A Route Handler does not
 * see the network peer, and any client can send any header, so an address counts
 * only when the trusted HTTPS proxy vouches for it: it overwrites `X-Real-IP`
 * and proves itself with the shared secret in `X-Waycheck-Proxy-Secret`
 * (docs/DEPLOYMENT.md).
 */
export type ClientAddress =
  | { readonly kind: "trusted"; readonly ip: string }
  /** No secret is configured, as in development. */
  | { readonly kind: "unconfigured" }
  /** The secret is missing or wrong: the request did not pass the proxy's rule. */
  | { readonly kind: "untrusted" }
  /** The proxy proved itself but named no address. */
  | { readonly kind: "missing" };

export function clientAddress(
  request: Request,
  proxySecret: string | undefined,
): ClientAddress {
  if (!proxySecret) return { kind: "unconfigured" };
  const expected = Buffer.from(proxySecret);
  const provided = Buffer.from(
    request.headers.get("x-waycheck-proxy-secret") ?? "",
  );
  if (
    expected.length !== provided.length ||
    !timingSafeEqual(expected, provided)
  ) {
    return { kind: "untrusted" };
  }
  const ip = request.headers.get("x-real-ip")?.trim();
  return ip ? { kind: "trusted", ip } : { kind: "missing" };
}

/** The vouched-for address, or undefined when there is none to trust. */
export function trustedClientIp(
  request: Request,
  proxySecret: string | undefined,
): string | undefined {
  const address = clientAddress(request, proxySecret);
  return address.kind === "trusted" ? address.ip : undefined;
}
