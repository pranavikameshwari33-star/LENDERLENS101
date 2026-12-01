/**
 * A website input: who owns the site, and the verdict that follows.
 *
 * Every AnySearch answer here is fake; no test makes a network call (the
 * engine's own home-page fetch is skipped, and AnySearch is always injected).
 * The RBI side is the real compiled index.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isEntityIndexBuilt, loadEntityIndex } from "../src/lib/index/store.ts";
import { registrableDomain } from "../src/lib/normalize.ts";
import { searchWeb, type ExtractResult, type SearchResult } from "../src/lib/site-identity/anysearch.ts";
import { applyWebsiteOwner, otherConcerns } from "../src/lib/website-owner/apply.ts";
import { mentionsIn } from "../src/lib/website-owner/brand.ts";
import { cachedOwner, forgetOwners, rememberOwner, VERDICT_TTL_MS } from "../src/lib/website-owner/cache.ts";
import { classifyHit, isOnDomain, mentionsDomain, ownerQueries, warningWord } from "../src/lib/website-owner/evidence.ts";
import { chooseLendingAppsPage, chooseOwnerPages } from "../src/lib/website-owner/pages.ts";
import {
  callTimeout,
  gatherOfficialEvidence,
  gatherOwnerEvidence,
  OFFICIAL_HOME_MS,
  ownerCallTimeout,
} from "../src/lib/website-owner/read.ts";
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

interface FakeHit {
  readonly url: string;
  readonly title?: string;
  readonly snippet?: string;
}

interface FakeAnySearch {
  /** Results for every query, or per query. */
  readonly hits?: readonly FakeHit[] | Readonly<Record<string, readonly FakeHit[]>>;
  /** URL -> page content. Any other URL fails with `pageFailure`. */
  readonly pages?: Readonly<Record<string, string | { readonly title: string; readonly content: string }>>;
  /** Every search fails with this; or, per query, only the queries named. */
  readonly searchFailure?: Failure | Readonly<Record<string, Failure>>;
  readonly pageFailure?: Failure;
}

/** A fake AnySearch: search and extract. Records every call. */
function fakeAnySearch(fake: FakeAnySearch = {}) {
  const calls: string[] = [];
  const search = async (query: string): Promise<SearchResult> => {
    calls.push(`search: ${query}`);
    const failure =
      typeof fake.searchFailure === "string" ? fake.searchFailure : fake.searchFailure?.[query];
    if (failure) return { ok: false, query, failure, httpStatus: null, requestId: null };
    const hits = Array.isArray(fake.hits) ? fake.hits : ((fake.hits as Record<string, FakeHit[]> | undefined)?.[query] ?? []);
    return {
      ok: true,
      query,
      hits: hits.map((hit) => ({ url: hit.url, title: hit.title ?? null, snippet: hit.snippet ?? "", content: "" })),
    };
  };
  const extract = async (url: string): Promise<ExtractResult> => {
    calls.push(`extract: ${url}`);
    const page = fake.pages?.[url];
    const content = typeof page === "string" ? page : page?.content;
    const title = typeof page === "string" ? null : (page?.title ?? null);
    return content === undefined
      ? { ok: false, url, failure: fake.pageFailure ?? "EXTRACT_FAILED", httpStatus: null, requestId: null }
      : { ok: true, url, title, content };
  };
  return {
    calls,
    readSite: (hostname: string, domain: string) => gatherOwnerEvidence(hostname, domain, { search, extract, useCache: false }),
    readOfficialSite: (official: string, domain: string) => gatherOfficialEvidence(official, domain, { search, extract }),
  };
}

async function check(website: string, fake: FakeAnySearch = {}, extra: object = {}) {
  const anySearch = fakeAnySearch(fake);
  const result = await verify(parseVerificationRequest({ website, ...extra }), {
    skipWebsiteCheck: true,
    readSite: anySearch.readSite,
    readOfficialSite: anySearch.readOfficialSite,
    // These tests are about the AnySearch rules, on real lenders' domains that
    // RBI's DLA directory also lists; the directory has its own tests (dla-directory.test.ts).
    dlaDirectory: null,
  });
  return { result, owner: result.websiteOwner!, banner: resolveHeadline(result, null), calls: anySearch.calls };
}

const home = (host: string) => `https://${host}/`;
const SITE = "twentieth-century-loans.in";

// ---------------------------------------------------------------------------
// 1. The RBI-recorded domain
// ---------------------------------------------------------------------------

describe("rule 1: the site's domain is a record's RBI-recorded e-mail domain", { skip: !isEntityIndexBuilt() }, () => {
  it("lendenclub.com is LOW RISK, matched by domain, without any AnySearch call", async () => {
    const run = await check("lendenclub.com");
    assert.equal(run.owner.outcome, "domain_match");
    assert.equal(run.owner.owner?.name, INNOFIN.name);
    assert.equal(run.result.verdict, "green");
    assert.equal(run.banner.short, "LOW RISK");
    assert.equal(
      run.banner.line,
      `Owner of lendenclub.com: ${INNOFIN.name}, ${INNOFIN.cin} — matched by domain in RBI records.`,
    );
    assert.deepEqual(run.calls, [], "no AnySearch call was spent");
  });

  it("compares registrable domains: www., sub-domains and case do not matter", async () => {
    for (const website of ["https://WWW.LendenClub.com/loans", "app.lendenclub.com"]) {
      const run = await check(website);
      assert.equal(run.owner.outcome, "domain_match", website);
    }
    assert.equal(registrableDomain("loans.example.co.in"), "example.co.in");
    assert.equal(registrableDomain("sbi.bank.in"), "sbi.bank.in");
  });

  it("never matches a free-mail domain, or a domain the RBI records for more than one record", async () => {
    for (const website of ["gmail.com", "dabur.com"]) {
      const run = await check(website);
      assert.notEqual(run.owner.outcome, "domain_match", website);
      assert.ok(run.calls.includes(`search: who owns ${website}`), `${website} had to be searched instead`);
    }
  });

  it("works without any AnySearch call, even when the website check is switched off", async () => {
    const result = await verify(parseVerificationRequest({ website: "lendenclub.com" }), { skipWebsiteCheck: true });
    assert.equal(result.websiteOwner?.outcome, "domain_match");
    assert.equal(result.verdict, "green");
  });
});

