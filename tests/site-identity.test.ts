import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  choosePages,
  evaluateSiteIdentity,
  extractLinks,
  findCins,
  pageText,
  showsName,
  type CinLookup,
  type ReadPage,
} from "../src/lib/site-identity/evaluate.ts";
import { siteIdentityTrigger } from "../src/lib/site-identity/trigger.ts";
import type { SiteIdentityRecord } from "../src/lib/site-identity/types.ts";
import type { VerificationResult } from "../src/lib/verify/types.ts";
import type { Signal } from "../src/lib/verify/signals.ts";

/**
 * The website check's pure half: reading CINs and names out of page text, and
 * what a sighting means against the RBI record. No network, no model, no
 * index: every lookup is a fixture.
 */

const RECORD: SiteIdentityRecord = {
  id: "registered_nbfc:1",
  name: "Example Finance Limited",
  cin: "U65910MH2001PLC123456",
};
const OTHER_CIN = "U65999DL2016PTC304205";
const UNKNOWN_CIN = "U74999KA2020PTC999999";

const lookup: CinLookup = (cin) =>
  cin === OTHER_CIN
    ? { name: "Other Registered Finance Private Limited", standing: "registered", domains: ["otherfinance.in"] }
    : null;

function page(text: string, url = "https://example.com/"): ReadPage {
  return { url, ok: true, title: null, text, failure: null };
}

function evaluate(pages: ReadPage[], record: SiteIdentityRecord | null = RECORD, hostname = "example.com") {
  return evaluateSiteIdentity({ hostname, discovered: false, record, pages, lookupCin: lookup });
}

// ---------------------------------------------------------------------------
// Reading the page
// ---------------------------------------------------------------------------

describe("reading CINs and names out of a page", () => {
  it("finds a CIN however it is cased or broken up", () => {
    assert.deepEqual(findCins("CIN: u65910mh2001plc123456"), [RECORD.cin]);
    assert.deepEqual(findCins("CIN U 65910 MH 2001 PLC 123456 | Regd office"), [RECORD.cin]);
    assert.deepEqual(findCins("CIN-U65910-MH-2001-PLC-123456."), [RECORD.cin]);
  });

  it("never reads a CIN out of a longer token", () => {
    assert.deepEqual(findCins("XU65910MH2001PLC123456"), []);
    assert.deepEqual(findCins("U65910MH2001PLC1234567"), []);
  });

  it("lists each CIN once, in order of appearance", () => {
    assert.deepEqual(findCins(`${OTHER_CIN} ${RECORD.cin} ${OTHER_CIN}`), [OTHER_CIN, RECORD.cin]);
  });

  it("matches the registered name exactly, ignoring case and punctuation, with Pvt = Private and Ltd = Limited", () => {
    assert.equal(showsName("© 2026 EXAMPLE FINANCE LIMITED. All rights reserved.", RECORD.name), true);
    assert.equal(showsName("Example  Finance\nLimited, Mumbai", RECORD.name), true);
    assert.equal(showsName("Example Finance Ltd.", RECORD.name), true, "Ltd is Limited");
    assert.equal(showsName("Example Finance Pvt. Ltd.", "Example Finance Private Limited"), true, "Pvt is Private");
    assert.equal(showsName("Example Finance", RECORD.name), false, "the legal form is part of the name");
    assert.equal(showsName("Example Finance Limited Partners", "Example Finance Limited Partners"), true);
    assert.equal(showsName("Big Example Finance Limitedness", RECORD.name), false, "whole words only");
  });

  it("reduces HTML to text, and leaves Markdown and plain text alone", () => {
    assert.equal(pageText("<footer><p>CIN:&nbsp;U65910MH2001PLC123456</p></footer>"), "CIN: U65910MH2001PLC123456");
    assert.equal(pageText("# Example\n\nCIN **U65910MH2001PLC123456**"), "# Example CIN **U65910MH2001PLC123456**");
  });
});

describe("choosing which other pages to read", () => {
  const content = [
    "[Blog](/blog) [About us](/about) [Grievance Redressal](/grievance-redressal)",
    "[Privacy](https://www.example.com/privacy) [Partner](https://partner.example.net/terms)",
    '<a href="/contact-us">Reach us</a> https://example.com/brochure.pdf',
  ].join("\n");

  it("reads links out of Markdown, HTML and bare addresses, on this site only", () => {
    const urls = extractLinks(content, "https://example.com/", "example.com").map((link) => link.url);
    assert.ok(urls.includes("https://example.com/grievance-redressal"));
    assert.ok(urls.includes("https://www.example.com/privacy"));
    assert.ok(urls.includes("https://example.com/contact-us"));
    assert.ok(!urls.some((url) => url.includes("example.net")), "another site is never opened");
  });

  it("prefers the pages a lender prints its CIN on, and opens at most two", () => {
    const links = extractLinks(content, "https://example.com/", "example.com");
    assert.deepEqual(
      choosePages(links, "https://example.com/").map((link) => link.url),
      ["https://example.com/grievance-redressal", "https://example.com/contact-us"],
    );
  });

  it("opens nothing that scores nothing, and never a file", () => {
    const links = extractLinks("[Blog](/blog) [Fees](/fees.pdf) [Terms](/terms.pdf)", "https://example.com/", "example.com");
    assert.deepEqual(choosePages(links, "https://example.com/"), []);
  });
});

