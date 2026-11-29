/**
 * Who owns this website, and what that means. Pure and deterministic.
 *
 * The rules, in order:
 *
 *   - DOMAIN: the site's registrable domain is the RBI-recorded e-mail domain
 *     of exactly one record -> LOW RISK, matched by domain. No page is read.
 *   - The site could not be read (AnySearch failed, timed out, out of quota,
 *     not configured) -> NOT VERIFIED. Never HIGH RISK, never LOW RISK.
 *   - OWNER: by CIN when the site prints one, otherwise by registered name.
 *       - a CIN that is in no RBI record -> HIGH RISK (owner not in RBI data);
 *       - no CIN and no registered name -> HIGH RISK (no owner found);
 *       - several possible owners that cannot be told apart -> HIGH RISK.
 *   - The owner's CIN and the registered names printed on the site point to
 *     different records -> HIGH RISK.
 *   - The owner's RBI record gives a domain of its own and it is not this
 *     site's -> HIGH RISK, possible impersonation.
 *   - Otherwise -> LOW RISK, "Owner named on this website: ...".
 *
 * Choosing among several candidates, always the same way:
 *   1. banks drop out when anything else is named: lending sites routinely
 *      name the bank that holds their escrow or collects payments;
 *   2. for CINs, a candidate whose registered name is also printed wins;
 *   3. then, a candidate whose RBI record gives this very domain wins;
 *   4. anything still tied is ambiguous.
 */

import type { ReadPage } from "../site-identity/evaluate";
import { findCins } from "../site-identity/evaluate";
import type { SitePageRead } from "../site-identity/types";
import type { OwnerLookups } from "./lookups";
import type {
  WebsiteOwnerFindings,
  WebsiteOwnerOutcome,
  WebsiteOwnerRecord,
  WebsiteOwnerStatus,
} from "./types";

const VERDICT_FOR: Record<WebsiteOwnerOutcome, WebsiteOwnerFindings["verdict"]> = {
  domain_match: "green",
  owner_found: "green",
  impersonation: "red",
  conflict: "red",
  ambiguous: "red",
  no_owner: "red",
  owner_not_in_rbi: "red",
  not_verified: "gray",
};

function ownerLine(owner: WebsiteOwnerRecord): string {
  return owner.cin ? `${owner.name}, ${owner.cin}` : owner.name;
}

/** Rule 1. Null when the domain identifies no single record. */
export function ownerByDomain(hostname: string, domain: string, lookups: OwnerLookups): WebsiteOwnerFindings | null {
  const owner = lookups.recordForDomain(domain);
  if (!owner) return null;
  return {
    hostname,
    domain,
    status: "COMPLETED",
    outcome: "domain_match",
    verdict: "green",
    owner,
    foundBy: "domain",
    cins: [],
    namesFound: [],
    pages: [],
    statement: `Owner of this website: ${ownerLine(owner)} — matched by domain in RBI records.`,
    details: [
      `The RBI records ${domain} as the contact e-mail domain of ${owner.name}, and of no other company.`,
    ],
  };
}

/** The website was not read, so nothing about its owner is known. */
export function ownerNotVerified(
  hostname: string,
  domain: string,
  status: Exclude<WebsiteOwnerStatus, "COMPLETED">,
  reason: string,
  pages: readonly SitePageRead[] = [],
): WebsiteOwnerFindings {
  return {
    hostname,
    domain,
    status,
    outcome: "not_verified",
    verdict: "gray",
    owner: null,
    foundBy: null,
    cins: [],
    namesFound: [],
    pages,
    statement: `LenderLens could not read ${hostname}, so its owner could not be checked: ${reason}.`,
    details: ["This says nothing about the lender either way. Try again later."],
  };
}

function pick(
  candidates: readonly WebsiteOwnerRecord[],
  domain: string,
  preferNamed: readonly WebsiteOwnerRecord[] = [],
): WebsiteOwnerRecord | null {
  let pool = [...candidates];
  if (pool.length > 1 && pool.some((record) => record.standing !== "bank")) {
    pool = pool.filter((record) => record.standing !== "bank");
  }
  if (pool.length > 1 && preferNamed.length > 0) {
    const named = pool.filter((record) => preferNamed.some((other) => other.id === record.id));
    if (named.length > 0) pool = named;
  }
  if (pool.length > 1) {
    const here = pool.filter((record) => record.domains.includes(domain));
    if (here.length > 0) pool = here;
  }
  return pool.length === 1 ? pool[0] : null;
}

export interface DecideOwnerInput {
  readonly hostname: string;
  readonly domain: string;
  /** The home page first. */
  readonly pages: readonly ReadPage[];
  readonly lookups: OwnerLookups;
}