// ---------------------------------------------------------------------------
// 2. What is asked of AnySearch
// ---------------------------------------------------------------------------

describe("rule 2: three searches for who owns the domain, and the site's own pages", () => {
  it("searches for the registrable domain, and reads the home page and one About, Privacy, Terms and Contact page", async () => {
    const host = `www.${SITE}`;
    const anySearch = fakeAnySearch({
      pages: {
        [home(host)]:
          "[Blog](/blog) [About us](/about) [Privacy](/privacy) [Terms](/terms) [Contact](/contact) " +
          "[Grievance redressal](/grievance) [Their contact](https://elsewhere.example/contact) [Logo](/about.jpg)",
      },
    });
    const evidence = await anySearch.readSite(host, SITE);
    assert.deepEqual(ownerQueries(SITE), [`who owns ${SITE}`, `${SITE} company`, `${SITE} operated by`]);
    assert.deepEqual(anySearch.calls, [
      `search: who owns ${SITE}`,
      `search: ${SITE} company`,
      `search: ${SITE} operated by`,
      `extract: ${home(host)}`,
      `extract: https://${host}/about`,
      `extract: https://${host}/privacy`,
      `extract: https://${host}/terms`,
      `extract: https://${host}/contact`,
    ]);
    assert.equal(evidence.searches.length, 3);
    assert.equal(evidence.pages.length, 5);
  });

  it("chooses one page per category, in order, and never another site or a file", () => {
    const links = [
      { url: "https://x.in/privacy-policy", label: "Privacy" },
      { url: "https://x.in/privacy-2", label: "Privacy again" },
      { url: "https://x.in/terms.pdf", label: "Terms" },
      { url: "https://x.in/about-us", label: "About" },
      { url: "https://x.in/grievance", label: "Grievance" },
    ];
    assert.deepEqual(
      chooseOwnerPages(links, "https://x.in/").map((link) => link.url),
      ["https://x.in/about-us", "https://x.in/privacy-policy"],
    );
  });
});

// ---------------------------------------------------------------------------
// 3. Which results count
// ---------------------------------------------------------------------------

describe("rule 3: only results about this domain, and none that warn about it", () => {
  it("a result is about the domain when its URL is on it, or its text names it as a whole host name", () => {
    assert.ok(isOnDomain("https://www.faircent.com/about", "faircent.com"));
    assert.ok(isOnDomain("https://faircent.com", "faircent.com"));
    assert.ok(!isOnDomain("https://notfaircent.com/", "faircent.com"));
    assert.ok(!isOnDomain("https://faircent.com.example.in/", "faircent.com"));
    assert.ok(!isOnDomain("not a url", "faircent.com"));

    assert.ok(mentionsDomain("Faircent.com is India's largest", "faircent.com"));
    assert.ok(mentionsDomain("Website: www.faircent.com.", "faircent.com"));
    assert.ok(mentionsDomain("(faircent.com)", "faircent.com"));
    assert.ok(!mentionsDomain("visit notfaircent.com", "faircent.com"));
    assert.ok(!mentionsDomain("visit my-faircent.com", "faircent.com"));
    assert.ok(!mentionsDomain("faircent.com.example.in", "faircent.com"));
    assert.ok(!mentionsDomain("Faircent is a lender", "faircent.com"));
  });

  it("recognises the warning words", () => {
    for (const text of [
      "Is x.in fake?",
      "x.in scam alert",
      "x.in scammers",
      "fraudulent site x.in",
      "x.in is impersonating a bank",
      "an impersonator at x.in",
      "x.in is a clone of y.in",
      "x.in is not affiliated with Y Finance",
    ]) {
      assert.ok(warningWord(text), text);
    }
    assert.equal(warningWord("x.in is a registered NBFC"), null);
    assert.equal(warningWord("Fakhruddin Finance, x.in"), null);
  });

  it("classifies a result: on the site, a mention elsewhere, a warning, or unrelated", () => {
    const d = "x.in";
    assert.equal(classifyHit({ url: "https://www.x.in/a", title: null, snippet: "", content: "" }, d).use, "site");
    assert.equal(classifyHit({ url: "https://in.linkedin.com/c", title: "x.in", snippet: "", content: "" }, d).use, "mention");
    assert.deepEqual(classifyHit({ url: "https://q.com/", title: "Is x.in a scam?", snippet: "", content: "" }, d), {
      use: "warning",
      word: "scam",
    });
    assert.equal(classifyHit({ url: "https://q.com/", title: "A scam", snippet: "", content: "" }, d).use, "unrelated");
  });
});

// ---------------------------------------------------------------------------
// 4. The candidates against the RBI records
// ---------------------------------------------------------------------------