// ---------------------------------------------------------------------------
// What a sighting means
// ---------------------------------------------------------------------------

describe("comparing the site with the matched RBI record", () => {
  it("confirms when the site shows the record's CIN", () => {
    const result = evaluate([page(`Example Finance Limited | CIN ${RECORD.cin}`)]);
    assert.equal(result.status, "COMPLETED");
    assert.equal(result.outcome, "confirms");
    assert.equal(result.caution, false);
    assert.equal(result.showsRecordName, true);
    assert.match(result.findings[0], /shows CIN U65910MH2001PLC123456/);
  });

  it("still confirms when a group company's CIN is printed beside it", () => {
    const result = evaluate([page(`CIN ${RECORD.cin} · Group company CIN ${OTHER_CIN}`)]);
    assert.equal(result.outcome, "confirms");
    assert.equal(result.caution, false);
    assert.match(result.findings[1], /also shows/);
  });

  it("finds the record's CIN on any page read, not only the home page", () => {
    const result = evaluate([page("Welcome"), page(`CIN ${RECORD.cin}`, "https://example.com/contact")]);
    assert.equal(result.outcome, "confirms");
    assert.deepEqual(result.cins[0].pages, ["https://example.com/contact"]);
  });

  it("contradicts, with a caution, when the site shows another RBI record's CIN and never the record's", () => {
    const result = evaluate([page(`CIN ${OTHER_CIN}`)]);
    assert.equal(result.outcome, "contradicts");
    assert.equal(result.caution, true);
    assert.equal(result.cins[0].relation, "other_rbi_record");
    assert.match(result.findings[0], /Other Registered Finance Private Limited/);
    assert.match(result.findings[0], /never U65910MH2001PLC123456/);
  });

  it("contradicts when the site shows a CIN no RBI record carries", () => {
    const result = evaluate([page(`CIN ${UNKNOWN_CIN}`)]);
    assert.equal(result.outcome, "contradicts");
    assert.equal(result.caution, true);
    assert.equal(result.cins[0].relation, "not_in_rbi_data");
  });

  it("says nothing either way when the site shows no CIN — an absence is not a caution", () => {
    const result = evaluate([page("Example Finance Limited — loans in minutes")]);
    assert.equal(result.outcome, "no_cin");
    assert.equal(result.caution, false);
    assert.equal(result.showsRecordName, true);
  });

  it("reports a name that is not printed exactly as registered", () => {
    const result = evaluate([page(`Example Finance · CIN ${RECORD.cin}`)]);
    assert.equal(result.showsRecordName, false);
    assert.match(result.findings.at(-1)!, /does not appear, exactly as registered/);
  });

  it("does not call a CIN a contradiction for a record the RBI holds no CIN for", () => {
    const bank: SiteIdentityRecord = { id: "rbi_bank:3", name: "Example Bank Limited", cin: null };
    const unknown = evaluate([page(`CIN ${UNKNOWN_CIN}`)], bank);
    assert.equal(unknown.outcome, "unverified_claim");
    assert.equal(unknown.caution, false);

    const another = evaluate([page(`CIN ${OTHER_CIN}`)], bank);
    assert.equal(another.outcome, "contradicts", "another RBI record's CIN still contradicts");
    assert.equal(another.caution, true);
  });
});

describe("a site the verification matched to no RBI record", () => {
  it("shows a CIN no RBI record carries as an unverified claim, with no caution", () => {
    const result = evaluate([page(`CIN ${UNKNOWN_CIN}`)], null);
    assert.equal(result.outcome, "unverified_claim");
    assert.equal(result.caution, false);
    assert.match(result.findings[0], /unverified claim/);
  });

  it("adds a caution when the site claims a registered company's CIN", () => {
    const result = evaluate([page(`CIN ${OTHER_CIN}`)], null);
    assert.equal(result.outcome, "other_rbi_record");
    assert.equal(result.caution, true);
    assert.match(result.findings[0], /can be copied/);
  });

  it("does not caution when that company's RBI record lists this very domain", () => {
    const result = evaluate([page(`CIN ${OTHER_CIN}`, "https://otherfinance.in/")], null, "otherfinance.in");
    assert.equal(result.outcome, "record_lists_this_site");
    assert.equal(result.caution, false);
    assert.match(result.findings[0], /does not change the result/);
  });
});

