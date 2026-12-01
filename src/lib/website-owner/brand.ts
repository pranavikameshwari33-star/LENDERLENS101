/**
 * Does the owner's official domain vouch for this site? Pure and deterministic.
 *
 * When the owner found for a site has a different domain on record with the
 * RBI, the site is either that company's own brand site (KreditBee at
 * kreditbee.in, run by Krazybee Services Limited, RBI domain krazybee.com) or
 * an impersonation. The official domain settles it: its home and About pages,
 * its lending-service-providers / digital-lending-apps page (where a regulated
 * lender must list the apps and sites lending in its name),
 * and the search results that are really on the official domain (from two
 * searches, see `officialQueries`), are checked for this domain. The search
 * results count whether or not the home page could be read, so an official
 * site that times out or refuses extraction can still vouch through them.
 *
 *   - named or linked, and not beside a warning -> LOW RISK, brand site;
 *   - named only beside a warning (fake, fraud, impersonat*, not affiliated...)
 *     -> HIGH RISK, the official domain warns about it;
 *   - read, and not named -> HIGH RISK, possible impersonation (unchanged);
 *   - could not be read -> NOT VERIFIED, never HIGH RISK.
 *
 * "Beside a warning" means a warning word within EXCERPT_CHARS of the mention,
 * so an official "beware of these fake sites: ..." list never vouches for a
 * site on it. One mention not beside a warning is enough to vouch: official
 * sites also warn "use only kreditbee.in" about their own brand domains.
 */

import { describeSource, ownerLine } from "./decide";
import { hitText, isOnDomain, warningWord, type EvidenceSearch } from "./evidence";
import type { SiteIdentityFailure, SitePageRead } from "../site-identity/types";
import type { BrandCheck, BrandSource, WebsiteOwnerFindings } from "./types";

/** At most this many official domains are checked per site. */
export const MAX_OFFICIAL_DOMAINS = 2;

/** Characters either side of a mention that are read for a warning, and shown. */
const EXCERPT_CHARS = 150;

export interface OfficialPage {
  readonly url: string;
  readonly ok: boolean;
  readonly title: string | null;
  /** The page as AnySearch returned it, markup and links included. */
  readonly content: string;
  readonly failure: SiteIdentityFailure | null;
}

export interface OfficialSiteEvidence {
  readonly officialDomain: string;
  /** The searches of `officialQueries`, in order. */
  readonly searches: readonly EvidenceSearch[];
  /** The official home page first, then its About and lending-apps pages when found. */
  readonly pages: readonly OfficialPage[];
}

/**
 * "site:<official> <domain>", and the official domain alone: AnySearch does
 * not honour "site:", and a search for the bare domain is what returns pages
 * on it.
 */
