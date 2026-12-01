/**
 * RBI's directory of digital lending apps: how a website or app is matched to
 * it, and what LenderLens says when it is.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildDirectoryLookups,
  DLA_FILE_PATH,
  lenderDisplayName,
  lenderNameKey,
  loadDlaDirectory,
  type DirectoryLookups,
} from "../src/lib/dla/directory.ts";
import { appKey, isNeverMatchHost, siteKey } from "../src/lib/dla/links.ts";
import { DLA_FORMAT_VERSION, type DlaDirectoryFile, type DlaListing } from "../src/lib/dla/types.ts";
import { isEntityIndexBuilt } from "../src/lib/index/store.ts";
import type { IndexedEntity } from "../src/lib/index/types.ts";
import { applyWebsiteOwner } from "../src/lib/website-owner/apply.ts";
import { ownerByDirectory } from "../src/lib/website-owner/directory.ts";
import { resolveWebsiteOwner } from "../src/lib/website-owner/resolve.ts";
import { loadEntityIndex } from "../src/lib/index/store.ts";
import { verify } from "../src/lib/verify/engine.ts";
import { parseVerificationRequest } from "../src/lib/verify/input.ts";
import { existsSync } from "node:fs";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let row = 4;
function listing(lender: string, link: string, extra: Partial<DlaListing> = {}): DlaListing {
  row += 1;
  return {
    row,
    lender,
    lenderType: "NBFC",
    lenderWebsite: null,
    app: "Some Loan App",
    appOwner: "Self Owned",
    availableOn: "Website",
    link,
    grievanceEmails: [`grievance@${lender.split(" ")[0].toLowerCase()}.example`],
    ...extra,
  };
}

function directoryOf(listings: DlaListing[]): DlaDirectoryFile {
  return {
    formatVersion: DLA_FORMAT_VERSION,
    builtAt: "2026-12-01T12:00:00.000Z",
    source: {
      label: "RBI directory of digital lending apps (DLAs deployed by regulated entities)",
      sourceFile: "Digital Lending App.xlsx",
      sourceSheet: "Digital Lending App",
      asOf: "2026-12-01",
      asOfIsFetchDate: true,
      rowsRead: listings.length,
      rowsSkipped: 0,
      notes: [],
    },
    listings,
  };
}

function entity(id: string, name: string, standing: IndexedEntity["standing"], cin: string | null = null): IndexedEntity {
  return { id, name, standing, cin } as unknown as IndexedEntity;
}

const ENTITIES = [
  entity("registered_nbfc:1", "ALPHA FINANCE PRIVATE LIMITED", "registered", "U65100MH2010PTC000001"),
  entity("registered_nbfc:2", "BETA CAPITAL LIMITED", "registered"),
  entity("cancelled_company:3", "GAMMA LEASING PRIVATE LIMITED", "cancelled"),
  entity("bank:4", "THE DELTA BANK LTD", "bank"),
];

const PLAY = (pkg: string) => `https://play.google.com/store/apps/details?id=${pkg}&hl=en_IN`;

function lookups(listings: DlaListing[]): DirectoryLookups {
  return buildDirectoryLookups(directoryOf(listings), ENTITIES);
}

function find(hostname: string, dir: DirectoryLookups, link: string | null = null) {
  const app = dir.isStoreHost(hostname) && link ? appKey(new URL(link)) : null;
  return ownerByDirectory(hostname, hostname, app, dir);
}

// ---------------------------------------------------------------------------
// Main domain by the Public Suffix List, private section included
// ---------------------------------------------------------------------------

describe("DLA directory: main domain by the Public Suffix List", () => {
  it("reduces an ordinary site to its main domain, also under multi-part suffixes", () => {
    assert.equal(siteKey("www.kreditbee.in"), "kreditbee.in");
    assert.equal(siteKey("loans.example.co.in"), "example.co.in");
    assert.equal(siteKey("sbi.bank.in"), "sbi.bank.in");
    assert.equal(siteKey("apply.lender.com"), "lender.com");
  });

  it("keeps the full hostname on shared hosts from the PSL's private section", () => {
    for (const host of [
      "lender.vercel.app",
      "lender.web.app",
      "lender.github.io",
      "lender.netlify.app",
      "lender.wixsite.com",
      "lender.blogspot.com",
      "lender.pages.dev",
      "lender.herokuapp.com",
    ]) {
      assert.equal(siteKey(host), host, host);
      assert.equal(siteKey(`www.${host}`), host, `www.${host}`);
    }
  });

  it("a site on a shared host matches only that exact hostname", () => {
    const dir = lookups([
      listing("ALPHA FINANCE PRIVATE LIMITED", "https://alpha-loans.vercel.app/apply"),
      listing("ALPHA FINANCE PRIVATE LIMITED", "https://alphaloans.blogspot.com"),
      listing("ALPHA FINANCE PRIVATE LIMITED", "https://alpha.wixsite.com/loans"),
      listing("ALPHA FINANCE PRIVATE LIMITED", "https://alphaloans.github.io"),
      listing("ALPHA FINANCE PRIVATE LIMITED", "https://alphaloans.netlify.app"),
      listing("ALPHA FINANCE PRIVATE LIMITED", "https://alphaloans.web.app"),
    ]);
    for (const host of [
      "alpha-loans.vercel.app",
      "alphaloans.blogspot.com",
      "alpha.wixsite.com",
      "alphaloans.github.io",
      "alphaloans.netlify.app",
      "alphaloans.web.app",
    ]) {
      assert.equal(find(host, dir)?.outcome, "dla_listed", host);
    }
    for (const host of [
      "alpha-loans-kyc.vercel.app",
      "vercel.app",
      "fake.alpha-loans.vercel.app",
      "scam.blogspot.com",
      "blogspot.com",
      "other.wixsite.com",
      "wixsite.com",
      "someone.github.io",
      "github.io",
      "x.netlify.app",
      "x.web.app",
    ]) {
      assert.equal(find(host, dir), null, host);
    }
  });

  it("on an ordinary domain, any sub-domain matches the listed site", () => {
    const dir = lookups([listing("BETA CAPITAL LIMITED", "https://www.betaloans.in/personal-loan")]);
    assert.equal(find("betaloans.in", dir)?.outcome, "dla_listed");
    assert.equal(find("apply.betaloans.in", dir)?.outcome, "dla_listed");
    assert.equal(find("betaloans.co.in", dir), null);
    assert.equal(find("betaloans-kyc.in", dir), null);
  });
});

// ---------------------------------------------------------------------------
// Link shorteners and page builders are never matched
// ---------------------------------------------------------------------------

describe("DLA directory: link shorteners and page builders are never matched", () => {
  const listed = [
    "https://bit.ly/alpha-loan",
    "https://linktr.ee/alphaloans",
    "https://sites.google.com/view/alphaloans",
    "https://forms.gle/AbCdEf123",
    "https://alphaloans.onelink.me/x1y2",
    "https://tinyurl.com/alphaloan",
    "https://alpha.app.link/abc",
  ];
  const dir = lookups(listed.map((link) => listing("ALPHA FINANCE PRIVATE LIMITED", link)));

  it("recognises them, including their sub-domains", () => {
    for (const host of ["bit.ly", "linktr.ee", "sites.google.com", "forms.gle", "www.bit.ly", "x.onelink.me", "x.app.link"]) {
      assert.equal(isNeverMatchHost(host), true, host);
      assert.equal(siteKey(host), null, host);
    }
    assert.equal(isNeverMatchHost("kreditbee.in"), false);
  });

  it("a site entered on one of them matches nothing, even when the directory lists a link there", () => {
    for (const host of ["bit.ly", "linktr.ee", "sites.google.com", "forms.gle", "alphaloans.onelink.me", "tinyurl.com", "alpha.app.link"]) {
      assert.equal(find(host, dir), null, host);
    }
  });

  it("a link on sites.google.com never makes google.com (or any other Google site) a match", () => {
    assert.equal(find("google.com", dir), null);
    assert.equal(find("docs.google.com", dir), null);
  });
});

// ---------------------------------------------------------------------------
// App stores
// ---------------------------------------------------------------------------

describe("DLA directory: app stores", () => {
  const dir = lookups([
    listing("ALPHA FINANCE PRIVATE LIMITED", PLAY("com.alpha.loans"), { availableOn: "Google Play Store", app: "Alpha Loans" }),
    listing("BETA CAPITAL LIMITED", "https://apps.apple.com/in/app/beta-loans/id1234567890", { availableOn: "App Store", app: "Beta Loans" }),
    listing("BETA CAPITAL LIMITED", "https://pay.google.com/about/loans", { availableOn: "Website", app: "Beta Pay" }),
    // A store recognised only from "Available on": short links, two different apps.
    listing("ALPHA FINANCE PRIVATE LIMITED", "https://somestore.example/x9", { availableOn: "Some App Store", app: "Alpha Loans" }),
    listing("BETA CAPITAL LIMITED", "https://somestore.example/y7", { availableOn: "Some App Store", app: "Beta Loans" }),
  ]);

  it("an app is matched on its package or App Store id, never on the store's domain", () => {
    const play = PLAY("com.alpha.loans");
    const found = find("play.google.com", dir, play);
    assert.equal(found?.outcome, "dla_listed");
    assert.equal(found?.directory?.matchedBy, "app");
    assert.equal(found?.directory?.key, "android:com.alpha.loans");
    assert.equal(find("apps.apple.com", dir, "https://apps.apple.com/in/app/whatever/id1234567890")?.outcome, "dla_listed");
    assert.equal(find("play.google.com", dir, PLAY("com.fake.alpha.loans")), null);
    assert.equal(find("play.google.com", dir), null);
    assert.equal(find("google.com", dir), null);
    assert.equal(find("apple.com", dir), null);
  });

  it("a site on a store's main domain matches only on its full hostname", () => {
    assert.equal(find("pay.google.com", dir)?.outcome, "dla_listed");
    assert.equal(find("mail.google.com", dir), null);
  });

  it("a host every row calls an app store, for several apps, is a store, not a website", () => {
    assert.equal(dir.isStoreHost("somestore.example"), true);
    assert.equal(find("somestore.example", dir), null);
  });

  it("a lender's own site mislabelled 'Play Store' on one row is still its website", () => {
    const own = lookups([
      listing("BETA CAPITAL LIMITED", "https://www.betaloans.in/app", { availableOn: "Google Play Store", app: "Beta Loans" }),
    ]);
    assert.equal(own.isStoreHost("betaloans.in"), false);
    assert.equal(find("betaloans.in", own)?.outcome, "dla_listed");
  });

  it("reads Android packages from other stores and market links", () => {
    assert.equal(appKey(new URL("https://global.app.mi.com/details?id=com.alpha.loans")), "android:com.alpha.loans");
    assert.equal(appKey(new URL("oaps://mk/dt?pkg=com.alpha.loans&style=1")), "android:com.alpha.loans");
    assert.equal(appKey(new URL("https://apps.apple.com/in/app/x/id987654321")), "ios:987654321");
    assert.equal(appKey(new URL("https://www.alphaloans.in/personal-loan.html")), null);
  });
});

// ---------------------------------------------------------------------------
// Lenders, wording, cancelled registrations
// ---------------------------------------------------------------------------

describe("DLA directory: lenders and wording", () => {
  it("matches lender names to RBI records: notes dropped, (P) = Private, The dropped", () => {
    assert.equal(lenderNameKey("ALPHA FINANCE (P) LTD"), "ALPHA FINANCE PRIVATE LIMITED");
    assert.equal(lenderNameKey("ALPHA FINANCE PVT. LTD. (OLD NAME OMEGA INVESTMENTS PVT LTD)"), "ALPHA FINANCE PRIVATE LIMITED");
    assert.equal(lenderNameKey("DELTA BANK LTD"), lenderNameKey("THE DELTA BANK LTD"));
    assert.equal(lenderDisplayName("KISETSU SAISON FINANCE (INDIA) PRIVATE LIMITED"), "KISETSU SAISON FINANCE (INDIA) PRIVATE LIMITED");
    assert.equal(lenderDisplayName("RAJATH FINANCE LTD ( TO CAT B IN JUNE 2023)"), "RAJATH FINANCE LTD");
  });

  it("matches a lender listed under its former name to its RBI record, after current names", () => {
    const renamed = { id: "registered_nbfc:9", name: "ZETA SERVICES LIMITED", standing: "registered", cin: null, alternateNames: ["ZETA SERVICES PRIVATE LIMITED"] } as unknown as IndexedEntity;
    const dir = buildDirectoryLookups(directoryOf([]), [...ENTITIES, renamed]);
    assert.equal(dir.lenderRecord("ZETA SERVICES PVT LTD")?.id, "registered_nbfc:9");
    assert.equal(dir.lenderRecord("ZETA SERVICES LIMITED (EARLIER KNOWN AS ZETA SERVICES PRIVATE LIMITED)")?.id, "registered_nbfc:9");
  });

  const dir = lookups([
    listing("ALPHA FINANCE (P) LTD", "https://www.sharedloans.in"),
    listing("ALPHA FINANCE PRIVATE LIMITED (OLD NAME OMEGA)", "https://sharedloans.in/apply"),
    listing("BETA CAPITAL LIMITED", "https://www.sharedloans.in", { grievanceEmails: ["gro@beta.example", "nodal@beta.example"] }),
    listing("DELTA BANK LTD", "https://www.sharedloans.in", { lenderType: "BANK", appOwner: "Shared Loans Tech Pvt Ltd" }),
    listing("EPSILON FINVEST LIMITED", "https://www.sharedloans.in"),
    listing("GAMMA LEASING PRIVATE LIMITED", "https://www.sharedloans.in"),
  ]);

  it("names the lenders in the agreed wording, and keeps each lender's complaint e-mail", () => {
    const found = find("sharedloans.in", dir)!;
    assert.equal(found.verdict, "green");
    assert.equal(found.foundBy, "directory");
    assert.match(found.statement, /^sharedloans\.in: listed in RBI's directory of digital lending apps as an app of /);
    assert.match(found.statement, /and 1 other lender\.$/);
    const lenders = found.directory!.lenders;
    // Two spellings of Alpha are one lender, by its RBI record.
    assert.equal(lenders.filter((lender) => lender.record?.id === "registered_nbfc:1").length, 1);
    assert.deepEqual(lenders.find((lender) => lender.record?.id === "registered_nbfc:2")?.complaintEmails, ["gro@beta.example", "nodal@beta.example"]);
    assert.equal(lenders.find((lender) => lender.name === "EPSILON FINVEST LIMITED")?.record, null);
    assert.equal(lenders.find((lender) => lender.record?.id === "bank:4")?.record?.standing, "bank");
    // The cancelled lender is reported last and is not named in the headline.
    assert.equal(lenders.at(-1)?.record?.standing, "cancelled");
    assert.doesNotMatch(found.statement, /GAMMA/);
    assert.ok(found.details.some((detail) => /cancelled list/.test(detail)));
  });

  it("never says the RBI approved, verified or endorsed it", () => {
    const found = find("sharedloans.in", dir)!;
    const applied = applyWebsiteOwner(baseResult(), found);
    const words = [
      found.statement,
      ...found.details,
      applied.summary,
      applied.headline,
      ...applied.reasons,
      ...applied.recommendedActions,
      ...applied.matrix.map((matrixRow) => `${matrixRow.status} ${matrixRow.evidence}`),
    ].join(" \n ");
    assert.doesNotMatch(words, /approv|verif|endors|certif|authori[sz]ed by/i);
    assert.equal(applied.verdict, "green");
  });

  it("a site listed only by lenders whose registration is cancelled is not LOW RISK from the directory", () => {
    const cancelledOnly = lookups([listing("GAMMA LEASING PRIVATE LIMITED", "https://gammaloans.in")]);
    assert.equal(find("gammaloans.in", cancelledOnly), null);
  });

  it("an imported row carries no grievance officer name, telephone or mobile number", () => {
    if (!existsSync(DLA_FILE_PATH)) return;
    const file = loadDlaDirectory()!;
    const keys = new Set(file.listings.flatMap((entry) => Object.keys(entry)));
    assert.deepEqual(
      [...keys].sort(),
      ["app", "appOwner", "availableOn", "grievanceEmails", "lender", "lenderType", "lenderWebsite", "link", "row"],
    );
    assert.equal(file.source.asOf, "2026-12-01");
    assert.equal(file.source.asOfIsFetchDate, true);
  });
});

// ---------------------------------------------------------------------------
// Checked before any AnySearch call
// ---------------------------------------------------------------------------

describe("DLA directory: checked before any AnySearch call", { skip: !isEntityIndexBuilt() }, () => {
  const never = async () => {
    throw new Error("AnySearch must not be called");
  };

  it("a listed site is LOW RISK with no search and no page read", async () => {
    const index = loadEntityIndex();
    const dir = buildDirectoryLookups(directoryOf([listing("ALPHA FINANCE PRIVATE LIMITED", "https://alpha-only-in-test.in")]), index.entities);
    const owner = await resolveWebsiteOwner("alpha-only-in-test.in", index, { readSite: never, readOfficialSite: never, directory: dir });
    assert.equal(owner.outcome, "dla_listed");
    assert.equal(owner.searches.length, 0);
  });

  it("an app-store link is looked up as its app through the whole verification", async () => {
    const index = loadEntityIndex();
    const dir = buildDirectoryLookups(directoryOf([listing("ALPHA FINANCE PRIVATE LIMITED", PLAY("com.alpha.onlyintest"))]), index.entities);
    const result = await verify(parseVerificationRequest({ website: PLAY("com.alpha.onlyintest") }), {
      skipWebsiteCheck: true,
      readSite: never,
      readOfficialSite: never,
      dlaDirectory: dir,
    });
    assert.equal(result.websiteOwner?.outcome, "dla_listed");
    assert.equal(result.websiteOwner?.directory?.matchedBy, "app");
    assert.equal(result.verdict, "green");
  });

  for (const site of ["kreditbee.in", "fibe.in", "moneyview.in"]) {
    it(`${site} is listed in the real directory: LOW RISK, no AnySearch call`, { skip: !existsSync(DLA_FILE_PATH) }, async () => {
      const result = await verify(parseVerificationRequest({ website: site }), {
        skipWebsiteCheck: true,
        readSite: never,
        readOfficialSite: never,
      });
      assert.equal(result.websiteOwner?.outcome, "dla_listed");
      assert.equal(result.verdict, "green");
      assert.match(result.headline, new RegExp(`^${site.replace(".", "\\.")}: listed in RBI's directory of digital lending apps as an app of `));
    });
  }
});

function baseResult() {
  // The smallest VerificationResult applyWebsiteOwner reads.
  return {
    verdict: "gray",
    signals: [],
    matrix: [{ key: "regulatory", label: "RBI records", status: "", tone: "neutral", evidence: "" }],
  } as unknown as Parameters<typeof applyWebsiteOwner>[0];
}
