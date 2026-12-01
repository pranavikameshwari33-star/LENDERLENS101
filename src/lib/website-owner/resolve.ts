import "server-only";

/**
 * Resolve the owner of a website, for a website input.
 *
 * The domain is tried first, from the RBI data alone. Only when that settles
 * nothing is the site read (through `readSite`, AnySearch by default).
 */

import type { EntityIndex } from "../index/store";
import { registrableDomain } from "../normalize";
import type { ReadPage } from "../site-identity/evaluate";
import { decideOwner, ownerByDomain, ownerNotVerified } from "./decide";
import { ownerLookupsFor } from "./lookups";
import { readOwnerPages } from "./read";
import type { WebsiteOwnerFindings } from "./types";

export type SiteReader = (hostname: string) => Promise<readonly ReadPage[]>;

export interface ResolveOwnerOptions {
  /** Reads the site. Defaults to AnySearch with the cache. */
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

  const pages = await (options.readSite ?? ((host: string) => readOwnerPages(host)))(hostname);
  return decideOwner({ hostname, domain, pages, lookups });
}
