/**
 * A website input: who owns the site, and the verdict that follows.
 *
 * Every AnySearch answer here is a fake page; no test makes a network call
 * (the engine's own home-page fetch is skipped, and the site reader is always
 * injected). The RBI side is the real compiled index.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isEntityIndexBuilt } from "../src/lib/index/store.ts";
import { registrableDomain } from "../src/lib/normalize.ts";
import type { ExtractResult } from "../src/lib/site-identity/anysearch.ts";
import { applyWebsiteOwner, otherConcerns } from "../src/lib/website-owner/apply.ts";
import { chooseOwnerPages } from "../src/lib/website-owner/pages.ts";
import { readOwnerPages } from "../src/lib/website-owner/read.ts";
import type { WebsiteOwnerFindings } from "../src/lib/website-owner/types.ts";
import { resolveHeadline } from "../src/lib/verify/headline.ts";
import { verify } from "../src/lib/verify/engine.ts";
import { parseVerificationRequest } from "../src/lib/verify/input.ts";
import type { Signal } from "../src/lib/verify/signals.ts";
import type { VerificationResult } from "../src/lib/verify/types.ts";

const INNOFIN = { name: "Innofin Solutions Private Limited", cin: "U74999MH2015PTC266499" };
/** Registered with the RBI under a gmail.com address only: no domain on file. */
const TWENTIETH = { name: "20Th Century Holdings Private Limited", cin: "U67120MH1980PTC022516" };
const SEVENTH = { name: "7VIK Finvestment Private Limited", cin: "U65999DL2016PTC304205" };
const UNKNOWN_CIN = "U74999KA2020PTC999999";

type Failure = Exclude<ExtractResult, { ok: true }>["failure"];

/** A fake AnySearch for one site: URL -> page content. Anything else fails. */
function fakeSite(pages: Record<string, string>, failure: Failure = "EXTRACT_FAILED") {
  const calls: string[] = [];
  const extract = async (url: string): Promise<ExtractResult> => {
    calls.push(url);
    const content = pages[url];
    return content === undefined
      ? { ok: false, url, failure, httpStatus: null, requestId: null }
      : { ok: true, url, title: null, content };
  };
  return {
    calls,
    readSite: (hostname: string) => readOwnerPages(hostname, { extract, useCache: false }),
  };
}

async function check(website: string, pages: Record<string, string>, failure?: Failure, extra: object = {}) {
  const site = fakeSite(pages, failure);
  const result = await verify(parseVerificationRequest({ website, ...extra }), {
    skipWebsiteCheck: true,
    readSite: site.readSite,
  });
  return { result, owner: result.websiteOwner!, banner: resolveHeadline(result, null), calls: site.calls };
}

const home = (host: string) => `https://${host}/`;

// ---------------------------------------------------------------------------
// 1. The RBI-recorded domain
// ---------------------------------------------------------------------------

describe("rule 1: the site's domain is a record's RBI-recorded e-mail domain", { skip: !isEntityIndexBuilt() }, () => {
  it("lendenclub.com is LOW RISK, matched by domain, without reading the site", async () => {
    const run = await check("lendenclub.com", {});
    assert.equal(run.owner.outcome, "domain_match");
    assert.equal(run.owner.owner?.name, INNOFIN.name);
    assert.equal(run.result.verdict, "green");
    assert.equal(run.banner.short, "LOW RISK");
    assert.match(run.banner.line, /Innofin Solutions Private Limited, U74999MH2015PTC266499 — matched by domain/);
    assert.deepEqual(run.calls, [], "no AnySearch call was spent");
  });

  it("compares registrable domains: www., sub-domains and case do not matter", async () => {
    for (const website of ["https://WWW.LendenClub.com/loans", "app.lendenclub.com"]) {
      const run = await check(website, {});
      assert.equal(run.owner.outcome, "domain_match", website);
    }
    assert.equal(registrableDomain("loans.example.co.in"), "example.co.in");
    assert.equal(registrableDomain("sbi.bank.in"), "sbi.bank.in");
  });

  it("never matches a free-mail domain, or a domain the RBI records for more than one record", async () => {
    for (const website of ["gmail.com", "dabur.com"]) {
      const run = await check(website, { [home(website)]: "Welcome" });
      assert.notEqual(run.owner.outcome, "domain_match", website);
      assert.equal(run.calls[0], home(website), `${website} had to be read instead`);
    }
  });

  it("works without reading anything, even when the website check is switched off", async () => {
    const result = await verify(parseVerificationRequest({ website: "lendenclub.com" }), { skipWebsiteCheck: true });
    assert.equal(result.websiteOwner?.outcome, "domain_match");
    assert.equal(result.verdict, "green");
  });
});

