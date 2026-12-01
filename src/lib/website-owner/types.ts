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

import type { SiteIdentityFailure, SiteIdentityStatus, SitePageRead } from "../site-identity/types";

/** How the owner check ran. SKIPPED: the website check was turned off for this request. */
export type WebsiteOwnerStatus = SiteIdentityStatus | "SKIPPED";

export type WebsiteOwnerOutcome =
  /** The site's domain is the RBI-recorded e-mail domain of one record. LOW RISK. */
  | "domain_match"
  /** The owner found for the site is an RBI-registered company not tied to another domain. LOW RISK. */
  | "owner_found"
  /** The owner found for the site has a different domain on record with the RBI. HIGH RISK. */
  | "impersonation"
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

export interface WebsiteOwnerFindings {
  readonly hostname: string;
  /** The site's registrable domain. */
  readonly domain: string;
  readonly status: WebsiteOwnerStatus;
  readonly outcome: WebsiteOwnerOutcome;
  /** The verdict this finding alone supports. */
  readonly verdict: "green" | "red" | "gray";
  readonly owner: WebsiteOwnerRecord | null;
  readonly foundBy: "domain" | "cin" | "name" | null;
  /** The search results and pages that named the owner. Empty unless an owner was found by CIN or name. */
  readonly sources: readonly OwnerSource[];
  /** Every CIN in the evidence used, with the RBI record carrying it, if any. */
  readonly cins: readonly { readonly cin: string; readonly recordName: string | null }[];
  /** Every RBI-registered NBFC, ARC or bank named in the evidence used. */
  readonly namesFound: readonly string[];
  readonly searches: readonly OwnerSearchSummary[];
  readonly warnings: readonly OwnerWarningResult[];
  readonly pages: readonly SitePageRead[];
  /** The one sentence that states the finding. */
  readonly statement: string;
  /** Supporting sentences, safe to show. */
  readonly details: readonly string[];
}