describe("rule 4: owner candidates run against the RBI records", { skip: !isEntityIndexBuilt() }, () => {
  it("a search result on the site naming a Gmail-registered NBFC is LOW RISK, with the source shown", async () => {
    const run = await check(SITE, {
      hits: { [`${SITE} operated by`]: [{ url: `https://www.${SITE}/about`, title: "About", snippet: "Run by 20th Century Holdings Pvt. Ltd., Mumbai" }] },
    });
    assert.equal(run.owner.outcome, "owner_found");
    assert.equal(run.owner.foundBy, "name");
    assert.equal(run.result.verdict, "green");
    assert.equal(run.banner.short, "LOW RISK");
    assert.equal(run.banner.line, `Owner of ${SITE}: ${TWENTIETH.name}, ${TWENTIETH.cin} — found in RBI records.`);
    assert.deepEqual(run.owner.sources, [
      { url: `https://www.${SITE}/about`, title: "About", via: "search", query: `${SITE} operated by`, onSite: true },
    ]);
    assert.ok(run.owner.details.some((line) => line.includes(`https://www.${SITE}/about`) && line.includes(`search “${SITE} operated by”`)));
  });

  it("a result elsewhere that mentions the domain counts, and says so", async () => {
    const run = await check(SITE, {
      hits: [{ url: "https://in.linkedin.com/company/x", title: "X", snippet: `${SITE} is owned by 20th Century Holdings Private Limited` }],
    });
    assert.equal(run.owner.outcome, "owner_found");
    assert.equal(run.owner.sources[0].onSite, false);
    assert.ok(run.owner.details.some((line) => line.startsWith("This comes from other websites")));
  });

  it("the site's own page counts, as a page", async () => {
    const run = await check(SITE, { pages: { [home(SITE)]: `© 2026 ${TWENTIETH.name}` } });
    assert.equal(run.owner.outcome, "owner_found");
    assert.equal(run.owner.sources[0].via, "page");
  });

  it("a result that is not about the domain is not used", async () => {
    const run = await check(SITE, {
      hits: [
        { url: "https://news.example/a", title: "Lenders", snippet: `${TWENTIETH.name} raises funds` },
        { url: "https://news.example/b", title: "Lenders", snippet: `x${SITE} by ${TWENTIETH.name}` },
      ],
    });
    assert.equal(run.owner.outcome, "no_owner");
    assert.equal(run.result.verdict, "gray");
  });

  it("a result that warns about the domain is not used, and is listed", async () => {
    const run = await check(SITE, {
      hits: [{ url: "https://forum.example/t", title: `Is ${SITE} fake?`, snippet: `It claims to be ${TWENTIETH.name}` }],
    });
    assert.equal(run.owner.outcome, "no_owner");
    assert.deepEqual(run.owner.warnings, [{ url: "https://forum.example/t", title: `Is ${SITE} fake?`, word: "fake" }]);
    assert.equal(run.banner.short, "NOT VERIFIED");
  });

  it("evidence from the site itself is used before results elsewhere", async () => {
    const run = await check(SITE, {
      hits: [
        { url: "https://directory.example/x", title: "x", snippet: `${SITE} — ${SEVENTH.name}` },
        { url: `https://${SITE}/terms`, title: "Terms", snippet: `These terms are between you and ${TWENTIETH.name}` },
      ],
    });
    assert.equal(run.owner.outcome, "owner_found");
    assert.equal(run.owner.owner?.name, TWENTIETH.name);
  });

  it("finds the owner by CIN, which takes precedence over names", async () => {
    const run = await check(SITE, {
      pages: { [home(SITE)]: `20th Century Holdings Private Limited · CIN: ${TWENTIETH.cin} · Escrow with HDFC Bank Ltd.` },
    });
    assert.equal(run.owner.outcome, "owner_found");
    assert.equal(run.owner.foundBy, "cin");
    assert.equal(run.owner.owner?.cin, TWENTIETH.cin);
  });

  it('"lendenclub-loans.com" tied to Innofin is HIGH RISK: possible impersonation', async () => {
    const run = await check("lendenclub-loans.com", {
      hits: [{ url: "https://lendenclub-loans.com/", title: "Instant loans", snippet: `Loans by Innofin Solutions Pvt Ltd (CIN ${INNOFIN.cin}).` }],
      pages: { [home("lendenclub.com")]: "LenDenClub — P2P lending. [Contact](/contact)" },
    });
    assert.equal(run.owner.outcome, "impersonation");
    assert.equal(run.result.verdict, "red");
    assert.equal(run.banner.short, "HIGH RISK");
    assert.equal(
      run.banner.line,
      `lendenclub-loans.com is tied to ${INNOFIN.name}, but RBI records ${INNOFIN.name}'s domain as lendenclub.com. Possible impersonation.`,
    );
  });

  it("a site presenting itself as a bank it is not is HIGH RISK: the RBI records the bank's own website", async () => {
    const run = await check("sbi-instant-loans.in", {
      pages: {
        [home("sbi-instant-loans.in")]: { title: "State Bank of India — Instant Loans", content: "Apply for an instant loan." },
        [home("sbi.bank.in")]: "State Bank of India",
      },
    });
    assert.equal(run.owner.outcome, "impersonation");
    assert.match(run.owner.statement, /sbi\.bank\.in/);
  });

  it('"registered with the Reserve Bank of India" does not name Bank of India', async () => {
    const run = await check(SITE, {
      hits: [{ url: `https://${SITE}/`, title: "Loans", snippet: "An NBFC registered with the Reserve Bank of India." }],
    });
    assert.equal(run.owner.outcome, "no_owner");
    assert.deepEqual(run.owner.namesFound, []);
    // The bank itself is still found when it is named.
    const bank = await check(SITE, { hits: [{ url: `https://${SITE}/`, title: "Loans", snippet: "This site is operated by Bank of India" }] });
    assert.deepEqual(bank.owner.namesFound, ["Bank of India"]);
  });

  it("no owner found is NOT VERIFIED, not HIGH RISK", async () => {
    const run = await check("quick-loan-offers.in", {
      hits: [{ url: "https://quick-loan-offers.in/", title: "Instant loans!", snippet: "Apply now. No documents." }],
      pages: { [home("quick-loan-offers.in")]: "Instant loans! Apply now." },
    });
    assert.equal(run.owner.outcome, "no_owner");
    assert.equal(run.owner.status, "COMPLETED");
    assert.equal(run.result.verdict, "gray");
    assert.equal(run.banner.short, "NOT VERIFIED");
    assert.match(run.banner.line, /could not find who owns quick-loan-offers\.in/);
  });

  it("a CIN in no RBI record is NOT VERIFIED: the owner is not found in RBI records", async () => {
    const run = await check("quick-loan-offers.in", { pages: { [home("quick-loan-offers.in")]: `QuickLoan Tech · CIN ${UNKNOWN_CIN}` } });
    assert.equal(run.owner.outcome, "owner_not_in_rbi");
    assert.equal(run.result.verdict, "gray");
    assert.equal(run.banner.short, "NOT VERIFIED");
  });

  it("a company only on the cancelled list is not an owner found in RBI records", async () => {
    const run = await check("agroha-loans.in", { pages: { [home("agroha-loans.in")]: "Agroha Savings Limited — deposits and loans" } });
    assert.equal(run.owner.outcome, "no_owner");
    assert.equal(run.result.verdict, "gray");
  });

  it("a CIN and a name that point to different RBI records are NOT VERIFIED: the owner cannot be told", async () => {
    const run = await check("mixed-lender.in", { pages: { [home("mixed-lender.in")]: `${SEVENTH.name} · CIN ${TWENTIETH.cin}` } });
    assert.equal(run.owner.outcome, "ambiguous");
    assert.equal(run.result.verdict, "gray");
    assert.match(run.owner.statement, /belongs to 20Th Century Holdings Private Limited/);
  });

  it("several RBI-registered companies and no CIN are NOT VERIFIED", async () => {
    const run = await check("many-lenders.in", { pages: { [home("many-lenders.in")]: `Partners: ${TWENTIETH.name}, ${SEVENTH.name}` } });
    assert.equal(run.owner.outcome, "ambiguous");
    assert.equal(run.result.verdict, "gray");
  });

  it("a bank named beside one NBFC does not make the owner ambiguous", async () => {
    const run = await check(SITE, { pages: { [home(SITE)]: `${TWENTIETH.name} — repayments collected by State Bank of India` } });
    assert.equal(run.owner.outcome, "owner_found");
    assert.equal(run.owner.owner?.name, TWENTIETH.name);
  });
});

