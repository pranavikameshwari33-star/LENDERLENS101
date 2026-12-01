/**
 * Who owns this website, and what that means. Pure and deterministic: no model.
 *
 * The rules, in order:
 *
 *   - DOMAIN: the site's registrable domain is the RBI-recorded e-mail domain
 *     of exactly one record -> LOW RISK, matched by domain. Nothing is searched.
 *   - AnySearch could not be used at all (every search and the home page
 *     failed, timed out, ran out of quota...) -> NOT VERIFIED, saying the check
 *     could not run. Never HIGH RISK, never LOW RISK.
 *   - OWNER CANDIDATES: every CIN and every exact RBI-registered name (NBFC,
 *     ARC, bank) in the evidence about this domain: the site's own pages, and
 *     the search results that are about the domain and do not warn about it
 *     (see evidence.ts). Evidence from the site itself (its pages, and results
 *     whose URL is on the domain) is used first; results elsewhere that
 *     mention the domain are used only when the site itself names nobody.
 *   - The owner is chosen from the candidates by CIN when there is one,
 *     otherwise by name (see `pick`):
 *       - found in RBI records -> LOW RISK, "Owner of <domain>: ...", with the
 *         sources that said so;
 *       - EXCEPT when that company's RBI record gives a different non-free
 *         domain -> HIGH RISK, possible impersonation;
 *       - a CIN in no RBI record, no candidate at all, or candidates that
 *         cannot be told apart -> NOT VERIFIED (not HIGH RISK).
 *
 * Choosing among several candidates, always the same way:
 *   0. a bank is a candidate at all only where the site is presented as that
 *      bank (`presentsAsBank`): a bank named as a payments, escrow, UPI or
 *      NACH partner is not;
 *   1. banks drop out when anything else is named;
 *   2. for CINs, a candidate whose registered name is also given wins;
 *   3. then, a candidate whose RBI record gives this very domain wins;
 *   4. anything still tied is ambiguous.
 */

import type { ReadPage } from "../site-identity/evaluate";
import { findCins } from "../site-identity/evaluate";
import type { SitePageRead } from "../site-identity/types";
import { classifyHit, hitText, type OwnerEvidence } from "./evidence";
import { canonicalName, type OwnerLookups } from "./lookups";
import type {
  OwnerSearchSummary,
  OwnerSource,
  OwnerWarningResult,
  WebsiteOwnerFindings,
  WebsiteOwnerOutcome,
  WebsiteOwnerRecord,
  WebsiteOwnerStatus,
} from "./types";

const VERDICT_FOR: Record<WebsiteOwnerOutcome, WebsiteOwnerFindings["verdict"]> = {
  domain_match: "green",
  dla_listed: "green",
  owner_found: "green",
  brand_site: "green",
  impersonation: "red",
  brand_unconfirmed: "gray",
  ambiguous: "gray",
  no_owner: "gray",
  owner_not_in_rbi: "gray",
  not_verified: "gray",
};

/** At most this many sources are written into the reasons; all of them are in `sources`. */
const SOURCES_IN_DETAILS = 3;

export function ownerLine(owner: WebsiteOwnerRecord): string {
  return owner.cin ? `${owner.name}, ${owner.cin}` : owner.name;
}

const EMPTY = { sources: [], cins: [], namesFound: [], searches: [], warnings: [], brandChecks: [], pages: [] } as const;

/** Rule 1. Null when the domain identifies no single record. */
export function ownerByDomain(hostname: string, domain: string, lookups: OwnerLookups): WebsiteOwnerFindings | null {
  const owner = lookups.recordForDomain(domain);
  if (!owner) return null;
  return {
    ...EMPTY,
    hostname,
    domain,
    status: "COMPLETED",
    outcome: "domain_match",
    verdict: "green",
    owner,
    foundBy: "domain",
    statement: `Owner of ${domain}: ${ownerLine(owner)} — matched by domain in RBI records.`,
    details: [`The RBI records ${domain} as the contact e-mail domain of ${owner.name}, and of no other company.`],
  };
}

