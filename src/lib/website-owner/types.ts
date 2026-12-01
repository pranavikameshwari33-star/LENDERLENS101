/**
 * Who owns a website, worked out from the RBI data and the site itself.
 *
 * For a WEBSITE input (no company name, no CIN), LenderLens resolves the
 * owner before deciding the verdict:
 *
 *   1. by domain: the site's registrable domain is the RBI-recorded e-mail
 *      domain of exactly one record (free-mail excluded);
 *   2. otherwise by reading the site (AnySearch, at most five pages) and
 *      extracting, with no model, every CIN and every exact registered name
 *      of an RBI-registered NBFC, ARC or bank printed on it.
 *
 * Client-safe: no server import.
 */

import type { SiteIdentityStatus, SitePageRead } from "../site-identity/types";

/** How the owner check ran. SKIPPED: the website check was turned off for this request. */
export type WebsiteOwnerStatus = SiteIdentityStatus | "SKIPPED";

export type WebsiteOwnerOutcome =
  /** The site's domain is the RBI-recorded e-mail domain of one record. LOW RISK. */
  | "domain_match"
  /** The site names an RBI-registered company that is not tied to another domain. LOW RISK. */
  | "owner_found"
  /** The site names a company whose RBI record gives a different domain. HIGH RISK. */
  | "impersonation"
  /** The site's CIN and the names it prints point to different RBI records. HIGH RISK. */
  | "conflict"
  /** Several RBI-registered companies could be the owner and none can be singled out. HIGH RISK. */
  | "ambiguous"
  /** The site names no company LenderLens can read. HIGH RISK. */
  | "no_owner"
  /** The site's CIN is in no RBI record. HIGH RISK. */
  | "owner_not_in_rbi"
  /** The site could not be read. NOT VERIFIED. */
  | "not_verified";

export interface WebsiteOwnerRecord {
  readonly id: string;
  readonly name: string;
  readonly cin: string | null;
  readonly standing: string;
  /** Registrable domains the RBI records for it (non-free e-mail domains, bank websites). */
  readonly domains: readonly string[];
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
  /** Every CIN printed on the pages read, with the RBI record carrying it, if any. */
  readonly cins: readonly { readonly cin: string; readonly recordName: string | null }[];
  /** Every RBI-registered NBFC, ARC or bank named on the pages read. */
  readonly namesFound: readonly string[];
  readonly pages: readonly SitePageRead[];
  /** The one sentence that states the finding. */
  readonly statement: string;
  /** Supporting sentences, safe to show. */
  readonly details: readonly string[];
}