// ---------------------------------------------------------------------------
// 5. A brand site: does the owner's official domain vouch for it?
// ---------------------------------------------------------------------------

const KRAZYBEE = { name: "Krazybee Services Limited", cin: "U65100KA2016PLC086990", domain: "krazybee.com" };
const BRAND = "kreditbee.in";
const LOOKALIKE = "kreditbee-loans.in";
/** The site names its operator, whose RBI-recorded domain is krazybee.com. */
const brandSite = (domain: string) => ({ [home(domain)]: "KreditBee is operated by KrazyBee Services Limited, an NBFC." });

describe("rule 5: a site tied to a company with another RBI-recorded domain", { skip: !isEntityIndexBuilt() }, () => {
  it("reads the official domain: two searches, its home page, then its About page", async () => {
    const run = await check(BRAND, {
      pages: { ...brandSite(BRAND), [home(KRAZYBEE.domain)]: "[About us](/about-us) [Careers](/careers)" },
    });
    assert.deepEqual(run.calls.slice(-4), [
      `search: site:${KRAZYBEE.domain} ${BRAND}`,
      `search: ${KRAZYBEE.domain}`,
      `extract: ${home(KRAZYBEE.domain)}`,
      `extract: https://${KRAZYBEE.domain}/about-us`,
    ]);
  });

  it("the official home page links to the site: LOW RISK, brand site confirmed by the official domain", async () => {
    const run = await check(BRAND, {
      pages: {
        ...brandSite(BRAND),
        [home(KRAZYBEE.domain)]: "Digital App Name: **KreditBee** Website: [https://www.kreditbee.in](https://www.kreditbee.in)",
      },
    });
    assert.equal(run.owner.outcome, "brand_site");
    assert.equal(run.owner.owner?.name, KRAZYBEE.name);
    assert.equal(run.result.verdict, "green");
    assert.equal(run.banner.short, "LOW RISK");
    assert.equal(run.banner.line, `Brand site of ${KRAZYBEE.name}, confirmed by ${KRAZYBEE.domain}.`);
    assert.equal(run.owner.brandChecks[0].result, "vouches");
    assert.equal(run.owner.brandChecks[0].vouchedBy[0].url, home(KRAZYBEE.domain));
    assert.ok(run.owner.details.some((line) => line.startsWith("Official page:") && line.includes("www.kreditbee.in")));
  });

  it("the About page alone, or a search result on the official domain, is enough", async () => {
    const about = await check(BRAND, {
      pages: {
        ...brandSite(BRAND),
        [home(KRAZYBEE.domain)]: "[About](/about)",
        [`https://${KRAZYBEE.domain}/about`]: "Our consumer app is available at kreditbee.in.",
      },
    });
    assert.equal(about.owner.outcome, "brand_site");

    const searched = await check(BRAND, {
      pages: { ...brandSite(BRAND), [home(KRAZYBEE.domain)]: "Welcome" },
      hits: { [`site:${KRAZYBEE.domain} ${BRAND}`]: [{ url: "https://www.krazybee.com/lsp", title: "LSPs", snippet: "KreditBee (www.kreditbee.in)" }] },
    });
    assert.equal(searched.owner.outcome, "brand_site");
    assert.equal(searched.owner.brandChecks[0].vouchedBy[0].via, "search");
  });

  it("a search result NOT on the official domain does not vouch (AnySearch ignores site:)", async () => {
    const run = await check(BRAND, {
      pages: { ...brandSite(BRAND), [home(KRAZYBEE.domain)]: "Welcome" },
      hits: { [`site:${KRAZYBEE.domain} ${BRAND}`]: [{ url: "https://www.kreditbee.in/", title: "KreditBee", snippet: "kreditbee.in by krazybee.com" }] },
    });
    assert.equal(run.owner.outcome, "impersonation");
    assert.equal(run.owner.brandChecks[0].searches[0].used, 0);
  });

  it("the official domain read and silent: HIGH RISK, possible impersonation", async () => {
    const run = await check(LOOKALIKE, {
      pages: { ...brandSite(LOOKALIKE), [home(KRAZYBEE.domain)]: "Website: [https://www.kreditbee.in](https://www.kreditbee.in)" },
    });
    assert.equal(run.owner.outcome, "impersonation");
    assert.equal(run.result.verdict, "red");
    assert.equal(run.banner.short, "HIGH RISK");
    assert.equal(run.owner.brandChecks[0].result, "silent");
    assert.ok(run.owner.details.includes(`${KRAZYBEE.domain} was read and does not name or link to ${LOOKALIKE}.`));
  });

  it("the official domain names the site only beside a warning: HIGH RISK, saying the official site warns", async () => {
    const run = await check(LOOKALIKE, {
      pages: {
        ...brandSite(LOOKALIKE),
        [home(KRAZYBEE.domain)]: "Beware of fraud. These sites are fake and not affiliated with us: kreditbee-loans.in, kb-cash.in",
      },
    });
    assert.equal(run.owner.outcome, "impersonation");
    assert.equal(run.owner.brandChecks[0].result, "warns");
    assert.match(run.owner.statement, /warns about kreditbee-loans\.in\. Possible impersonation\.$/);
  });

  it("one clean mention vouches even if the official site also warns 'use only kreditbee.in'", async () => {
    const run = await check(BRAND, {
      pages: {
        ...brandSite(BRAND),
        [home(KRAZYBEE.domain)]:
          `Our app: [KreditBee](https://www.kreditbee.in).${" ".repeat(300)}Beware of fraud: use only kreditbee.in, never a fake look-alike.`,
      },
    });
    assert.equal(run.owner.outcome, "brand_site");
  });

  it("the official site cannot be read: NOT VERIFIED, not HIGH RISK", async () => {
    const run = await check(BRAND, { pages: brandSite(BRAND) });
    assert.equal(run.owner.outcome, "brand_unconfirmed");
    assert.equal(run.owner.status, "COMPLETED");
    assert.equal(run.result.verdict, "gray");
    assert.equal(run.banner.short, "NOT VERIFIED");
    assert.match(run.banner.line, /could not read krazybee\.com to check that it vouches for kreditbee\.in/);
  });

  it("AnySearch failing on the official domain is NOT VERIFIED, with its status", async () => {
    const run = await check(BRAND, {
      pages: brandSite(BRAND),
      searchFailure: { [`site:${KRAZYBEE.domain} ${BRAND}`]: "QUOTA_EXCEEDED" },
      pageFailure: "QUOTA_EXCEEDED",
    });
    assert.equal(run.owner.outcome, "brand_unconfirmed");
    assert.equal(run.owner.status, "QUOTA_EXCEEDED");
    assert.equal(run.banner.short, "NOT VERIFIED");
  });

  it("the official home page read but its search failed, and no vouching found: NOT VERIFIED", async () => {
    const run = await check(BRAND, {
      pages: { ...brandSite(BRAND), [home(KRAZYBEE.domain)]: "Welcome" },
      searchFailure: { [`site:${KRAZYBEE.domain} ${BRAND}`]: "TIMEOUT" },
    });
    assert.equal(run.owner.outcome, "brand_unconfirmed");
    assert.equal(run.owner.status, "TIMEOUT");
  });

  it("with the network switched off and no reader, nothing is read: NOT VERIFIED", async () => {
    const anySearch = fakeAnySearch({ pages: brandSite(BRAND) });
    const result = await verify(parseVerificationRequest({ website: BRAND }), { skipWebsiteCheck: true, readSite: anySearch.readSite, dlaDirectory: null });
    assert.equal(result.websiteOwner?.outcome, "brand_unconfirmed");
    assert.equal(result.verdict, "gray");
  });

  it("finds mentions as whole host names, with a warning only when one is near", () => {
    assert.deepEqual(
      mentionsIn("see https://www.kreditbee.in/ and notkreditbee.in", "kreditbee.in").map((m) => m.warns),
      [false],
    );
    assert.equal(mentionsIn("kreditbee.in is a scam", "kreditbee.in")[0].warns, true);
    assert.equal(mentionsIn(`scam${" ".repeat(200)}kreditbee.in`, "kreditbee.in")[0].warns, false);
  });
});

