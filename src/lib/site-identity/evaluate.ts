/**
 * The comparison itself: pure, deterministic, no network and no model.
 *
 * Given the text of a few pages of a lender's website and the RBI record the
 * verification matched, it answers two questions exactly:
 *
 *   - does the site print that record's CIN, a different CIN, or none?
 *   - does the site print that record's registered name?
 *
 * A CIN is compared character for character after removing separators and
 * case. A name is compared as a whole run of words, ignoring case and
 * punctuation, with "&" read as "AND", "Pvt" as "Private" and "Ltd" as
 * "Limited": "Bajaj Finance Limited" is found in "... Bajaj Finance Ltd., Pune",
 * and is NOT found as "Bajaj Finance". Nothing here is fuzzy.
 *
 * The RBI's cancelled list publishes no CINs, so a CIN cannot be traced to it.
 * Every CIN this module can resolve belongs to a currently registered record.
 */

import { normalizeCin, domainsRelated, normalizeHostname } from "../normalize";
import { canonicalName } from "../website-owner/lookups";
import type {
  CinSighting,
  SiteIdentityOutcome,
  SiteIdentityRecord,
  SiteIdentityResult,
  SiteIdentityFailure,
  SitePageRead,
} from "./types";

// ---------------------------------------------------------------------------
// Page text
// ---------------------------------------------------------------------------

/**
 * AnySearch returns the cleaned page as HTML, plain text or Markdown and the
 * caller cannot choose which. Markup is reduced to text; Markdown and plain
 * text are already readable as they are.
 */
export function pageText(content: string): string {
  const looksLikeHtml = /<(html|body|div|p|span|a|footer|section|br)\b[^>]*>/i.test(content);
  const text = looksLikeHtml ? decodeEntities(stripTags(content)) : content;
  return text.replace(/\s+/g, " ").trim();
}

function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]*>/g, " ");
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&#(\d{2,5});/g, (_match, code: string) => {
      const point = Number(code);
      return point > 31 && point < 0x10ffff ? String.fromCodePoint(point) : " ";
    });
}

// ---------------------------------------------------------------------------
// CINs and names
// ---------------------------------------------------------------------------

/**
 * A CIN as printed: L/U, 5 digits, 2 letters, 4 digits, 3 letters, 6 digits,
 * optionally broken by single spaces or hyphens ("U 74120 UP 2016 PTC 076004").
 * Bounded on both sides so a CIN is never read out of a longer token.
 */
const PRINTED_CIN =
  /(?<![A-Za-z0-9])([LUlu])[ -]?(\d{5})[ -]?([A-Za-z]{2})[ -]?(\d{4})[ -]?([A-Za-z]{3})[ -]?(\d{6})(?![A-Za-z0-9])/g;

/** Every distinct CIN printed in the text, normalised, in order of appearance. */
export function findCins(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(PRINTED_CIN)) {
    const cin = normalizeCin(match.slice(1).join(""));
    if (cin && !found.includes(cin)) found.push(cin);
  }
  return found;
}

/**
 * Whether the text contains the registered name as a whole run of words,
 * ignoring case and punctuation and reading "Pvt" as "Private" and "Ltd" as
 * "Limited" (the same rule the website-owner check uses).
 */
export function showsName(text: string, registeredName: string): boolean {
  const name = canonicalName(registeredName);
  if (name.length === 0) return false;
  return ` ${canonicalName(text)} `.includes(` ${name} `);
}

// ---------------------------------------------------------------------------
// Which other pages to read
// ---------------------------------------------------------------------------

export interface PageLink {
  readonly url: string;
  readonly label: string;
}

/**
 * Links in the returned content, resolved and confined to the site itself.
 *
 * AnySearch returns no link list, so links are read out of the content:
 * Markdown links, `href` attributes, and bare addresses.
 */