export function decideOwner(input: DecideOwnerInput): WebsiteOwnerFindings {
  const { hostname, domain, lookups } = input;
  const pages: SitePageRead[] = input.pages.map(({ url, ok, title, failure }) => ({ url, ok, title, failure }));

  const home = input.pages[0];
  if (!home || !home.ok) {
    const failure = home?.failure ?? "REQUEST_FAILED";
    return ownerNotVerified(hostname, domain, failure, readFailureWords(failure), pages);
  }

  const readable = input.pages.filter((page) => page.ok);

  // Everything printed on the pages read.
  const cinList: string[] = [];
  const named: WebsiteOwnerRecord[] = [];
  for (const page of readable) {
    for (const cin of findCins(page.text)) if (!cinList.includes(cin)) cinList.push(cin);
    for (const record of lookups.recordsNamedIn(page.text)) {
      if (!named.some((other) => other.id === record.id)) named.push(record);
    }
  }
  const cins = cinList.map((cin) => ({ cin, record: lookups.recordForCin(cin) }));

  const result = (
    outcome: WebsiteOwnerOutcome,
    owner: WebsiteOwnerRecord | null,
    foundBy: WebsiteOwnerFindings["foundBy"],
    statement: string,
    details: string[] = [],
  ): WebsiteOwnerFindings => ({
    hostname,
    domain,
    status: "COMPLETED",
    outcome,
    verdict: VERDICT_FOR[outcome],
    owner,
    foundBy,
    cins: cins.map(({ cin, record }) => ({ cin, recordName: record?.name ?? null })),
    namesFound: named.map((record) => record.name),
    pages,
    statement,
    details,
  });

  const pagesRead = readable.length === 1 ? "the home page" : `the ${readable.length} pages read`;

  // -- who is the owner? -----------------------------------------------------
  let owner: WebsiteOwnerRecord | null;
  let foundBy: "cin" | "name";

  if (cins.length > 0) {
    const resolved = cins
      .map(({ record }) => record)
      .filter((record): record is WebsiteOwnerRecord => record !== null)
      .filter((record, i, all) => all.findIndex((other) => other.id === record.id) === i);

    if (resolved.length === 0) {
      return result(
        "owner_not_in_rbi",
        null,
        "cin",
        `This site shows CIN ${cinList.join(", ")}, which is in no RBI record. Its owner is not an RBI-registered lender.`,
        ["A company does not need an RBI registration to have a CIN; lending to the public needs one."],
      );
    }

    owner = pick(resolved, domain, named);
    foundBy = "cin";
    if (!owner) {
      return result(
        "ambiguous",
        null,
        "cin",
        `This site shows the CINs of several RBI-registered companies (${resolved.map((record) => record.name).join(", ")}), ` +
          "and nothing on it says which one operates the site.",
      );
    }

    // The CIN says one company; do the names printed beside it say another?
    // Banks are left out, as above: naming one's bank is not naming oneself.
    const namedCompanies = named.filter((record) => record.standing !== "bank" || owner!.standing === "bank");
    if (namedCompanies.length > 0 && !namedCompanies.some((record) => record.id === owner!.id)) {
      return result(
        "conflict",
        owner,
        "cin",
        `This site's CIN ${owner.cin} belongs to ${owner.name}, but the company it names is ` +
          `${namedCompanies.map((record) => record.name).join(", ")}. They are different RBI records.`,
      );
    }
  } else {
    if (named.length === 0) {
      return result(
        "no_owner",
        null,
        null,
        `This site names no RBI-registered lender and shows no CIN on ${pagesRead}, so its owner could not be identified.`,
        ["A lender regulated by the RBI can be expected to name itself on its own website."],
      );
    }
    owner = pick(named, domain);
    foundBy = "name";
    if (!owner) {
      return result(
        "ambiguous",
        null,
        "name",
        `This site names several RBI-registered companies (${named.map((record) => record.name).join(", ")}), ` +
          "and shows no CIN that says which one operates it.",
      );
    }
  }

  // -- is the owner tied to some other website? ------------------------------
  if (owner.domains.length > 0 && !owner.domains.includes(domain)) {
    return result(
      "impersonation",
      owner,
      foundBy,
      `This site names ${owner.name}, but RBI records ${owner.name}'s domain as ${owner.domains.join(", ")}. ` +
        "Possible impersonation.",
      [`Reach ${owner.name} only through ${owner.domains.join(" or ")}.`],
    );
  }

  const details = [
    foundBy === "cin"
      ? `The site prints CIN ${owner.cin}, which the RBI's records hold for ${owner.name}.`
      : `The site names ${owner.name}, a company in the RBI's records${owner.cin ? ` (CIN ${owner.cin})` : ""}.`,
  ];
  if (owner.domains.includes(domain)) {
    details.push(`The RBI records ${domain} for ${owner.name} as well.`);
  } else {
    details.push(
      `The RBI records no website or company e-mail domain for ${owner.name}, so it cannot confirm that this ` +
        "site is theirs; it shows only that the company named on it is registered.",
    );
  }

  return result(
    "owner_found",
    owner,
    foundBy,
    `Owner named on this website: ${ownerLine(owner)} — found in RBI records.`,
    details,
  );
}

function readFailureWords(failure: Exclude<WebsiteOwnerStatus, "COMPLETED">): string {
  switch (failure) {
    case "TIMEOUT":
      return "the website did not load in time";
    case "QUOTA_EXCEEDED":
      return "the page-reading service has used up its quota for now";
    case "RATE_LIMITED":
      return "too many website checks were made in the last minute";
    case "KEY_REJECTED":
      return "the page-reading service refused this deployment's credentials";
    case "NOT_CONFIGURED":
      return "the website check is not set up on this deployment";
    case "SKIPPED":
      return "the website check was turned off for this request";
    case "EXTRACT_FAILED":
      return "the page could not be read";
    case "REQUEST_FAILED":
      return "the page-reading service could not be reached";
  }
}