// ---------------------------------------------------------------------------
// 6. Banks: an owner only where the site is presented as the bank
// ---------------------------------------------------------------------------

const MONEYVIEW = "moneyview.in";
const WHIZDM = { name: "Whizdm Finance Private Limited", domain: "whizdmfinance.com" };
const upiTerms = {
  url: `https://${MONEYVIEW}/upi-terms-and-conditions`,
  title: "UPI Terms and Conditions | Moneyview",
  snippet: "UPI services are provided in partnership with HDFC Bank Limited, the payment service provider bank.",
};

describe("rule 6: a bank is an owner only where the site presents itself as that bank", { skip: !isEntityIndexBuilt() }, () => {
  it("a bank named only as a UPI / payments partner is ignored: no owner, NOT VERIFIED, never HIGH RISK", async () => {
    const run = await check(MONEYVIEW, { hits: [upiTerms] });
    assert.equal(run.owner.outcome, "no_owner");
    assert.deepEqual(run.owner.namesFound, []);
    assert.equal(run.result.verdict, "gray");
    assert.equal(run.banner.short, "NOT VERIFIED");
  });

  it("the bank partner is ignored and the non-bank company named elsewhere becomes the owner", async () => {
    const run = await check(MONEYVIEW, {
      hits: [
        upiTerms,
        { url: "https://www.ambitionbox.com/moneyview", title: "Moneyview", snippet: `${MONEYVIEW} — loans by Whizdm Finance Pvt Ltd` },
      ],
      pages: { [home(WHIZDM.domain)]: "Our digital lending app: [Moneyview](https://moneyview.in)" },
    });
    assert.equal(run.owner.owner?.name, WHIZDM.name);
    assert.equal(run.owner.outcome, "brand_site");
    assert.equal(run.banner.short, "LOW RISK");
  });

  it("the bank's name in the title of the site's own page makes it a candidate, unless the title is about payments", async () => {
    const titled = await check("hdfc-loans.in", {
      pages: { [home("hdfc-loans.in")]: { title: "HDFC Bank Limited — Personal Loans", content: "Apply now." }, [home("hdfc.bank.in")]: "HDFC Bank" },
    });
    assert.equal(titled.owner.owner?.name, "HDFC Bank Limited");
    assert.equal(titled.owner.outcome, "impersonation");

    const partner = await check("hdfc-loans.in", {
      pages: { [home("hdfc-loans.in")]: { title: "HDFC Bank Limited UPI payments", content: "Apply now." } },
    });
    assert.equal(partner.owner.outcome, "no_owner");
  });

  it('"operated by <bank>" makes it a candidate, even in a result elsewhere; a bank name in a third-party title does not', async () => {
    const operated = await check("hdfc-loans.in", {
      hits: [{ url: "https://directory.example/x", title: "x", snippet: "hdfc-loans.in is operated by HDFC Bank Limited" }],
      pages: { [home("hdfc.bank.in")]: "HDFC Bank" },
    });
    assert.equal(operated.owner.owner?.name, "HDFC Bank Limited");

    const titled = await check("hdfc-loans.in", {
      hits: [{ url: "https://news.example/x", title: "HDFC Bank Limited results", snippet: "hdfc-loans.in mentioned" }],
    });
    assert.equal(titled.owner.outcome, "no_owner");
  });
});