// ---------------------------------------------------------------------------
// 2-4. Reading the site
// ---------------------------------------------------------------------------

describe("rules 2-4: the owner printed on the site", { skip: !isEntityIndexBuilt() }, () => {
  it("a site naming a Gmail-registered NBFC is LOW RISK: owner named and found in RBI records", async () => {
    const run = await check("twentieth-century-loans.in", {
      [home("twentieth-century-loans.in")]: "Loans for everyone. © 2026 20th Century Holdings Pvt. Ltd., Mumbai",
    });
    assert.equal(run.owner.outcome, "owner_found");
    assert.equal(run.owner.foundBy, "name");
    assert.equal(run.result.verdict, "green");
    assert.equal(run.banner.short, "LOW RISK");
    assert.equal(
      run.banner.line,
      `Owner named on this website: ${TWENTIETH.name}, ${TWENTIETH.cin} — found in RBI records.`,
    );
  });

  it("finds the owner by CIN, which takes precedence over names", async () => {
    const run = await check("twentieth-century-loans.in", {
      [home("twentieth-century-loans.in")]: `20th Century Holdings Private Limited · CIN: ${TWENTIETH.cin} · Escrow with HDFC Bank Ltd.`,
    });
    assert.equal(run.owner.outcome, "owner_found");
    assert.equal(run.owner.foundBy, "cin");
    assert.equal(run.owner.owner?.cin, TWENTIETH.cin);
  });

  it('"lendenclub-loans.com" naming Innofin is HIGH RISK: possible impersonation', async () => {
    const run = await check("lendenclub-loans.com", {
      [home("lendenclub-loans.com")]: `Instant loans by Innofin Solutions Pvt Ltd (CIN ${INNOFIN.cin}).`,
    });
    assert.equal(run.owner.outcome, "impersonation");
    assert.equal(run.result.verdict, "red");
    assert.equal(run.banner.short, "HIGH RISK");
    assert.equal(
      run.banner.line,
      `This site names ${INNOFIN.name}, but RBI records ${INNOFIN.name}'s domain as lendenclub.com. Possible impersonation.`,
    );
  });

  it("a site naming a bank it is not is HIGH RISK: the RBI records the bank's own website", async () => {
    const run = await check("sbi-instant-loans.in", { [home("sbi-instant-loans.in")]: "A State Bank of India loan offer" });
    assert.equal(run.owner.outcome, "impersonation");
    assert.match(run.owner.statement, /sbi\.bank\.in/);
  });

  it("a site naming nobody is HIGH RISK", async () => {
    const run = await check("quick-loan-offers.in", { [home("quick-loan-offers.in")]: "Instant loans! Apply now. No documents." });
    assert.equal(run.owner.outcome, "no_owner");
    assert.equal(run.result.verdict, "red");
    assert.equal(run.banner.short, "HIGH RISK");
  });

  it("a CIN in no RBI record is HIGH RISK: the owner is not in the RBI data", async () => {
    const run = await check("quick-loan-offers.in", { [home("quick-loan-offers.in")]: `QuickLoan Tech · CIN ${UNKNOWN_CIN}` });
    assert.equal(run.owner.outcome, "owner_not_in_rbi");
    assert.equal(run.result.verdict, "red");
  });

  it("a company only on the cancelled list is not an owner found in RBI records", async () => {
    const run = await check("agroha-loans.in", { [home("agroha-loans.in")]: "Agroha Savings Limited — deposits and loans" });
    assert.equal(run.owner.outcome, "no_owner");
    assert.equal(run.result.verdict, "red");
  });

  it("a CIN and a name that point to different RBI records are HIGH RISK", async () => {
    const run = await check("mixed-lender.in", {
      [home("mixed-lender.in")]: `${SEVENTH.name} · CIN ${TWENTIETH.cin}`,
    });
    assert.equal(run.owner.outcome, "conflict");
    assert.equal(run.result.verdict, "red");
    assert.match(run.owner.statement, /belongs to 20Th Century Holdings Private Limited/);
  });

  it("several RBI-registered companies and no CIN is HIGH RISK: the owner cannot be singled out", async () => {
    const run = await check("many-lenders.in", { [home("many-lenders.in")]: `Partners: ${TWENTIETH.name}, ${SEVENTH.name}` });
    assert.equal(run.owner.outcome, "ambiguous");
    assert.equal(run.result.verdict, "red");
  });

  it("a bank named beside one NBFC does not make the owner ambiguous", async () => {
    const run = await check("twentieth-century-loans.in", {
      [home("twentieth-century-loans.in")]: `${TWENTIETH.name} — repayments collected by State Bank of India`,
    });
    assert.equal(run.owner.outcome, "owner_found");
    assert.equal(run.owner.owner?.name, TWENTIETH.name);
  });

  it("reads the home page and at most four owner pages, one each, on the same site only", async () => {
    const host = "twentieth-century-loans.in";
    const run = await check(host, {
      [home(host)]:
        "[Blog](/blog) [About us](/about) [Privacy](/privacy) [Terms](/terms) [Contact](/contact) " +
        "[Grievance redressal](/grievance) [Their contact](https://elsewhere.example/contact)",
      [`https://${host}/contact`]: `Registered office: ${TWENTIETH.name}, CIN ${TWENTIETH.cin}`,
    });
    assert.deepEqual(run.calls, [
      home(host),
      `https://${host}/grievance`,
      `https://${host}/contact`,
      `https://${host}/about`,
      `https://${host}/terms`,
    ]);
    assert.equal(run.owner.outcome, "owner_found", "the CIN on the contact page was found");
    assert.equal(run.owner.pages.length, 5);
  });
});

