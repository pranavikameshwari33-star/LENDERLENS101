/**
 * Fold the website-owner finding into a verification result.
 *
 * For a website input the RBI lists cannot be searched until the owner is
 * known, so the owner finding takes the place of the regulatory answer. The
 * other checks still count, and can only make the result worse:
 *
 *   - a result the other checks already made HIGH RISK is never passed here;
 *   - a concern from them (a medium, high or critical signal about the
 *     website, the e-mail, the loan terms or what the lender asked for) keeps
 *     a LOW RISK owner finding at CAUTION;
 *   - NOT VERIFIED (the check could not run, or found no owner in RBI
 *     records) stays NOT VERIFIED, unless those checks already found cause
 *     for caution.
 *
 * Pure.
 */

import type { Signal } from "../verify/signals";
import {
  VERDICT_LABELS,
  VERDICT_SHORT,
  type Verdict,
  type VerificationMatrixRow,
  type VerificationResult,
} from "../verify/types";
import type { WebsiteOwnerFindings } from "./types";

const CONCERN = new Set(["critical", "high", "medium"]);
const OWNER_CATEGORIES = new Set(["regulatory", "company_identity"]);

/** Concerns from the checks the owner finding does not replace. */
export function otherConcerns(signals: readonly Signal[]): Signal[] {
  return signals.filter((signal) => CONCERN.has(signal.severity) && !OWNER_CATEGORIES.has(signal.category));
}

function combine(owner: WebsiteOwnerFindings["verdict"], concerns: readonly Signal[]): Verdict {
  if (owner === "red") return "red";
  if (concerns.length > 0) return "amber";
  return owner;
}

const TONE: Record<WebsiteOwnerFindings["verdict"], VerificationMatrixRow["tone"]> = {
  green: "positive",
  red: "negative",
  gray: "neutral",
};

function actionsFor(owner: WebsiteOwnerFindings, verdict: Verdict): string[] {
  switch (owner.outcome) {
    case "domain_match":
    case "owner_found":
    case "brand_site":
      return verdict === "green"
        ? [
            "Before paying anything, check that the loan agreement and sanction letter name the same company and CIN.",
            "Never share an OTP, PIN or password, whoever asks.",
          ]
        : ["Resolve the concerns listed below before going further."];
    case "dla_listed":
      return verdict === "green"
        ? [
            "Before paying anything, check that the loan agreement and sanction letter name one of the lenders listed below.",
            "Send a complaint only to the lender's official complaint contact listed below, never to a number or address given in a call or chat.",
            "Never share an OTP, PIN or password, whoever asks.",
          ]
        : ["Resolve the concerns listed below before going further."];
    case "impersonation":
      return [
        `Do not deal with this site. Contact ${owner.owner?.name ?? "the company"} only through ${owner.owner?.domains.join(" or ") ?? "the domain the RBI records"}.`,
        "Report the site at sachet.rbi.org.in or cybercrime.gov.in.",
      ];
    case "brand_unconfirmed":
      return [
        `Check on ${owner.owner?.domains.join(" or ") ?? "the company's own website"} that ${owner.owner?.name ?? "the company"} lists ${owner.domain} as its own.`,
        "Do not send money or documents until you have.",
      ];
    case "not_verified":
      return [
        "Run the check again in a few minutes.",
        "If you know the lender's name or CIN, enter it: the RBI lists can then be searched directly.",
      ];
    case "no_owner":
    case "owner_not_in_rbi":
    case "ambiguous":
      return [
        "Do not send money or documents until you know which RBI-registered company you are dealing with.",
        "Ask the lender for its CIN and run this check again with it.",
      ];
  }
}

export function applyWebsiteOwner(result: VerificationResult, owner: WebsiteOwnerFindings): VerificationResult {
  const concerns = otherConcerns(result.signals);
  const verdict = combine(owner.verdict, concerns);

  const statement = owner.statement.replace(/\.$/, "");
  const capped = verdict === "amber" && owner.verdict === "green";
  // The statement is the headline; the reasons are what supports it.
  const reasons = [
    ...owner.details,
    ...(verdict === "amber" ? concerns.map((signal) => `${signal.title}. ${signal.explanation}`) : []),
  ];

  const summary =
    owner.verdict === "green"
      ? owner.outcome === "dla_listed"
        ? capped
          ? "This is listed in RBI's directory of digital lending apps, but other checks found something to be careful about."
          : "This is listed in RBI's directory of digital lending apps, where regulated lenders list the apps and websites they lend through. That is a check on who lends through it, not a guarantee about every offer made on it."
        : capped
        ? "The company that owns this website is in the RBI's records, but other checks found something to be careful about."
        : owner.outcome === "brand_site"
          ? "This website is a brand of a company in the RBI's records, and that company's own website vouches for it. That is a check on the company, not a guarantee about every offer made in its name."
          : "The company that owns this website is in the RBI's records. That is a check on the company, not a guarantee about every offer made in its name."
      : owner.verdict === "red"
        ? "This website is tied to an RBI-registered company that the RBI records at a different address. Treat it as high risk."
        : owner.outcome === "not_verified"
          ? "LenderLens could not run the check of who owns this website. This is not a finding against the lender."
          : owner.outcome === "brand_unconfirmed"
            ? "This website is tied to an RBI-registered company that lives at another address, and LenderLens could not read that address to confirm the site is theirs. This is not a finding against the lender."
          : "LenderLens could not find an owner for this website in the RBI's records. That is not a finding against it, but nothing here shows it is an RBI-registered lender.";

  const matrix = result.matrix.map((row) =>
    row.key === "regulatory"
      ? {
          ...row,
          status:
            owner.verdict === "green"
              ? owner.outcome === "dla_listed"
                ? "Listed in RBI's directory of digital lending apps"
                : owner.foundBy === "domain"
                ? "Matched by domain"
                : owner.outcome === "brand_site"
                  ? "Brand site, confirmed"
                  : "Owner found in RBI records"
              : owner.verdict === "red"
                ? "Possible impersonation"
                : owner.outcome === "not_verified"
                  ? "Not checked"
                  : owner.outcome === "brand_unconfirmed"
                    ? "Brand site not confirmed"
                  : "Owner not found in RBI records",
          tone: TONE[owner.verdict],
          evidence: statement,
        }
      : row,
  );

  return {
    ...result,
    verdict,
    verdictLabel: VERDICT_LABELS[verdict],
    verdictShort: VERDICT_SHORT[verdict],
    headline: statement,
    summary,
    reasons,
    recommendedActions: actionsFor(owner, verdict),
    matrix,
    websiteOwner: owner,
  };
}