// ---------------------------------------------------------------------------
// 7. Time: one deadline for the request, 25 s for the official home page
// ---------------------------------------------------------------------------

describe("the time budget", () => {
  it("gives a call its own limit, never past the deadline, and none with under 2 s left", () => {
    const now = 1_000_000;
    assert.equal(callTimeout(now + 60_000, 25_000, now), 25_000);
    assert.equal(callTimeout(now + 12_000, 25_000, now), 12_000);
    assert.equal(callTimeout(now + 1_500, 25_000, now), null);
  });

  it("cuts the site's own calls short when the official read would otherwise not get its 25 s", () => {
    const now = 1_000_000;
    assert.equal(ownerCallTimeout(now + 55_000, now), 10_000, "on time: the full 10 s");
    assert.equal(ownerCallTimeout(now + 33_000, now), 6_000, "late: cut to leave 27 s");
    assert.equal(ownerCallTimeout(now + 20_000, now), 4_000, "very late: never below 4 s");
    assert.equal(ownerCallTimeout(now + 1_000, now), null, "out of time: no call");
  });

  it("reads the official home page with up to 25 s, and its searches with up to 10 s", async () => {
    const limits: string[] = [];
    await gatherOfficialEvidence("krazybee.com", "kreditbee.in", {
      deadline: Date.now() + 55_000,
      search: async (query, ms) => (limits.push(`search ${ms}`), { ok: true, query, hits: [] }),
      extract: async (url, ms) => (limits.push(`extract ${ms}`), { ok: false, url, failure: "EXTRACT_FAILED", httpStatus: 422, requestId: null }),
    });
    assert.deepEqual(limits, ["search 10000", "search 10000", `extract ${OFFICIAL_HOME_MS}`]);
  });

  it("makes no call once the deadline has passed: the official site is unreadable, so NOT VERIFIED", async () => {
    let calls = 0;
    const evidence = await gatherOfficialEvidence("krazybee.com", "kreditbee.in", {
      deadline: Date.now() - 1,
      search: async (query) => (calls++, { ok: true, query, hits: [] }),
      extract: async (url) => (calls++, { ok: true, url, title: null, content: "" }),
    });
    assert.equal(calls, 0);
    assert.ok(evidence.searches.every((search) => search.failure === "TIMEOUT"));
    assert.equal(evidence.pages[0].failure, "TIMEOUT");
  });
});

// ---------------------------------------------------------------------------
// 8. The official site cannot be read: its search results can still vouch
// ---------------------------------------------------------------------------

describe("rule 5, fallback: search results on the official domain", { skip: !isEntityIndexBuilt() }, () => {
  it("official home page times out, but a result on the official domain links the site: LOW RISK, brand site", async () => {
    const run = await check(BRAND, {
      pages: brandSite(BRAND),
      pageFailure: "TIMEOUT",
      hits: { [KRAZYBEE.domain]: [{ url: "https://www.krazybee.com/our-apps", title: "Our apps", snippet: "KreditBee — www.kreditbee.in" }] },
    });
    assert.equal(run.owner.outcome, "brand_site");
    assert.equal(run.owner.brandChecks[0].pages[0].ok, false);
    assert.equal(run.owner.brandChecks[0].vouchedBy[0].url, "https://www.krazybee.com/our-apps");
  });

  it("official home page unreadable and its results on the official domain do not name the site: NOT VERIFIED", async () => {
    const run = await check(BRAND, {
      pages: brandSite(BRAND),
      hits: { [KRAZYBEE.domain]: [{ url: "https://www.krazybee.com/careers", title: "Careers", snippet: "Join us" }] },
    });
    assert.equal(run.owner.outcome, "brand_unconfirmed");
    assert.equal(run.owner.brandChecks[0].searches[1].used, 1);
  });
});

// ---------------------------------------------------------------------------
// 9. The official lending-service-providers / digital-lending-apps page
// ---------------------------------------------------------------------------

/** moneyview.in, tied to Whizdm Finance by a result elsewhere; Whizdm's RBI domain is whizdmfinance.com. */
const tiedToWhizdm = [{ url: "https://www.ambitionbox.com/moneyview", title: "Moneyview", snippet: "moneyview.in — loans by Whizdm Finance Pvt Ltd" }];
const LSP_PAGE = "https://whizdmfinance.com/lending-service-providers";
const LSP_LIST = "Lending Service Provider: Moneyview. Digital Lending App: Moneyview. Website: https://moneyview.in";

