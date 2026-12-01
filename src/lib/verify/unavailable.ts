/**
 * The result returned when the RBI reference data cannot be read.
 *
 * Fail to GRAY, never to GREEN — and never to "not on the list" either. If the
 * compiled index is missing or unreadable, the pipeline is NOT run against an
 * empty index: that would turn "we could not look" into "the lender is not in
 * the RBI data", which is a finding the evidence does not support. Instead
 * every layer is reported as not checked, no signal is raised, and the verdict
 * is GRAY with the reason stated plainly.
 *
 * `registryUnavailableReason` carries the honest internal cause, so the UI and
 * the website-check trigger can tell this apart from an ordinary GRAY. How the
 * headline presents a GRAY to the user is decided in headline.ts, not here.
 */
import { INPUT_KIND_LABELS, type ParsedInput } from "./input";
import {
  COMPANY_STATUS_LABELS,
  DIGITAL_STATUS_LABELS,
  LOAN_TERMS_STATUS_LABELS,
  REGULATORY_STATUS_LABELS,
  SCAM_LEVEL_LABELS,
  type VerificationResult,
} from "./types";

export const REGISTRY_UNAVAILABLE_SHORT = "NOT VERIFIED";

const NOT_CHECKED = "Not checked — the RBI reference data could not be read.";

export function registryUnavailableResult(
  input: ParsedInput,
  reason: string,
  startedAt: number,
): VerificationResult {
  const subject = input.companyName ?? input.hostname ?? "this lender";

  return {
    query: {
      raw: input.raw,
      interpretedAs: input.kind,
      interpretedAsLabel: INPUT_KIND_LABELS[input.kind],
      companyName: input.companyName,
      cin: input.cin,
      email: input.email,
      hostname: input.hostname,
      loanTermsProvided: input.loanTermsProvided,
      disclosuresProvided: input.disclosuresAnswered,
    },

    verdict: "gray",
    verdictLabel: "Not verified — the RBI reference data could not be read",
    verdictShort: REGISTRY_UNAVAILABLE_SHORT,
    headline: `LenderLens could not check ${subject} against the RBI's records`,
    summary:
      "LenderLens could not read its copy of the RBI's lists of registered and cancelled " +
      "lenders, so this check could not be carried out. Nothing has been verified, and no " +
      "conclusion — good or bad — has been reached about this lender. Please try again later, " +
      "and do not rely on this result.",
    reasons: [
      "The RBI reference data could not be read, so the lender's registration was not checked.",
    ],
    recommendedActions: [
      "Try the check again later.",
      "Meanwhile, look the lender up yourself on the RBI's website before sharing money, " +
        "documents or one-time passwords.",
    ],

    regulatory: {
      status: "not_verified",
      statusLabel: REGULATORY_STATUS_LABELS.not_verified,
      primary: null,
      registered: [],
      cancelled: [],
      cancellationRecords: [],
      banks: [],
      primaryStanding: null,
      signals: [],
    },
    company: {
      status: "unknown",
      statusLabel: COMPANY_STATUS_LABELS.unknown,
      claimedName: input.companyName,
      legalName: null,
      cin: input.cin,
      cinMatchesName: null,
      classification: null,
      layer: null,
      regionalOffice: null,
      address: null,
      acceptsPublicDeposits: null,
      signals: [],
    },
    website: {
      status: input.hostname ? "uncorroborated" : "not_provided",
      statusLabel: DIGITAL_STATUS_LABELS[input.hostname ? "uncorroborated" : "not_provided"],
      hostname: input.hostname,
      checked: false,
      site: null,
      domainAge: null,
      officialHostnames: [],
      domainBelongsTo: null,
      nameSimilarity: null,
      matchesRegisteredEmailDomain: false,
      signals: [],
    },
    email: {
      status: input.email ? "uncorroborated" : "not_provided",
      statusLabel: DIGITAL_STATUS_LABELS[input.email ? "uncorroborated" : "not_provided"],
      address: input.email,
      domain: null,
      isFreeMailProvider: false,
      registeredDomains: [],
      matchesRegisteredDomain: false,
      matchesWebsiteDomain: null,
      signals: [],
    },
    loanTerms: {
      status: "not_provided",
      statusLabel: LOAN_TERMS_STATUS_LABELS.not_provided,
      provided: input.loanTermsProvided,
      terms: input.loanTermsProvided ? input.loanTerms : null,
      impliedAnnualRate: null,
      upfrontTotal: null,
      signals: [],
    },
    scamSignals: {
      level: "not_assessed",
      levelLabel: SCAM_LEVEL_LABELS.not_assessed,
      assessed: false,
      signals: [],
    },
    model: {
      available: false,
      version: null,
      algorithm: null,
      threshold: null,
      bestScore: null,
      bestEntityName: null,
      candidatesScored: 0,
      unavailableReason: "Not run — the RBI reference data could not be read.",
    },

    signals: [],
    matrix: [
      { key: "regulatory", layer: "RBI regulatory identity", status: "Not checked", tone: "neutral", evidence: NOT_CHECKED },
      { key: "company", layer: "Company identity", status: "Not checked", tone: "neutral", evidence: NOT_CHECKED },
      { key: "website", layer: "Website identity", status: "Not checked", tone: "neutral", evidence: NOT_CHECKED },
      { key: "email", layer: "E-mail identity", status: "Not checked", tone: "neutral", evidence: NOT_CHECKED },
      { key: "loan_terms", layer: "Loan terms", status: "Not checked", tone: "neutral", evidence: NOT_CHECKED },
      { key: "scam_signals", layer: "Scam signals", status: "Not checked", tone: "neutral", evidence: NOT_CHECKED },
    ],

    dataset: { nbfcAsOf: null, banksFetchedAt: null, counts: {}, sources: [] },

    notices: [`The RBI reference data could not be read: ${reason}`],
    registryUnavailableReason: reason,
    checkedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
  };
}