export function officialQueries(officialDomain: string, domain: string): string[] {
  return [`site:${officialDomain} ${domain}`, officialDomain];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The text around every mention of the domain (as a whole host name), and whether a warning is near it. */
export function mentionsIn(text: string, domain: string): { readonly excerpt: string; readonly warns: boolean }[] {
  const pattern = new RegExp(`(?<![a-z0-9-])${escapeRegExp(domain)}(?![a-z0-9-]|\\.[a-z0-9])`, "gi");
  return [...text.matchAll(pattern)].map((match) => {
    const start = Math.max(0, match.index! - EXCERPT_CHARS);
    const window = text.slice(start, match.index! + match[0].length + EXCERPT_CHARS);
    // The excerpt is for people: images, bold and heading marks are dropped; links stay.
    const excerpt = window
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\*\*|#{1,6}\s/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return { excerpt, warns: warningWord(window) !== null };
  });
}

/** Reads one official domain's evidence. */
export function judgeOfficial(evidence: OfficialSiteEvidence, domain: string): BrandCheck {
  const vouchedBy: BrandSource[] = [];
  const warnedBy: BrandSource[] = [];

  const consider = (url: string, title: string | null, via: BrandSource["via"], text: string) => {
    const mentions = mentionsIn(text, domain);
    const clean = mentions.find((mention) => !mention.warns);
    if (clean) vouchedBy.push({ url, title, via, excerpt: clean.excerpt });
    else if (mentions.length > 0) warnedBy.push({ url, title, via, excerpt: mentions[0].excerpt });
  };

  for (const page of evidence.pages) {
    if (page.ok) consider(page.url, page.title, "page", page.content);
  }
  const searches = evidence.searches.map((search) => {
    let onOfficial = 0;
    for (const hit of search.hits) {
      // Only results really on the official domain count.
      if (!isOnDomain(hit.url, evidence.officialDomain)) continue;
      onOfficial += 1;
      if (!vouchedBy.some((source) => source.url === hit.url)) consider(hit.url, hit.title, "search", hitText(hit));
    }
    return { query: search.query, ok: search.ok, failure: search.failure, results: search.hits.length, used: onOfficial };
  });

  const homeRead = evidence.pages[0]?.ok === true;
  const result: BrandCheck["result"] =
    vouchedBy.length > 0
      ? "vouches"
      : warnedBy.length > 0
        ? "warns"
        : homeRead && evidence.searches.every((search) => search.ok)
          ? "silent"
          : "unreadable";

  return {
    officialDomain: evidence.officialDomain,
    result,
    vouchedBy,
    warnedBy,
    pages: evidence.pages.map(({ url, ok, title, failure }): SitePageRead => ({ url, ok, title, failure })),
    searches,
  };
}

function describeBrandSource(source: BrandSource): string {
  const label = source.title ? `${source.title} — ${source.url}` : source.url;
  return `${source.via === "page" ? "Official page" : "Official search result"}: ${label} — “…${source.excerpt}…”`;
}

const TOOL_FAILURES = new Set<SiteIdentityFailure>(["TIMEOUT", "QUOTA_EXCEEDED", "RATE_LIMITED", "KEY_REJECTED", "NOT_CONFIGURED", "REQUEST_FAILED"]);

/**
 * Turns an "impersonation" finding into the final one, given what the owner's
 * official domains say. Any other finding is returned unchanged.
 */
export function confirmBrand(
  findings: WebsiteOwnerFindings,
  evidence: readonly OfficialSiteEvidence[],
): WebsiteOwnerFindings {
  const owner = findings.owner;
  if (findings.outcome !== "impersonation" || !owner) return findings;
  const { domain } = findings;
  const checks = evidence.map((item) => judgeOfficial(item, domain));
  const ownerSources = findings.sources.map(describeSource);
  const base = { ...findings, brandChecks: checks };

  const vouching = checks.find((check) => check.result === "vouches");
  if (vouching) {
    return {
      ...base,
      outcome: "brand_site",
      verdict: "green",
      statement: `Brand site of ${owner.name}, confirmed by ${vouching.officialDomain}.`,
      details: [
        `The RBI records ${vouching.officialDomain} for ${ownerLine(owner)}, and ${vouching.officialDomain} names or links to ${domain}.`,
        ...vouching.vouchedBy.slice(0, 2).map(describeBrandSource),
        ...ownerSources,
      ],
    };
  }

  const warning = checks.find((check) => check.result === "warns");
  if (warning) {
    return {
      ...base,
      statement:
        `${domain} is tied to ${owner.name}, but ${warning.officialDomain}, the domain the RBI records for ${owner.name}, ` +
        `warns about ${domain}. Possible impersonation.`,
      details: [
        `Reach ${owner.name} only through ${owner.domains.join(" or ")}.`,
        ...warning.warnedBy.slice(0, 2).map(describeBrandSource),
        ...ownerSources,
      ],
    };
  }

  if (checks.length > 0 && checks.every((check) => check.result === "silent")) {
    return {
      ...base,
      details: [
        ...findings.details,
        `${checks.map((check) => check.officialDomain).join(" and ")} ${checks.length === 1 ? "was" : "were"} read ` +
          `and ${checks.length === 1 ? "does" : "do"} not name or link to ${domain}.`,
      ],
    };
  }

  // Not vouched for, and at least one official domain could not be checked.
  const unread = checks.filter((check) => check.result === "unreadable");
  const failure = unread
    .flatMap((check) => [...check.searches.map((search) => search.failure), check.pages[0]?.failure ?? null])
    .find((value): value is SiteIdentityFailure => value !== null && TOOL_FAILURES.has(value));
  const official = (unread.length > 0 ? unread : checks).map((check) => check.officialDomain).join(" and ") || owner.domains.join(" and ");
  return {
    ...base,
    status: failure ?? "COMPLETED",
    outcome: "brand_unconfirmed",
    verdict: "gray",
    statement:
      `${domain} is tied to ${owner.name}, whose RBI-recorded domain is ${owner.domains.join(", ")}, ` +
      `but LenderLens could not read ${official} to check that it vouches for ${domain}.`,
    details: [
      `Before dealing with ${domain}, check on ${owner.domains.join(" or ")} that ${owner.name} lists it as its own.`,
      ...ownerSources,
    ],
  };
}