describe("rule 5: the official site's lending-service-providers page", { skip: !isEntityIndexBuilt() }, () => {
  it("is read when the official home page links it, and its listing vouches for the brand site", async () => {
    const run = await check("moneyview.in", {
      hits: tiedToWhizdm,
      pages: {
        [home("whizdmfinance.com")]: "Whizdm Finance. [About us](/about-us) [Lending Service Providers](/lending-service-providers)",
        [LSP_PAGE]: LSP_LIST,
      },
    });
    assert.ok(run.calls.includes(`extract: ${LSP_PAGE}`));
    assert.ok(run.calls.includes("extract: https://whizdmfinance.com/about-us"));
    assert.equal(run.owner.outcome, "brand_site");
    assert.equal(run.banner.line, "Brand site of Whizdm Finance Private Limited, confirmed by whizdmfinance.com.");
    assert.equal(run.owner.brandChecks[0].vouchedBy[0].url, LSP_PAGE);
  });

  it("is found through a search result on the official domain when the home page cannot be read", async () => {
    const run = await check("moneyview.in", {
      hits: {
        "who owns moneyview.in": tiedToWhizdm,
        "whizdmfinance.com": [{ url: LSP_PAGE, title: "Lending Service Providers", snippet: "Moneyview is India's most trusted digital platform" }],
      },
      pages: { [LSP_PAGE]: LSP_LIST },
    });
    assert.ok(run.calls.includes(`extract: ${LSP_PAGE}`));
    assert.equal(run.owner.outcome, "brand_site");
  });

  it("names the page by its link: LSPs, digital lending apps, lending partners; never a file", () => {
    const pick = (url: string, label = "") => chooseLendingAppsPage([{ url, label }], "https://x.in/")?.url ?? null;
    assert.equal(pick("https://x.in/lending-service-providers"), "https://x.in/lending-service-providers");
    assert.equal(pick("https://x.in/list-of-lsp/"), "https://x.in/list-of-lsp/");
    assert.equal(pick("https://x.in/dla"), "https://x.in/dla");
    assert.equal(pick("https://x.in/p/1", "Our Digital Lending Apps"), "https://x.in/p/1");
    assert.equal(pick("https://x.in/our-lending-partners"), "https://x.in/our-lending-partners");
    assert.equal(pick("https://x.in/lsp-list.pdf"), null);
    assert.equal(pick("https://x.in/careers"), null);
  });
});

// ---------------------------------------------------------------------------
// 10. Each website's finding is kept for 24 hours
// ---------------------------------------------------------------------------

describe("the 24-hour owner cache", { skip: !isEntityIndexBuilt() }, () => {
  const cached = async (website: string, fake: FakeAnySearch) => {
    const anySearch = fakeAnySearch(fake);
    const result = await verify(parseVerificationRequest({ website }), {
      skipWebsiteCheck: true,
      readSite: anySearch.readSite,
      readOfficialSite: anySearch.readOfficialSite,
      cacheWebsiteOwner: true,
      dlaDirectory: null,
    });
    return { owner: result.websiteOwner!, calls: anySearch.calls, banner: resolveHeadline(result, null) };
  };

  it("gives the same site the same answer, with no AnySearch call the second time", async () => {
    forgetOwners(loadEntityIndex());
    const named = { hits: [{ url: `https://cache-one.in/`, title: "Home", snippet: TWENTIETH.name }] };
    const first = await cached("cache-one.in", named);
    assert.equal(first.owner.outcome, "owner_found");
    assert.equal(first.owner.fromCache, false);
    assert.ok(first.calls.length > 0);

    // The search results have changed, but the answer has not.
    const second = await cached("cache-one.in", {});
    assert.equal(second.owner.outcome, "owner_found");
    assert.equal(second.owner.fromCache, true);
    assert.equal(second.owner.checkedAt, first.owner.checkedAt);
    assert.deepEqual(second.calls, []);
    assert.equal(second.banner.line, first.banner.line);
  });

  it("does not keep a check that AnySearch could not finish", async () => {
    forgetOwners(loadEntityIndex());
    const failed = await cached("cache-two.in", { searchFailure: "QUOTA_EXCEEDED", pageFailure: "QUOTA_EXCEEDED" });
    assert.equal(failed.owner.outcome, "not_verified");
    const again = await cached("cache-two.in", { hits: [{ url: `https://cache-two.in/`, title: "Home", snippet: TWENTIETH.name }] });
    assert.equal(again.owner.fromCache, false);
    assert.equal(again.owner.outcome, "owner_found");
  });

  it("keeps a finding for 24 hours, then forgets it", () => {
    const index = loadEntityIndex();
    forgetOwners(index);
    const findings = { status: "COMPLETED", outcome: "no_owner" } as unknown as WebsiteOwnerFindings;
    const t0 = 1_000_000;
    rememberOwner(index, "cache-three.in", findings, t0);
    assert.equal(cachedOwner(index, "cache-three.in", t0 + VERDICT_TTL_MS - 1), findings);
    assert.equal(cachedOwner(index, "cache-three.in", t0 + VERDICT_TTL_MS), null);
    rememberOwner(index, "cache-four.in", { ...findings, status: "TIMEOUT" } as unknown as WebsiteOwnerFindings, t0);
    assert.equal(cachedOwner(index, "cache-four.in", t0), null);
  });

  it("is off when readers are injected, unless asked for", async () => {
    forgetOwners(loadEntityIndex());
    const named = { hits: [{ url: `https://cache-five.in/`, title: "Home", snippet: TWENTIETH.name }] };
    await check("cache-five.in", named);
    const second = await check("cache-five.in", {});
    assert.equal(second.owner.outcome, "no_owner");
  });
});

// ---------------------------------------------------------------------------
// AnySearch failed
// ---------------------------------------------------------------------------

