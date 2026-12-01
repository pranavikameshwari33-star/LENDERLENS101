/**
 * Who owns a website, worked out from the RBI data, a web search and the site.
 *
 * For a WEBSITE input (no company name, no CIN), LenderLens resolves the
 * owner before deciding the verdict:
 *
 *   1. by domain: the site's registrable domain is the RBI-recorded e-mail
 *      domain of exactly one record (free-mail excluded);
 *   2. otherwise from AnySearch: three web searches for who owns the domain,
 *      and the site's own home, About, Privacy, Terms and Contact pages. With
 *      no model, every CIN and every exact registered name of an
 *      RBI-registered NBFC, ARC or bank in a result about this domain is an
 *      owner candidate, and the candidates are run against the RBI records.
 *
 * Client-safe: no server import.
 */

import type { DirectoryMatch } from "../dla/types";
import type { SiteIdentityFailure, SiteIdentityStatus, SitePageRead } from "../site-identity/types";

/** How the owner check ran. SKIPPED: the website check was turned off for this request. */
export type WebsiteOwnerStatus = SiteIdentityStatus | "SKIPPED";

export type WebsiteOwnerOutcome =
  /** The site's domain is the RBI-recorded e-mail domain of one record. LOW RISK. */
  | "domain_match"
  /**
   * The site (or app) is in RBI's directory of digital lending apps, as an app
   * of at least one lender still in the RBI's lists. LOW RISK.
   */
  | "dla_listed"
  /** The owner found for the site is an RBI-registered company not tied to another domain. LOW RISK. */
  | "owner_found"
  /**
   * The owner found for the site has a different domain on record with the
   * RBI, and that official domain names or links to this site. LOW RISK.
   */
  | "brand_site"
  /**
   * The owner found for the site has a different domain on record with the
   * RBI, and that official domain, read, does not vouch for this site (or warns
   * about it). HIGH RISK.
   */
  | "impersonation"
  /** As above, but the official domain could not be read to check. NOT VERIFIED. */
  | "brand_unconfirmed"
  /** Several RBI-registered companies could be the owner and none can be singled out. NOT VERIFIED. */
  | "ambiguous"
  /** Nothing about the site names a company LenderLens can read. NOT VERIFIED. */
  | "no_owner"
  /** The only CINs tied to the site are in no RBI record. NOT VERIFIED. */
  | "owner_not_in_rbi"
  /** AnySearch could not be used (failed, timed out, out of quota...). NOT VERIFIED. */
  | "not_verified";

export interface WebsiteOwnerRecord {
  readonly id: string;
  readonly name: string;
  readonly cin: string | null;
  readonly standing: string;
  /** Registrable domains the RBI records for it (non-free e-mail domains, bank websites). */
  readonly domains: readonly string[];
}

/** One search result or one page of the site that said who the owner is. */
export interface OwnerSource {
  readonly url: string;
  readonly title: string | null;
  /** A search result, or a page of the site read directly. */
  readonly via: "search" | "page";
  /** The search that returned it; null for a page. */
  readonly query: string | null;
  /** The source is on the site itself (its URL is on this domain). */
  readonly onSite: boolean;
}

/** One search that was run, for the report. */
export interface OwnerSearchSummary {
  readonly query: string;
  readonly ok: boolean;
  readonly failure: SiteIdentityFailure | null;
  /** Results returned. */
  readonly results: number;
  /** Results about this domain (on it, or mentioning it) that do not warn about it. */
  readonly used: number;
}

/** A search result that warns about the domain, and was therefore not used. */
export interface OwnerWarningResult {
  readonly url: string;
  readonly title: string | null;
  /** The warning word found: "fake", "scam", "fraud", ... */
  readonly word: string;
}

/** What the owner's RBI-recorded (official) domain says about this site. */
export interface BrandCheck {
  /** The domain the RBI records for the owner. */
  readonly officialDomain: string;
  /**
   *  - vouches: it names or links to this site, not as a warning;
   *  - warns: it names this site only beside a warning (fake, fraud, ...);
   *  - silent: it was read and does not name this site;
   *  - unreadable: its home page could not be read, or a search could not run,
   *    and no search result on it names this site.
   */
  readonly result: "vouches" | "warns" | "silent" | "unreadable";
  readonly vouchedBy: readonly BrandSource[];
  readonly warnedBy: readonly BrandSource[];
  /** The official site's home and About pages. */
  readonly pages: readonly SitePageRead[];
  /** The searches for it (see brand.ts `officialQueries`); `used` counts results on the official domain. */
  readonly searches: readonly OwnerSearchSummary[];
}

export interface BrandSource {
  readonly url: string;
  readonly title: string | null;
  readonly via: "search" | "page";
  /** The words around the mention, for the report. */
  readonly excerpt: string;
}

export interface WebsiteOwnerFindings {
  readonly hostname: string;
  /** The site's registrable domain. */
  readonly domain: string;
  readonly status: WebsiteOwnerStatus;
  readonly outcome: WebsiteOwnerOutcome;
  /** The verdict this finding alone supports. */
  readonly verdict: "green" | "red" | "gray";
  readonly owner: WebsiteOwnerRecord | null;
  readonly foundBy: "domain" | "directory" | "cin" | "name" | null;
  /** What RBI's directory of digital lending apps lists for this site or app. Set only for "dla_listed". */
  readonly directory?: DirectoryMatch;
  /** The search results and pages that named the owner. Empty unless an owner was found by CIN or name. */
  readonly sources: readonly OwnerSource[];
  /** Every CIN in the evidence used, with the RBI record carrying it, if any. */
  readonly cins: readonly { readonly cin: string; readonly recordName: string | null }[];
  /** Every RBI-registered NBFC, ARC or bank named in the evidence used. */
  readonly namesFound: readonly string[];
  readonly searches: readonly OwnerSearchSummary[];
  readonly warnings: readonly OwnerWarningResult[];
  /** The checks of the owner's official domains. Empty unless the owner has a domain other than this one. */
  readonly brandChecks: readonly BrandCheck[];
  readonly pages: readonly SitePageRead[];
  /** When the finding was worked out (ISO time). */
  readonly checkedAt?: string;
  /** The finding was reused from an earlier check of the same site, within 24 hours. */
  readonly fromCache?: boolean;
  /** The one sentence that states the finding. */
  readonly statement: string;
  /** Supporting sentences, safe to show. */
  readonly details: readonly string[];
}
