import { openCredential } from "../crypto/credentials";
import { findCredential } from "../db/repo/credential";
import type { Deps } from "../deps";
import { routeFit, type RouteOffer } from "../domain/route";
import type { FetchLike } from "./http";
import { offerRoutes, type OfferResult } from "./routes";

/**
 * The Routes the declaration form offers (`docs/adr/0014`). Only Routes that fit
 * in one day and within MAX_JOURNEY_HOURS are kept: an arrival nobody can hold
 * to must not be watched.
 */

const UNREADABLE_KEY = "The saved key could not be opened on this server.";

export async function offerFor(
  deps: Deps,
  companyId: string,
  startPoint: string,
  destination: string,
  fetchImpl: FetchLike,
): Promise<OfferResult> {
  const credential = await findCredential(deps.db, companyId);
  let key: string | undefined;
  if (credential?.googleMapsKeyEncrypted) {
    try {
      key = openCredential(
        deps.config,
        companyId,
        credential.googleMapsKeyEncrypted,
      );
    } catch (error: unknown) {
      deps.log.warn(
        "route offer: the saved Google Maps key could not be opened",
        { error },
      );
      return { ok: false, detail: UNREADABLE_KEY };
    }
  }
  return offerRoutes(
    { startPoint, destination, key, provider: deps.config.mapsProvider },
    fetchImpl,
  );
}

/** The offer with only the Routes that fit, or undefined when none does. */
export function fittingOffer(
  offer: RouteOffer,
  departure: Date,
  zone: string,
): RouteOffer | undefined {
  const routes = offer.routes.filter(
    (route) => routeFit(departure, route, zone) === "ok",
  );
  return routes.length === 0 ? undefined : { ...offer, routes };
}