/** The check could not run, so nothing about the owner is known. */
export function ownerNotVerified(
  hostname: string,
  domain: string,
  status: Exclude<WebsiteOwnerStatus, "COMPLETED">,
  reason: string,
  partial: Pick<WebsiteOwnerFindings, "pages" | "searches" | "warnings"> = EMPTY,
): WebsiteOwnerFindings {
  return {
    ...EMPTY,
    ...partial,
    hostname,
    domain,
    status,
    outcome: "not_verified",
    verdict: "gray",
    owner: null,
    foundBy: null,
    statement: `LenderLens could not check who owns ${domain}: ${reason}.`,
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

// ---------------------------------------------------------------------------
// Banks
// ---------------------------------------------------------------------------

/** Words that make a bank a partner of the site rather than the site itself. */
const PARTNER_WORDS = /\b(payments?|escrow|upi|e-?nach|nach|partner\w*)\b/i;

/**
 * A bank is an owner candidate only where the source presents the site as that
 * bank: the bank's name in the title of the site's own page (and the title is
 * not about payments, escrow, UPI or NACH), or "operated by" / "owned by" the
 * bank. Lending sites name banks all the time as partners (payments, escrow,
 * UPI, NACH mandates); that is not who owns them.
 */
export function presentsAsBank(bankName: string, title: string | null, text: string, onSite: boolean): boolean {
  const name = canonicalName(bankName);
  if (name.length === 0) return false;
  if (onSite && title && ` ${canonicalName(title)} `.includes(` ${name} `) && !PARTNER_WORDS.test(title)) return true;
  const body = ` ${canonicalName(text)} `;
  return body.includes(` OPERATED BY ${name} `) || body.includes(` OWNED BY ${name} `);
}

// ---------------------------------------------------------------------------
// Evidence -> sources
// ---------------------------------------------------------------------------

interface Source extends OwnerSource {
  readonly cins: readonly string[];
  readonly named: readonly WebsiteOwnerRecord[];
}

interface Sorted {
  /** The site's own pages and the results on its domain. */
  readonly site: Source[];
  /** Results elsewhere that are about the domain. */
  readonly mention: Source[];
  readonly warnings: OwnerWarningResult[];
  readonly searches: OwnerSearchSummary[];
}

function sortEvidence(evidence: OwnerEvidence, domain: string, lookups: OwnerLookups): Sorted {
  const site: Source[] = [];
  const mention: Source[] = [];
  const warnings: OwnerWarningResult[] = [];
  const seen = new Set<string>();

  const source = (base: OwnerSource, text: string): Source => ({
    ...base,
    cins: findCins(text),
    named: lookups
      .recordsNamedIn(text)
      .filter((record) => record.standing !== "bank" || presentsAsBank(record.name, base.title, text, base.onSite)),
  });

  for (const page of evidence.pages) {
    if (!page.ok || seen.has(page.url)) continue;
    seen.add(page.url);
    const text = page.title ? `${page.title}\n${page.text}` : page.text;
    site.push(source({ url: page.url, title: page.title, via: "page", query: null, onSite: true }, text));
  }

  const searches = evidence.searches.map((search): OwnerSearchSummary => {
    let used = 0;
    for (const hit of search.hits) {
      const use = classifyHit(hit, domain);
      if (use.use === "unrelated") continue;
      if (use.use === "warning") {
        if (!warnings.some((warning) => warning.url === hit.url)) {
          warnings.push({ url: hit.url, title: hit.title, word: use.word });
        }
        continue;
      }
      used += 1;
      // The same page returned by two searches is one source; its text from
      // both is read.
      const key = `${hit.url}\n${hitText(hit)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const tier = use.use === "site" ? site : mention;
      const made = source(
        { url: hit.url, title: hit.title, via: "search", query: search.query, onSite: use.use === "site" },
        hitText(hit),
      );
      const existing = tier.findIndex((other) => other.url === hit.url && other.via === "search");
      if (existing === -1) {
        tier.push(made);
      } else {
        const before = tier[existing];
        tier[existing] = {
          ...before,
          cins: [...new Set([...before.cins, ...made.cins])],
          named: [...before.named, ...made.named.filter((record) => !before.named.some((o) => o.id === record.id))],
        };
      }
    }
    return { query: search.query, ok: search.ok, failure: search.failure, results: search.hits.length, used };
  });

  return { site, mention, warnings, searches };
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

export interface DecideOwnerInput {
  readonly hostname: string;
  readonly domain: string;
  readonly evidence: OwnerEvidence;
  readonly lookups: OwnerLookups;
}

export function decideOwner(input: DecideOwnerInput): WebsiteOwnerFindings {
  const { hostname, domain, evidence, lookups } = input;
  const pages: SitePageRead[] = evidence.pages.map(({ url, ok, title, failure }: ReadPage) => ({ url, ok, title, failure }));
  const sorted = sortEvidence(evidence, domain, lookups);
  const partial = { pages, searches: sorted.searches, warnings: sorted.warnings };

  const searchFailure = evidence.searches.find((search) => !search.ok)?.failure ?? null;
  const anySearchRan = evidence.searches.some((search) => search.ok);
  const homeRead = evidence.pages[0]?.ok === true;

  if (!anySearchRan && !homeRead) {
    const failure = searchFailure ?? evidence.pages[0]?.failure ?? "REQUEST_FAILED";
    return ownerNotVerified(hostname, domain, failure, failureWords(failure), partial);
  }

  for (const [tier, sources] of [
    ["site", sorted.site],
    ["mention", sorted.mention],
  ] as const) {
    const decided = decideFrom(sources, tier, { hostname, domain, lookups, ...partial });
    if (decided) return decided;
  }

  // Nothing about the domain names anyone.
  const usedResults = sorted.searches.reduce((sum, search) => sum + search.used, 0);
  const pagesRead = pages.filter((page) => page.ok).length;
  const looked =
    `${usedResults === 1 ? "1 search result was" : `${usedResults} search results were`} about ${domain}` +
    (pagesRead > 0 ? `, and ${pagesRead === 1 ? "1 page" : `${pagesRead} pages`} of the site could be read.` : "; the site's own pages could not be read.");

  if (searchFailure) {
    return {
      ...ownerNotVerified(hostname, domain, searchFailure, `part of the check could not run (${failureWords(searchFailure)})`, partial),
      details: [
        `${looked} None of it names an RBI-registered lender or gives a CIN.`,
        "This says nothing about the lender either way. Try again later.",
      ],
    };
  }

  return {
    ...EMPTY,
    ...partial,
    hostname,
    domain,
    status: "COMPLETED",
    outcome: "no_owner",
    verdict: "gray",
    owner: null,
    foundBy: null,
    statement: `LenderLens could not find who owns ${domain}: nothing about it names an RBI-registered lender or gives a CIN.`,
    details: [
      looked,
      "That is not a finding against the site, but nothing ties it to an RBI-registered lender either.",
    ],
  };
}

interface DecideContext extends Pick<WebsiteOwnerFindings, "pages" | "searches" | "warnings"> {
  readonly hostname: string;
  readonly domain: string;
  readonly lookups: OwnerLookups;
}

export function describeSource(source: OwnerSource): string {
  const label = source.title ? `${source.title} — ${source.url}` : source.url;
  return source.via === "page"
    ? `Source: ${label} (a page of the site itself).`
    : `Source: ${label} (search “${source.query}”).`;
}

/** The decision from one tier of sources, or null when it names nobody. */
function decideFrom(
  sources: readonly Source[],
  tier: "site" | "mention",
  context: DecideContext,
): WebsiteOwnerFindings | null {
  const { hostname, domain, lookups } = context;

  const cinList: string[] = [];
  const named: WebsiteOwnerRecord[] = [];
  for (const source of sources) {
    for (const cin of source.cins) if (!cinList.includes(cin)) cinList.push(cin);
    for (const record of source.named) if (!named.some((other) => other.id === record.id)) named.push(record);
  }
  if (cinList.length === 0 && named.length === 0) return null;

  const cins = cinList.map((cin) => ({ cin, record: lookups.recordForCin(cin) }));

  const result = (
    outcome: WebsiteOwnerOutcome,
    owner: WebsiteOwnerRecord | null,
    foundBy: WebsiteOwnerFindings["foundBy"],
    statement: string,
    details: string[] = [],
  ): WebsiteOwnerFindings => {
    const said = owner
      ? sources.filter(
          (source) =>
            (owner.cin !== null && source.cins.includes(owner.cin)) || source.named.some((record) => record.id === owner.id),
        )
      : [];
    return {
      hostname,
      domain,
      status: "COMPLETED",
      outcome,
      verdict: VERDICT_FOR[outcome],
      owner,
      foundBy,
      sources: said.map(({ url, title, via, query, onSite }) => ({ url, title, via, query, onSite })),
      cins: cins.map(({ cin, record }) => ({ cin, recordName: record?.name ?? null })),
      namesFound: named.map((record) => record.name),
      searches: context.searches,
      warnings: context.warnings,
      brandChecks: [],
      pages: context.pages,
      statement,
      details: [
        ...details,
        ...said.slice(0, SOURCES_IN_DETAILS).map(describeSource),
        ...(said.length > SOURCES_IN_DETAILS ? [`…and ${said.length - SOURCES_IN_DETAILS} more.`] : []),
        ...(owner && tier === "mention"
          ? [`This comes from other websites that mention ${domain}; the site itself was not found to name its owner.`]
          : []),
      ],
    };
  };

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
        `${domain} is tied to CIN ${cinList.join(", ")}, which is in no RBI record, so its owner was not found in RBI records.`,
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
        `The CINs tied to ${domain} belong to several RBI-registered companies (${resolved.map((record) => record.name).join(", ")}), ` +
          "and nothing says which one owns it.",
      );
    }

    // The CIN says one company; do the names given beside it say another?
    // Banks are left out, as above: naming one's bank is not naming oneself.
    const namedCompanies = named.filter((record) => record.standing !== "bank" || owner!.standing === "bank");
    if (namedCompanies.length > 0 && !namedCompanies.some((record) => record.id === owner!.id)) {
      return result(
        "ambiguous",
        null,
        "cin",
        `The CIN tied to ${domain}, ${owner.cin}, belongs to ${owner.name}, but the company named beside it is ` +
          `${namedCompanies.map((record) => record.name).join(", ")}. LenderLens cannot tell which one owns it.`,
      );
    }
  } else {
    owner = pick(named, domain);
    foundBy = "name";
    if (!owner) {
      return result(
        "ambiguous",
        null,
        "name",
        `Several RBI-registered companies are named for ${domain} (${named.map((record) => record.name).join(", ")}), ` +
          "and no CIN says which one owns it.",
      );
    }
  }

  // -- is the owner tied to some other website? ------------------------------
  if (owner.domains.length > 0 && !owner.domains.includes(domain)) {
    return result(
      "impersonation",
      owner,
      foundBy,
      `${domain} is tied to ${owner.name}, but RBI records ${owner.name}'s domain as ${owner.domains.join(", ")}. ` +
        "Possible impersonation.",
      [`Reach ${owner.name} only through ${owner.domains.join(" or ")}.`],
    );
  }

  const details = [
    foundBy === "cin"
      ? `CIN ${owner.cin} is given for ${domain}, and the RBI's records hold it for ${owner.name}.`
      : `${owner.name} is named for ${domain}, and is a company in the RBI's records${owner.cin ? ` (CIN ${owner.cin})` : ""}.`,
  ];
  if (owner.domains.includes(domain)) {
    details.push(`The RBI records ${domain} for ${owner.name} as well.`);
  } else {
    details.push(
      `The RBI records no website or company e-mail domain for ${owner.name}, so it cannot confirm that this ` +
        "site is theirs; it shows only that the company named for it is registered.",
    );
  }

  return result("owner_found", owner, foundBy, `Owner of ${domain}: ${ownerLine(owner)} — found in RBI records.`, details);
}

function failureWords(failure: Exclude<WebsiteOwnerStatus, "COMPLETED">): string {
  switch (failure) {
    case "TIMEOUT":
      return "the search service did not answer in time";
    case "QUOTA_EXCEEDED":
      return "the search service has used up its quota for now";
    case "RATE_LIMITED":
      return "too many website checks were made in the last minute";
    case "KEY_REJECTED":
      return "the search service refused this deployment's credentials";
    case "NOT_CONFIGURED":
      return "the website check is not set up on this deployment";
    case "SKIPPED":
      return "the website check was turned off for this request";
    case "EXTRACT_FAILED":
      return "the website could not be read";
    case "REQUEST_FAILED":
      return "the search service could not be reached";
  }
}
