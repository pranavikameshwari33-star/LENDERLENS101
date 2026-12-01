import "server-only";

/**
 * Resolve the owner of a website, for a website input.
 *
 * The domain is tried first, from the RBI data alone. Only when that settles
 * nothing is AnySearch asked (through `readSite`: three searches and the
 * site's own pages, see read.ts). When the owner found has another domain on
 * record, that official domain is read to see whether it vouches for this site
 * (through `readOfficialSite`, see brand.ts).
 */

import type { EntityIndex } from "../index/store";
import { registrableDomain } from "../normalize";
import { confirmBrand, MAX_OFFICIAL_DOMAINS, type OfficialSiteEvidence } from "./brand";
import { decideOwner, ownerByDomain, ownerNotVerified } from "./decide";
import type { OwnerEvidence } from "./evidence";
import { ownerLookupsFor } from "./lookups";
import { gatherOfficialEvidence, gatherOwnerEvidence } from "./read";
import type { WebsiteOwnerFindings } from "./types";

/** Gathers what AnySearch says about who owns `domain` (the site entered as `hostname`). */
export type SiteReader = (hostname: string, domain: string) => Promise<OwnerEvidence>;

/** Gathers what the owner's official domain says about `domain`. */
export type OfficialSiteReader = (officialDomain: string, domain: string) => Promise<OfficialSiteEvidence>;

export interface ResolveOwnerOptions {
  /** Gathers the evidence. Defaults to AnySearch with the cache. */
  readonly readSite?: SiteReader;
  /** Reads the owner's official domain, when it is not this one. Defaults to AnySearch. */
  readonly readOfficialSite?: OfficialSiteReader;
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
  const decided = decideOwner({ hostname, domain, evidence, lookups });
  if (decided.outcome !== "impersonation" || !decided.owner) return decided;

  // The owner lives at another domain: does that domain vouch for this site?
  // With the network switched off and no reader given, nothing is read and the
  // result is NOT VERIFIED (confirmBrand with no evidence).
  const readOfficial =
    options.readOfficialSite ??
    (options.skipNetwork ? null : (official: string, dom: string) => gatherOfficialEvidence(official, dom));
  const officials = decided.owner.domains.slice(0, MAX_OFFICIAL_DOMAINS);
  const official = readOfficial ? await Promise.all(officials.map((name) => readOfficial(name, domain))) : [];
  return confirmBrand(decided, official);
}