// ---------------------------------------------------------------------------
// The site could not be read
// ---------------------------------------------------------------------------

describe("AnySearch failed: NOT VERIFIED, never HIGH RISK and never LOW RISK", { skip: !isEntityIndexBuilt() }, () => {
  for (const failure of ["TIMEOUT", "QUOTA_EXCEEDED", "RATE_LIMITED", "KEY_REJECTED", "NOT_CONFIGURED", "REQUEST_FAILED"] as const) {
    it(`${failure} -> NOT VERIFIED`, async () => {
      const run = await check("quick-loan-offers.in", {}, failure);
      assert.equal(run.owner.status, failure);
      assert.equal(run.owner.outcome, "not_verified");
      assert.equal(run.result.verdict, "gray");
      assert.equal(run.banner.short, "NOT VERIFIED");
      assert.equal(run.banner.tone, "gray");
    });
  }

  it("a website check switched off for the request is NOT VERIFIED, not HIGH RISK", async () => {
    const result = await verify(parseVerificationRequest({ website: "quick-loan-offers.in" }), { skipWebsiteCheck: true });
    assert.equal(result.websiteOwner?.status, "SKIPPED");
    assert.equal(result.verdict, "gray");
    assert.equal(result.verdictShort, "NOT VERIFIED");
  });
});

// ---------------------------------------------------------------------------
// The other checks still count
// ---------------------------------------------------------------------------

describe("the other checks can only make it worse", { skip: !isEntityIndexBuilt() }, () => {
  it("a conclusive answer about what the lender asked for stays HIGH RISK, and the site is not read", async () => {
    const run = await check("lendenclub.com", {}, undefined, { disclosures: { requestedOtpOrPin: true }, disclosuresAnswered: true });
    assert.equal(run.result.verdict, "red");
    assert.equal(run.result.websiteOwner, undefined);
  });

  it("a medium or worse concern from those checks keeps a LOW RISK owner at CAUTION", () => {
    const concern = {
      id: "x",
      category: "loan_terms",
      severity: "medium",
      title: "The fee is unusually high",
      explanation: "Processing fees above 5% are unusual.",
    } as Signal;
    const base = { signals: [concern], matrix: [], verdict: "gray" } as unknown as VerificationResult;
    const owner = { outcome: "owner_found", verdict: "green", statement: "Owner named on this website: X.", details: [] } as unknown as WebsiteOwnerFindings;
    assert.deepEqual(otherConcerns(base.signals), [concern]);
    assert.equal(applyWebsiteOwner(base, owner).verdict, "amber");
    assert.equal(applyWebsiteOwner({ ...base, signals: [] }, owner).verdict, "green");
  });

  it("company-name and CIN searches do not use the website-owner rule", async () => {
    const result = await verify(parseVerificationRequest({ website: "lendenclub.com", companyName: "Bajaj Finance" }), {
      skipWebsiteCheck: true,
      readSite: async () => {
        throw new Error("must not be called");
      },
    });
    assert.equal(result.websiteOwner, undefined);
  });
});

describe("choosing owner pages", () => {
  it("takes one page per category, in priority order, and never another site or a file", () => {
    const links = [
      { url: "https://x.in/privacy-policy", label: "Privacy" },
      { url: "https://x.in/privacy-2", label: "Privacy again" },
      { url: "https://x.in/terms.pdf", label: "Terms" },
      { url: "https://x.in/about-us", label: "About" },
    ];
    assert.deepEqual(
      chooseOwnerPages(links, "https://x.in/").map((link) => link.url),
      ["https://x.in/about-us", "https://x.in/privacy-policy"],
    );
  });
});