describe("a website that could not be read", () => {
  for (const failure of ["TIMEOUT", "QUOTA_EXCEEDED", "KEY_REJECTED", "RATE_LIMITED", "EXTRACT_FAILED", "REQUEST_FAILED"] as const) {
    it(`reports ${failure} as how the check ran, never as a finding`, () => {
      const result = evaluate([{ url: "https://example.com/", ok: false, title: null, text: "", failure }]);
      assert.equal(result.status, failure);
      assert.equal(result.outcome, "not_run");
      assert.equal(result.caution, false);
      assert.deepEqual(result.findings, []);
    });
  }

  it("keeps the home page's findings when only a further page failed", () => {
    const result = evaluate([
      page(`CIN ${OTHER_CIN}`),
      { url: "https://example.com/contact", ok: false, title: null, text: "", failure: "TIMEOUT" },
    ]);
    assert.equal(result.status, "COMPLETED");
    assert.equal(result.outcome, "contradicts");
    assert.equal(result.pages[1].failure, "TIMEOUT");
  });
});

// ---------------------------------------------------------------------------
// When the website is read
// ---------------------------------------------------------------------------

function verification(overrides: {
  hostname?: string | null;
  verdict?: VerificationResult["verdict"];
  regulatoryStatus?: VerificationResult["regulatory"]["status"];
  hasPrimary?: boolean;
  primaryHostnames?: readonly string[];
  primaryEmailDomains?: readonly string[];
  signals?: readonly Signal[];
  registryUnavailableReason?: string;
}): VerificationResult {
  return {
    query: { companyName: null },
    verdict: overrides.verdict ?? "gray",
    registryUnavailableReason: overrides.registryUnavailableReason,
    regulatory: {
      status: overrides.regulatoryStatus ?? "not_verified",
      primary: overrides.hasPrimary
        ? {
            entity: {
              id: "registered_nbfc:1",
              name: "Example Finance Limited",
              hostnames: overrides.primaryHostnames ?? [],
              emailDomains: overrides.primaryEmailDomains ?? [],
            },
          }
        : null,
    },
    website: { hostname: overrides.hostname === undefined ? "example.com" : overrides.hostname },
    signals: overrides.signals ?? [],
  } as unknown as VerificationResult;
}

const CRITICAL: Signal = {
  id: "otp_requested",
  category: "scam_behaviour",
  severity: "critical",
  origin: "heuristic",
  title: "You were asked for an OTP",
  explanation: "No lender needs one.",
  evidence: null,
  source: "What you told us",
  confidence: null,
} as Signal;

describe("the website-check trigger", () => {
  it("reads the website the user entered, and passes the matched record along", () => {
    const trigger = siteIdentityTrigger(verification({ verdict: "green", hasPrimary: true, regulatoryStatus: "verified" }));
    assert.equal(trigger.check, true);
    assert.equal(trigger.hostname, "example.com");
    assert.equal(trigger.discovered, false);
    assert.equal(trigger.recordId, "registered_nbfc:1");
  });

  it("reads a site the RBI data does not contain, with no record to compare", () => {
    const trigger = siteIdentityTrigger(verification({ verdict: "gray" }));
    assert.equal(trigger.check, true);
    assert.equal(trigger.recordId, null);
  });

  it("for a company search, reads the website the RBI record publishes", () => {
    const trigger = siteIdentityTrigger(
      verification({ hostname: null, verdict: "amber", hasPrimary: true, primaryHostnames: ["examplefinance.in"], primaryEmailDomains: ["other.in"] }),
    );
    assert.equal(trigger.check, true);
    assert.equal(trigger.hostname, "examplefinance.in");
    assert.equal(trigger.discovered, true);
  });

  it("falls back to the domain of the contact address the RBI holds", () => {
    const trigger = siteIdentityTrigger(
      verification({ hostname: null, verdict: "green", hasPrimary: true, primaryEmailDomains: ["examplefinance.in"] }),
    );
    assert.equal(trigger.hostname, "examplefinance.in");
    assert.equal(trigger.discovered, true);
  });

  it("does not mistake a lender's mail provider for its website", () => {
    const trigger = siteIdentityTrigger(
      verification({ hostname: null, verdict: "green", hasPrimary: true, primaryEmailDomains: ["gmail.com"] }),
    );
    assert.equal(trigger.check, false);
  });

  it("does not run without any website to read", () => {
    assert.equal(siteIdentityTrigger(verification({ hostname: null })).check, false);
  });

  it("does not run once the RBI lists, the user's answers or a RED verdict have settled it", () => {
    assert.equal(siteIdentityTrigger(verification({ verdict: "red", regulatoryStatus: "cancelled", hasPrimary: true })).check, false);
    assert.equal(siteIdentityTrigger(verification({ verdict: "amber", regulatoryStatus: "conflicting", hasPrimary: true })).check, false);
    assert.equal(siteIdentityTrigger(verification({ verdict: "amber", signals: [CRITICAL] })).check, false);
    assert.equal(siteIdentityTrigger(verification({ verdict: "red" })).check, false);
  });

  it("does not run when the RBI reference data could not be read", () => {
    assert.equal(siteIdentityTrigger(verification({ registryUnavailableReason: "index missing" })).check, false);
  });
});
