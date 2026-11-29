/**
 * The one line the user actually reads.
 *
 * The deterministic verification (`decision.ts`) decides the verdict. The
 * website check that may follow it (`site-identity/`) reads the lender's own
 * site and compares it with the matched RBI record, and it is allowed exactly
 * one effect on this banner: to LOWER a GREEN to CAUTION when the site
 * contradicts the record. It never raises anything. A site that prints the
 * right CIN confirms a GREEN that the verification already reached, and is
 * shown as information beside an AMBER or GRAY one: anyone can copy a CIN onto
 * a website, so it cannot identify the party in front of the user.
 *
 * A failed or timed-out website check changes nothing.
 *
 * Two further rules:
 *
 *   - GRAY is shown as NOT VERIFIED: LenderLens could not establish who the
 *     lender is (or could not read what it needed to). It is never shown as
 *     HIGH RISK, which is a finding, nor as LOW RISK.
 *   - While the website check is in flight, a GREEN is not shown yet, because
 *     it is the only verdict that check can still change. Every other verdict
 *     is final and is shown at once.
 *
 * For a website input, the website's owner has already been worked out inside
 * the verification (website-owner/), so its verdict arrives final.
 *
 * Pure. No React, no server import: every branch below is a unit test.
 */

import type { SiteIdentityResult } from "../site-identity/types";
import { VERDICT_SHORT, type Verdict, type VerificationResult } from "./types";

export interface ResolvedHeadline {
  /** Which palette the banner is painted in. Reuses `VERDICT_STYLES`. */
  readonly tone: Verdict;
  /** The words in the banner. GRAY is "NOT VERIFIED". */
  readonly short: string;
  /** One line saying what was, or was not, established. */
  readonly line: string;
  /** The paragraph under it. */
  readonly detail: string;
  /** What decided the banner. */
  readonly source: "verification" | "website_check";
}

export interface HeadlineOptions {
  /** True while the website check is still in flight. */
  readonly checking?: boolean;
}

/**
 * What to print at the top of the report.
 *
 * `site` is the website check's result, or null when none ran, it has not
 * finished, or it could not start.
 */
export function resolveHeadline(
  result: VerificationResult,
  site: SiteIdentityResult | null,
  options: HeadlineOptions = {},
): ResolvedHeadline {
  if (result.verdict === "green") {
    if (options.checking) {
      return {
        tone: "gray",
        short: "CHECKING THE WEBSITE…",
        line: "The RBI records match. LenderLens is now reading the lender's website.",
        detail:
          "The website is being compared with the RBI record: does it show the same CIN and the " +
          "same registered name? The result appears here in a few seconds.",
        source: "website_check",
      };
    }

    if (site && site.status === "COMPLETED" && site.caution) {
      return {
        tone: "amber",
        short: VERDICT_SHORT.amber,
        line: "The RBI record matches, but the lender's website shows a CIN that is not this company's.",
        detail:
          `${site.findings[0] ?? ""} Ask the lender to explain the difference, and do not send ` +
          "money until it is resolved.",
        source: "website_check",
      };
    }
  }

  return {
    tone: result.verdict,
    short: result.verdictShort,
    line: `${result.headline}.`,
    detail: result.summary,
    source: "verification",
  };
}