describe("AnySearch failed: NOT VERIFIED, never HIGH RISK and never LOW RISK", { skip: !isEntityIndexBuilt() }, () => {
  for (const failure of ["TIMEOUT", "QUOTA_EXCEEDED", "RATE_LIMITED", "KEY_REJECTED", "NOT_CONFIGURED", "REQUEST_FAILED"] as const) {
    it(`${failure} -> NOT VERIFIED, saying the check could not run`, async () => {
      const run = await check("quick-loan-offers.in", { searchFailure: failure, pageFailure: failure });
      assert.equal(run.owner.status, failure);
      assert.equal(run.owner.outcome, "not_verified");
      assert.equal(run.result.verdict, "gray");
      assert.equal(run.banner.short, "NOT VERIFIED");
      assert.equal(run.banner.tone, "gray");
      assert.match(run.banner.line, /^LenderLens could not check who owns quick-loan-offers\.in: /);
    });
  }

  it("some searches failed and the rest found nothing: NOT VERIFIED, as a check that could not run", async () => {
    const run = await check("quick-loan-offers.in", { searchFailure: { "who owns quick-loan-offers.in": "TIMEOUT" } });
    assert.equal(run.owner.outcome, "not_verified");
    assert.equal(run.owner.status, "TIMEOUT");
    assert.match(run.owner.statement, /part of the check could not run/);
  });

  it("an owner found by the searches that ran still counts", async () => {
    const run = await check(SITE, {
      searchFailure: { [`who owns ${SITE}`]: "QUOTA_EXCEEDED" },
      hits: { [`${SITE} company`]: [{ url: `https://${SITE}/`, title: "Home", snippet: TWENTIETH.name }] },
    });
    assert.equal(run.owner.outcome, "owner_found");
    assert.equal(run.result.verdict, "green");
  });

  it("every search failed but the site's own page names the owner: decided from the page", async () => {
    const run = await check(SITE, { searchFailure: "QUOTA_EXCEEDED", pages: { [home(SITE)]: TWENTIETH.name } });
    assert.equal(run.owner.outcome, "owner_found");
  });

  it("a website check switched off for the request is NOT VERIFIED, not HIGH RISK", async () => {
    const result = await verify(parseVerificationRequest({ website: "quick-loan-offers.in" }), { skipWebsiteCheck: true });
    assert.equal(result.websiteOwner?.status, "SKIPPED");
    assert.equal(result.verdict, "gray");
    assert.equal(result.verdictShort, "NOT VERIFIED");
  });
});

// ---------------------------------------------------------------------------
// The AnySearch search client
// ---------------------------------------------------------------------------

describe("searchWeb: the AnySearch /v1/search contract", () => {
  const respond = (status: number, body: unknown) => {
    let cancelled = false;
    let read = false;
    const response = new Response(JSON.stringify(body), { status, headers: { "x-request-id": "req-1" } });
    const original = response.json.bind(response);
    Object.defineProperty(response, "json", { value: () => ((read = true), original()) });
    const cancel = response.body!.cancel.bind(response.body);
    Object.defineProperty(response.body, "cancel", { value: () => ((cancelled = true), cancel()) });
    return { response, wasRead: () => read, wasCancelled: () => cancelled };
  };

  it("posts the query and returns the hits", async () => {
    let sent: { url: string; init: RequestInit } | null = null;
    const answer = respond(200, {
      code: 0,
      message: "success",
      data: {
        results: [
          { title: "Faircent", url: "https://in.linkedin.com/company/faircent", snippet: "Faircent is owned by ...", content: "..." },
          { title: "", url: "https://www.faircent.com/" },
          { title: "bad", url: "javascript:alert(1)" },
        ],
        metadata: { total_results: 3 },
      },
    });
    const result = await searchWeb("who owns faircent.com", {
      apiKey: "k",
      fetchImpl: (async (url: string, init: RequestInit) => ((sent = { url, init }), answer.response)) as unknown as typeof fetch,
    });
    assert.equal(sent!.url, "https://api.anysearch.com/v1/search");
    assert.deepEqual(JSON.parse(String(sent!.init.body)), { query: "who owns faircent.com", max_results: 10, language: "en" });
    assert.equal((sent!.init.headers as Record<string, string>).Authorization, "Bearer k");
    assert.ok(result.ok);
    assert.deepEqual(result.hits, [
      { url: "https://in.linkedin.com/company/faircent", title: "Faircent", snippet: "Faircent is owned by ...", content: "..." },
      { url: "https://www.faircent.com/", title: null, snippet: "", content: "" },
    ]);
  });

  for (const [status, failure] of [
    [402, "QUOTA_EXCEEDED"],
    [401, "KEY_REJECTED"],
    [403, "KEY_REJECTED"],
    [429, "RATE_LIMITED"],
    [400, "REQUEST_FAILED"],
    [415, "REQUEST_FAILED"],
    [502, "REQUEST_FAILED"],
  ] as const) {
    it(`HTTP ${status} -> ${failure}, and the error body is never read`, async () => {
      const answer = respond(status, { code: -1, message: "username: x password: y api key: z" });
      const result = await searchWeb("q", { apiKey: "k", fetchImpl: (async () => answer.response) as unknown as typeof fetch });
      assert.deepEqual(result, { ok: false, query: "q", failure, httpStatus: status, requestId: "req-1" });
      assert.equal(answer.wasRead(), false);
      assert.equal(answer.wasCancelled(), true);
    });
  }

  it("a timeout is TIMEOUT, no key is NOT_CONFIGURED, an unexpected answer is REQUEST_FAILED", async () => {
    const timeout = await searchWeb("q", {
      apiKey: "k",
      fetchImpl: (async () => {
        throw Object.assign(new Error("t"), { name: "TimeoutError" });
      }) as unknown as typeof fetch,
    });
    assert.equal(timeout.ok ? null : timeout.failure, "TIMEOUT");
    const none = await searchWeb("q", { apiKey: null });
    assert.equal(none.ok ? null : none.failure, "NOT_CONFIGURED");
    const odd = await searchWeb("q", {
      apiKey: "k",
      fetchImpl: (async () => respond(200, { code: 0, data: {} }).response) as unknown as typeof fetch,
    });
    assert.equal(odd.ok ? null : odd.failure, "REQUEST_FAILED");
  });
});

// ---------------------------------------------------------------------------
// The other checks still count
// ---------------------------------------------------------------------------

describe("the other checks can only make it worse", { skip: !isEntityIndexBuilt() }, () => {
  it("a conclusive answer about what the lender asked for stays HIGH RISK, and nothing is searched", async () => {
    const run = await check("lendenclub.com", {}, { disclosures: { requestedOtpOrPin: true }, disclosuresAnswered: true });
    assert.equal(run.result.verdict, "red");
    assert.equal(run.result.websiteOwner, undefined);
    assert.deepEqual(run.calls, []);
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
    const owner = { outcome: "owner_found", verdict: "green", statement: "Owner of x.in: X.", details: [] } as unknown as WebsiteOwnerFindings;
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
