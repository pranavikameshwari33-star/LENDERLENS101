import "server-only";

/**
 * Resolve the owner of a website, for a website input.
 *
 * The domain is tried first, from the RBI data alone, then RBI's directory of
 * digital lending apps (directory.ts; for an app-store link, the app is looked
 * up and nothing else). Only when neither settles anything is AnySearch asked (through `readSite`: three searches and the
 * site's own pages, see read.ts). When the owner found has another domain on
 * record, that official domain is read to see whether it vouches for this site
 * (through `readOfficialSite`, see brand.ts). A completed finding is kept for
 * 24 hours (cache.ts), so the same site gives the same answer.
 */

import { directoryLookupsFor, loadDlaDirectory, type DirectoryLookups } from "../dla/directory";
import { appKey } from "../dla/links";
import type { EntityIndex } from "../index/store";
import { registrableDomain } from "../normalize";
import { confirmBrand, MAX_OFFICIAL_DOMAINS, type OfficialSiteEvidence } from "./brand";
import { cachedOwner, rememberOwner } from "./cache";
import { decideOwner, ownerByDomain, ownerNotVerified } from "./decide";
import { ownerByDirectory } from "./directory";
import type { OwnerEvidence } from "./evidence";
import { ownerLookupsFor } from "./lookups";
import { gatherOfficialEvidence, gatherOwnerEvidence } from "./read";
import type { WebsiteOwnerFindings } from "./types";

/** Gathers what AnySearch says about who owns `domain` (the site entered as `hostname`). */
export type SiteReader = (hostname: string, domain: string, deadline: number) => Promise<OwnerEvidence>;

/** Gathers what the owner's official domain says about `domain`. */
export type OfficialSiteReader = (officialDomain: string, domain: string, deadline: number) => Promise<OfficialSiteEvidence>;

export interface ResolveOwnerOptions {
  /** Gathers the evidence. Defaults to AnySearch with the cache. */
  readonly readSite?: SiteReader;
  /** Reads the owner's official domain, when it is not this one. Defaults to AnySearch. */
  readonly readOfficialSite?: OfficialSiteReader;
  /** The request asked not to contact the website. The domain is still checked. */
  readonly skipNetwork?: boolean;
  /** When every AnySearch call must be done (epoch ms). Defaults to 55 s from now. */
  readonly deadline?: number;
  /**
   * Reuse a finding for this site from the last 24 hours, and keep this one
   * (see cache.ts). Defaults to on with the real AnySearch readers, off when
   * readers are injected.
   */
  readonly useCache?: boolean;
  /**
   * The full link entered (with path and query), when it is an app-store
   * page: the app it identifies is what is looked up in the directory.
   */
  readonly link?: string | null;
  /**
   * RBI's directory of digital lending apps. Defaults to the compiled
   * data/index/dla-directory.json; null skips the directory check.
   */
  readonly directory?: DirectoryLookups | null;
}

function appOfLink(link: string | null): string | null {
  if (!link) return null;
  try {
    return appKey(new URL(link));
  } catch {
    return null;
  }
}

function defaultDirectory(index: EntityIndex): DirectoryLookups | null {
  const file = loadDlaDirectory();
  return file ? directoryLookupsFor(index, file) : null;
}

export async function resolveWebsiteOwner(
  hostname: string,
  index: EntityIndex,
  options: ResolveOwnerOptions = {},
): Promise<WebsiteOwnerFindings> {
  const domain = registrableDomain(hostname) ?? hostname;
  const lookups = ownerLookupsFor(index);
  const directory = options.directory === undefined ? defaultDirectory(index) : options.directory;
  const onStore = directory?.isStoreHost(hostname) ?? false;
  const app = onStore ? appOfLink(options.link ?? null) : null;

  // Both checks below read only local RBI data: no AnySearch call is made
  // before them. On an app store the store's own domain says nothing about
  // the app, so only the app is looked up.
  const byDomain = onStore ? null : ownerByDomain(hostname, domain, lookups);
  if (byDomain) return { ...byDomain, checkedAt: new Date().toISOString() };

  const byDirectory = ownerByDirectory(hostname, domain, app, directory);
  if (byDirectory) return { ...byDirectory, checkedAt: new Date().toISOString() };

  const useCache = options.useCache ?? (options.readSite === undefined && options.readOfficialSite === undefined);
  if (useCache) {
    const kept = cachedOwner(index, hostname);
    if (kept) return { ...kept, fromCache: true };
  }
  const finish = (findings: WebsiteOwnerFindings): WebsiteOwnerFindings => {
    const stamped = { ...findings, checkedAt: new Date().toISOString(), fromCache: false };
    if (useCache) rememberOwner(index, hostname, stamped);
    return stamped;
  };

  if (options.skipNetwork && !options.readSite) {
    return finish(ownerNotVerified(hostname, domain, "SKIPPED", "the website check was turned off for this request"));
  }

  const deadline = options.deadline ?? Date.now() + 55_000;
  const readSite: SiteReader =
    options.readSite ?? ((host, dom, until) => gatherOwnerEvidence(host, dom, { deadline: until }));
  const evidence = await readSite(hostname, domain, deadline);
  const decided = decideOwner({ hostname, domain, evidence, lookups });
  if (decided.outcome !== "impersonation" || !decided.owner) return finish(decided);

  // The owner lives at another domain: does that domain vouch for this site?
  // With the network switched off and no reader given, nothing is read and the
  // result is NOT VERIFIED (confirmBrand with no evidence).
  const readOfficial: OfficialSiteReader | null =
    options.readOfficialSite ??
    (options.skipNetwork ? null : (official, dom, until) => gatherOfficialEvidence(official, dom, { deadline: until }));
  const officials = decided.owner.domains.slice(0, MAX_OFFICIAL_DOMAINS);
  const official = readOfficial ? await Promise.all(officials.map((name) => readOfficial(name, domain, deadline))) : [];
  return finish(confirmBrand(decided, official));
}
