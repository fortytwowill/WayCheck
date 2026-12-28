import { timingSafeEqual } from "node:crypto";
import { isIPv6 } from "node:net";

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

/**
 * What a per-caller limit counts by. One IPv6 subscriber holds at least a whole
 * /64 and can send from any address in it, so the network is the caller. An IPv4
 * address written as IPv6 is that IPv4 address.
 */
export function callerKey(ip: string): string {
  const [address = ip] = ip.split("%");
  if (!isIPv6(address)) return ip;
  // The URL parser writes every IPv6 address one way: hex groups, one `::`.
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [head = "", tail = ""] = canonical.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = Array<string>(8 - left.length - right.length).fill("0");
  const groups = [...left, ...zeros, ...right];
  if (groups.slice(0, 6).join(":") === "0:0:0:0:0:ffff") {
    return groups
      .slice(6)
      .map((group) => parseInt(group, 16))
      .flatMap((value) => [value >> 8, value & 255])
      .join(".");
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}