export function extractLinks(content: string, pageUrl: string, hostname: string): PageLink[] {
  const raw: { href: string; label: string }[] = [];
  for (const match of content.matchAll(/\[([^\]]{0,120})\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    raw.push({ href: match[2], label: match[1] });
  }
  for (const match of content.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    raw.push({ href: match[1], label: stripTags(match[2]) });
  }
  for (const match of content.matchAll(/https?:\/\/[^\s"'<>()[\]]+/gi)) {
    raw.push({ href: match[0], label: "" });
  }

  const links: PageLink[] = [];
  const seen = new Set<string>();
  for (const { href, label } of raw) {
    let resolved: URL;
    try {
      resolved = new URL(href, pageUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== "https:" && resolved.protocol !== "http:") continue;
    if (resolved.username || resolved.password) continue;
    const host = normalizeHostname(resolved.hostname);
    if (!host || !domainsRelated(host, hostname)) continue;

    resolved.hash = "";
    const url = resolved.toString();
    if (seen.has(url)) continue;
    seen.add(url);
    links.push({ url, label: label.replace(/\s+/g, " ").trim().slice(0, 80) });
  }
  return links;
}

/**
 * The pages a lender is obliged, or most likely, to print its CIN and legal
 * name on. Scored by the words in the link and its path; anything that scores
 * nothing is never opened.
 */
const PAGE_WORDS: readonly (readonly [RegExp, number])[] = [
  [/grievance|nodal[- ]?officer/i, 6],
  [/regulatory|disclosure|compliance|fair[- ]?practice|kfs|key[- ]?fact/i, 5],
  [/contact/i, 4],
  [/about|company|corporate|who[- ]?we[- ]?are/i, 3],
  [/privacy/i, 2],
  [/terms|conditions|legal/i, 2],
];

const SKIPPED_FILES = /\.(pdf|jpe?g|png|gif|svg|webp|zip|docx?|xlsx?|mp4|mp3)(\?|$)/i;

export function choosePages(links: readonly PageLink[], homeUrl: string, max = 2): PageLink[] {
  const home = new URL(homeUrl).toString();
  return links
    .filter((link) => link.url !== home && !SKIPPED_FILES.test(link.url))
    .map((link, order) => {
      const words = `${new URL(link.url).pathname} ${link.label}`;
      const score = PAGE_WORDS.reduce((best, [pattern, value]) => (pattern.test(words) ? Math.max(best, value) : best), 0);
      return { link, score, order };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, max)
    .map((entry) => entry.link);
}

// ---------------------------------------------------------------------------
// The comparison
// ---------------------------------------------------------------------------

export interface ReadPage {
  readonly url: string;
  readonly ok: boolean;
  readonly title: string | null;
  /** Page text, already reduced by `pageText`. Empty when the page failed. */
  readonly text: string;
  readonly failure: SiteIdentityFailure | null;
}

/** The RBI record that carries a CIN, if any, with the domains the RBI lists for it. */
export type CinLookup = (
  cin: string,
) => { readonly name: string; readonly standing: string; readonly domains: readonly string[] } | null;

export interface EvaluateInput {
  readonly hostname: string;
  readonly discovered: boolean;
  readonly record: SiteIdentityRecord | null;
  /** The home page first. */
  readonly pages: readonly ReadPage[];
  readonly lookupCin: CinLookup;
  readonly now?: Date;
}

export function evaluateSiteIdentity(input: EvaluateInput): SiteIdentityResult {
  const { record } = input;
  const pages: SitePageRead[] = input.pages.map(({ url, ok, title, failure }) => ({ url, ok, title, failure }));
  const base = {
    hostname: input.hostname,
    discovered: input.discovered,
    record,
    pages,
    checkedAt: (input.now ?? new Date()).toISOString(),
  };

  const home = input.pages[0];
  if (!home || !home.ok) {
    return {
      ...base,
      status: home?.failure ?? "REQUEST_FAILED",
      cins: [],
      showsRecordName: false,
      outcome: "not_run",
      caution: false,
      findings: [],
    };
  }

  const readable = input.pages.filter((page) => page.ok);
  const recordCin = record?.cin ? normalizeCin(record.cin) : null;

  const sightings = new Map<string, string[]>();
  for (const page of readable) {
    for (const cin of findCins(page.text)) {
      const where = sightings.get(cin) ?? [];
      if (!where.includes(page.url)) where.push(page.url);
      sightings.set(cin, where);
    }
  }

  const cins: CinSighting[] = [...sightings].map(([cin, where]) => {
    if (recordCin && cin === recordCin) {
      return {
        cin,
        relation: "matched_record",
        recordName: record!.name,
        recordStanding: null,
        domainOnRecord: false,
        pages: where,
      };
    }
    const owner = input.lookupCin(cin);
    return owner
      ? {
          cin,
          relation: "other_rbi_record",
          recordName: owner.name,
          recordStanding: owner.standing,
          domainOnRecord: owner.domains.some((domain) => domainsRelated(domain, input.hostname)),
          pages: where,
        }
      : { cin, relation: "not_in_rbi_data", recordName: null, recordStanding: null, domainOnRecord: false, pages: where };
  });

  const showsRecordName = record !== null && readable.some((page) => showsName(page.text, record.name));
  const outcome = outcomeFor(record, recordCin, cins);

  return {
    ...base,
    status: "COMPLETED",
    cins,
    showsRecordName,
    outcome,
    caution: outcome === "contradicts" || outcome === "other_rbi_record",
    findings: findingsFor(outcome, record, recordCin, cins, showsRecordName, readable.length),
  };
}

function outcomeFor(
  record: SiteIdentityRecord | null,
  recordCin: string | null,
  cins: readonly CinSighting[],
): SiteIdentityOutcome {
  if (cins.length === 0) return "no_cin";
  if (cins.some((sighting) => sighting.relation === "matched_record")) return "confirms";

  if (record) {
    // The record's own CIN is known and the site prints only others: the site
    // says it is a different company. When the RBI data holds no CIN for the
    // record (banks), a CIN can only contradict if it is another record's.
    if (recordCin) return "contradicts";
    return cins.some((sighting) => sighting.relation === "other_rbi_record") ? "contradicts" : "unverified_claim";
  }

  const owned = cins.filter((sighting) => sighting.relation === "other_rbi_record");
  if (owned.some((sighting) => !sighting.domainOnRecord)) return "other_rbi_record";
  if (owned.length > 0) return "record_lists_this_site";
  return "unverified_claim";
}

function pagesPhrase(count: number): string {
  return count === 1 ? "the home page" : `the ${count} pages read`;
}

function findingsFor(
  outcome: SiteIdentityOutcome,
  record: SiteIdentityRecord | null,
  recordCin: string | null,
  cins: readonly CinSighting[],
  showsRecordName: boolean,
  pageCount: number,
): string[] {
  const findings: string[] = [];
  const others = cins.filter((sighting) => sighting.relation !== "matched_record");
  const describe = (sighting: CinSighting) =>
    sighting.relation === "other_rbi_record"
      ? `${sighting.cin} (the CIN of ${sighting.recordName} in the RBI's records)`
      : `${sighting.cin} (not in the RBI's records)`;

  switch (outcome) {
    case "confirms":
      findings.push(`The website shows CIN ${recordCin}, the CIN the RBI's records hold for ${record!.name}.`);
      if (others.length > 0) {
        findings.push(`It also shows ${others.map(describe).join(", ")}, which is common on a group company's site.`);
      }
      break;
    case "contradicts":
      findings.push(
        recordCin
          ? `The website shows ${others.map(describe).join(", ")}, but never ${recordCin}, the CIN the RBI's records hold for ${record!.name}. A lender's own website shows its own CIN.`
          : `The website shows ${others.map(describe).join(", ")}, which belongs to a different company than ${record!.name}.`,
      );
      break;
    case "other_rbi_record": {
      const claimed = others.filter((sighting) => sighting.relation === "other_rbi_record" && !sighting.domainOnRecord);
      findings.push(
        `The website shows ${claimed.map(describe).join(", ")}, but this check did not match the lender to that company. ` +
          "A registered company's CIN is public and can be copied: ask the lender to prove it is that company, " +
          "for example with a website or e-mail on a domain the RBI records for it.",
      );
      break;
    }
    case "record_lists_this_site": {
      const listed = others.find((sighting) => sighting.domainOnRecord)!;
      findings.push(
        `The website shows CIN ${listed.cin}, and the RBI's record for ${listed.recordName}, which carries that CIN, ` +
          `lists this website's domain as its own. This is consistent, but it does not change the result above: ` +
          `check again with the company name "${listed.recordName}" to verify it.`,
      );
      break;
    }
    case "unverified_claim":
      findings.push(
        record
          ? `The website shows ${others.map(describe).join(", ")}. The RBI's records hold no CIN for ${record.name}, so it cannot be compared.`
          : `The website shows ${others.map(describe).join(", ")}. No RBI record carries it, so it is an unverified claim.`,
      );
      break;
    case "no_cin":
      findings.push(`No CIN appears on ${pagesPhrase(pageCount)}.`);
      break;
    case "not_run":
      break;
  }

  if (record) {
    findings.push(
      showsRecordName
        ? `The website shows the registered name "${record.name}".`
        : `The registered name "${record.name}" does not appear, exactly as registered, on ${pagesPhrase(pageCount)}.`,
    );
  }

  return findings;
}
