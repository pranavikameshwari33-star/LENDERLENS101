/**
 * What the lender's own website shows about who it is.
 *
 * The check is deterministic. AnySearch is used for one thing only: to fetch
 * the text of a few pages of the lender's website. Nothing is summarised,
 * inferred or scored by a model. LenderLens then looks in that text for two
 * facts it can compare exactly against the RBI record the verification matched:
 * the record's CIN, and the record's registered name.
 *
 * The result can confirm a match the verification already made, or add a
 * caution. It can never raise a verdict: see `verify/headline.ts`.
 *
 * Client-safe: no server import, so the report can render it.
 */

/**
 * How the check ran. Deliberately separate from what it found: a quota error
 * or a timeout says nothing about the lender, so it is never reported as
 * "nothing found" or as insufficient evidence.
 */
export type SiteIdentityStatus =
  /** At least the home page was read and compared. */
  | "COMPLETED"
  /** ANYSEARCH_API_KEY is not set on this deployment. */
  | "NOT_CONFIGURED"
  /** AnySearch did not answer within the time allowed. */
  | "TIMEOUT"
  /** The AnySearch quota is used up (HTTP 402). */
  | "QUOTA_EXCEEDED"
  /** AnySearch rate-limited the request (HTTP 429). */
  | "RATE_LIMITED"
  /** The key was rejected, has expired or is disabled (HTTP 401 / 403). */
  | "KEY_REJECTED"
  /** AnySearch could not extract the page (HTTP 422), or the URL was refused (HTTP 400). */
  | "EXTRACT_FAILED"
  /** Anything else: a network error, a 5xx, an unreadable answer. */
  | "REQUEST_FAILED";

/** Every status except COMPLETED: why a page, or the whole check, could not run. */
export type SiteIdentityFailure = Exclude<SiteIdentityStatus, "COMPLETED">;

/** How a CIN printed on the site relates to the RBI data. */
export type CinRelation =
  /** It is the CIN of the RBI record the verification matched. */
  | "matched_record"
  /** It is the CIN of a DIFFERENT record in the RBI's lists. */
  | "other_rbi_record"
  /** No record in the RBI's lists carries it. */
  | "not_in_rbi_data";

export interface CinSighting {
  /** Normalised: upper case, no separators. */
  readonly cin: string;
  readonly relation: CinRelation;
  /** The RBI record that carries this CIN, when one does. */
  readonly recordName: string | null;
  readonly recordStanding: string | null;
  /**
   * The RBI record carrying this CIN lists this website's domain as its own
   * (its published website or the domain of its contact e-mail).
   */
  readonly domainOnRecord: boolean;
  /** The pages it was printed on. */
  readonly pages: readonly string[];
}

export interface SitePageRead {
  readonly url: string;
  readonly ok: boolean;
  readonly title: string | null;
  /** Why the page could not be read. Null when it was. */
  readonly failure: SiteIdentityFailure | null;
}

/**
 * What the comparison concluded. Exactly one applies.
 *
 *  - `confirms`: the site prints the matched record's CIN.
 *  - `contradicts`: there is a matched record, and the site prints a CIN that
 *     is not that record's (and never prints that record's).
 *  - `other_rbi_record`: no record was matched, and the site prints the CIN of
 *     a record in the RBI's lists, one the verification did not match.
 *  - `record_lists_this_site`: no record was matched, and the site prints the
 *     CIN of an RBI record that lists this very domain as its own. Consistent,
 *     but shown as information only: it does not change the verdict.
 *  - `unverified_claim`: no record was matched, and the site prints a CIN that
 *     no RBI record carries.
 *  - `no_cin`: the site was read and prints no CIN at all.
 *  - `not_run`: the home page could not be read, so nothing was compared.
 */
export type SiteIdentityOutcome =
  | "confirms"
  | "contradicts"
  | "other_rbi_record"
  | "record_lists_this_site"
  | "unverified_claim"
  | "no_cin"
  | "not_run";

export interface SiteIdentityRecord {
  readonly id: string;
  readonly name: string;
  readonly cin: string | null;
}

export interface SiteIdentityResult {
  readonly status: SiteIdentityStatus;
  readonly hostname: string;
  /** True when the website came from the RBI record rather than from the user. */
  readonly discovered: boolean;
  /** The RBI record the site was compared against, or null when none was matched. */
  readonly record: SiteIdentityRecord | null;
  readonly pages: readonly SitePageRead[];
  readonly cins: readonly CinSighting[];
  /** The site prints the matched record's exact registered name. */
  readonly showsRecordName: boolean;
  readonly outcome: SiteIdentityOutcome;
  /**
   * The site contradicts the RBI data, or claims an RBI record the
   * verification did not match. The ONLY field that may change the banner, and
   * it can only lower it.
   */
  readonly caution: boolean;
  /** Plain sentences, safe to show. The first one is the conclusion. */
  readonly findings: readonly string[];
  readonly checkedAt: string;
}

export type SiteIdentityResponse =
  | { readonly available: true; readonly siteIdentity: SiteIdentityResult }
  | { readonly available: false; readonly reason: string };

/** What a status means, in words a user can read. Never mentions the key. */
export const STATUS_WORDS: Record<SiteIdentityFailure, string> = {
  NOT_CONFIGURED: "the website check is not set up on this deployment",
  TIMEOUT: "the website did not load in time",
  QUOTA_EXCEEDED: "the page-reading service has used up its quota for now",
  RATE_LIMITED: "the page-reading service is busy; try again in a minute",
  KEY_REJECTED: "the page-reading service refused this deployment's credentials",
  EXTRACT_FAILED: "the page could not be read",
  REQUEST_FAILED: "the page-reading service could not be reached",
};
