import "server-only";

/**
 * Resolve the owner of a website, for a website input.
 *
 * The domain is tried first, from the RBI data alone. Only when that settles
 * nothing is AnySearch asked (through `readSite`: three searches and the
 * site's own pages, see read.ts).
 */

import type { EntityIndex } from "../index/store";
import { registrableDomain } from "../normalize";
import { decideOwner, ownerByDomain, ownerNotVerified } from "./decide";
import type { OwnerEvidence } from "./evidence";
import { ownerLookupsFor } from "./lookups";
import { gatherOwnerEvidence } from "./read";
import type { WebsiteOwnerFindings } from "./types";

/** Gathers what AnySearch says about who owns `domain` (the site entered as `hostname`). */
export type SiteReader = (hostname: string, domain: string) => Promise<OwnerEvidence>;

export interface ResolveOwnerOptions {
  /** Gathers the evidence. Defaults to AnySearch with the cache. */
  readonly readSite?: SiteReader;
  /** The request asked not to contact the website. The domain is still checked. */
  readonly skipNetwork?: boolean;
}

export async function resolveWebsiteOwner(
  hostname: string,
  index: EntityIndex,
  options: ResolveOwnerOptions = {},
): Promise<WebsiteOwnerFindings> {
  const domain = registrableDomain(hostname) ?? hostname;
  const lookups = ownerLookupsFor(index);

  const byDomain = ownerByDomain(hostname, domain, lookups);
  if (byDomain) return byDomain;

  if (options.skipNetwork && !options.readSite) {
    return ownerNotVerified(hostname, domain, "SKIPPED", "the website check was turned off for this request");
  }

  const evidence = await (options.readSite ?? ((host: string, dom: string) => gatherOwnerEvidence(host, dom)))(
    hostname,
    domain,
  );
  return decideOwner({ hostname, domain, evidence, lookups });
}
