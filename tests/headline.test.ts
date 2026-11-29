import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { resolveHeadline } from "../src/lib/verify/headline.ts";
import type { SiteIdentityOutcome, SiteIdentityResult, SiteIdentityStatus } from "../src/lib/site-identity/types.ts";
import type { Verdict, VerificationResult } from "../src/lib/verify/types.ts";

/**
 * What the banner says, and the one thing the website check may do to it:
 * lower a GREEN to CAUTION. It never raises a verdict, and a failed check
 * changes nothing.
 */

const SHORT: Record<Verdict, string> = {
  green: "LOW RISK",
  amber: "CAUTION",
  red: "HIGH RISK",
  gray: "INSUFFICIENT EVIDENCE",
};

function verification(verdict: Verdict): VerificationResult {
  return {
    query: { raw: "example.com", hostname: "example.com", companyName: null },
    verdict,
    verdictShort: SHORT[verdict],
    headline: "The verification's own headline",
    summary: "The verification's own summary.",
    reasons: [],
  } as unknown as VerificationResult;
}

function site(outcome: SiteIdentityOutcome, status: SiteIdentityStatus = "COMPLETED"): SiteIdentityResult {
  const caution = status === "COMPLETED" && (outcome === "contradicts" || outcome === "other_rbi_record");
  return {
    status,
    hostname: "example.com",
    discovered: false,
    record: { id: "registered_nbfc:1", name: "Example Finance Limited", cin: "U65910MH2001PLC123456" },
    pages: [],
    cins: [],
    showsRecordName: false,
    outcome: status === "COMPLETED" ? outcome : "not_run",
    caution,
    findings: caution ? ["The website shows CIN X, but never U65910MH2001PLC123456."] : [],
    checkedAt: "2026-11-29T00:00:00.000Z",
  };
}

const ALL_OUTCOMES: SiteIdentityOutcome[] = [
  "confirms",
  "contradicts",
  "other_rbi_record",
  "record_lists_this_site",
  "unverified_claim",
  "no_cin",
];

describe("the banner the user reads", () => {
  it("shows the verification's own verdict when no website check ran", () => {
    for (const verdict of ["green", "amber", "red"] as const) {
      const headline = resolveHeadline(verification(verdict), null);
      assert.equal(headline.tone, verdict);
      assert.equal(headline.short, SHORT[verdict]);
      assert.equal(headline.source, "verification");
    }
  });

  it("never shows INSUFFICIENT EVIDENCE: GRAY is HIGH RISK", () => {
    const headline = resolveHeadline(verification("gray"), null);
    assert.equal(headline.tone, "red");
    assert.equal(headline.short, "HIGH RISK");
    assert.doesNotMatch(headline.short, /INSUFFICIENT/);
  });

  it("lowers GREEN to CAUTION when the website contradicts the record", () => {
    for (const outcome of ["contradicts", "other_rbi_record"] as const) {
      const headline = resolveHeadline(verification("green"), site(outcome));
      assert.equal(headline.tone, "amber");
      assert.equal(headline.short, "CAUTION");
      assert.equal(headline.source, "website_check");
      assert.match(headline.detail, /never U65910MH2001PLC123456/);
    }
  });

  it("keeps GREEN when the website confirms it, or says nothing either way", () => {
    for (const outcome of ["confirms", "no_cin", "unverified_claim", "record_lists_this_site"] as const) {
      const headline = resolveHeadline(verification("green"), site(outcome));
      assert.equal(headline.tone, "green", outcome);
      assert.equal(headline.short, "LOW RISK", outcome);
    }
  });

  it("never raises a verdict, whatever the website shows", () => {
    const rank: Record<Verdict, number> = { red: 0, gray: 0, amber: 1, green: 2 };
    for (const verdict of ["amber", "red", "gray"] as const) {
      const before = resolveHeadline(verification(verdict), null);
      for (const outcome of ALL_OUTCOMES) {
        const after = resolveHeadline(verification(verdict), site(outcome));
        assert.deepEqual(after, before, `${verdict} + ${outcome} must leave the banner as it was`);
        assert.ok(rank[after.tone] <= rank[verdict === "gray" ? "red" : verdict]);
      }
    }
  });

  it("changes nothing when the website check failed or timed out", () => {
    for (const status of ["TIMEOUT", "QUOTA_EXCEEDED", "KEY_REJECTED", "RATE_LIMITED", "EXTRACT_FAILED", "REQUEST_FAILED", "NOT_CONFIGURED"] as const) {
      for (const verdict of ["green", "amber", "red", "gray"] as const) {
        assert.deepEqual(
          resolveHeadline(verification(verdict), site("contradicts", status)),
          resolveHeadline(verification(verdict), null),
          `${status} on ${verdict}`,
        );
      }
    }
  });

  it("holds GREEN back while the website check is in flight, and only GREEN", () => {
    const pending = resolveHeadline(verification("green"), null, { checking: true });
    assert.equal(pending.tone, "gray");
    assert.match(pending.short, /CHECKING/);
    assert.notEqual(pending.short, "LOW RISK");

    for (const verdict of ["amber", "red", "gray"] as const) {
      assert.deepEqual(
        resolveHeadline(verification(verdict), null, { checking: true }),
        resolveHeadline(verification(verdict), null),
        `${verdict} is final and shown at once`,
      );
    }
  });
});
