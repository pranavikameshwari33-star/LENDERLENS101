/**
 * What AnySearch returned about a website, and which of it may be used to name
 * the site's owner. Pure and deterministic.
 *
 * A search result is used only when it is ABOUT this domain:
 *   - its URL is on the domain (the domain itself or a sub-domain), or
 *   - its text (title, snippet, content) mentions the domain as a whole name:
 *     "faircent.com" is mentioned in "www.faircent.com" and "Faircent.com is",
 *     not in "notfaircent.com" or "faircent.com.example.in".
 * and its text does not warn about it (fake, scam, fraud, impersonat*, clone,
 * not affiliated). A warning is not evidence of who the owner is, whichever
 * way it points, so such a result is set aside and only listed.
 *
 * The site's own pages, read directly, are always about the domain.
 */

import type { ReadPage } from "../site-identity/evaluate";
import type { SiteIdentityFailure } from "../site-identity/types";

export interface EvidenceHit {
  readonly url: string;
  readonly title: string | null;
  readonly snippet: string;
  readonly content: string;
}

export interface EvidenceSearch {
  readonly query: string;
  readonly ok: boolean;
  readonly failure: SiteIdentityFailure | null;
  readonly hits: readonly EvidenceHit[];
}

export interface OwnerEvidence {
  /** The searches, in the order of `ownerQueries`. */
  readonly searches: readonly EvidenceSearch[];
  /** The site's home page first, then the owner pages it links to. */
  readonly pages: readonly ReadPage[];
}

/** The searches run for a domain: who owns it, and what company it is. */
export function ownerQueries(domain: string): string[] {
  return [`who owns ${domain}`, `${domain} company`, `${domain} operated by`];
}

/** A result's URL is on the domain: the domain itself or one of its sub-domains. */
export function isOnDomain(url: string, domain: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  const target = domain.toLowerCase();
  return host === target || host.endsWith(`.${target}`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The text names the domain as a whole host name, or a sub-domain of it. */
export function mentionsDomain(text: string, domain: string): boolean {
  const pattern = new RegExp(`(?<![a-z0-9-])${escapeRegExp(domain)}(?![a-z0-9-]|\\.[a-z0-9])`, "i");
  return pattern.test(text);
}

const WARNING = /\b(fake\w*|scam\w*|fraud\w*|impersonat\w*|clone[sd]?|cloning|not\s+affiliated)\b/i;

/** The first warning word in the text, or null. */
export function warningWord(text: string): string | null {
  return WARNING.exec(text)?.[1] ?? null;
}

export function hitText(hit: EvidenceHit): string {
  return [hit.title ?? "", hit.snippet, hit.content].filter((part) => part.length > 0).join("\n");
}

export type HitUse =
  /** On the domain: as good as the site's own page. */
  | { readonly use: "site" }
  /** Elsewhere, but about this domain. */
  | { readonly use: "mention" }
  /** About this domain, but warns about it: set aside. */
  | { readonly use: "warning"; readonly word: string }
  /** Not about this domain. */
  | { readonly use: "unrelated" };

export function classifyHit(hit: EvidenceHit, domain: string): HitUse {
  const text = hitText(hit);
  const onSite = isOnDomain(hit.url, domain);
  if (!onSite && !mentionsDomain(text, domain)) return { use: "unrelated" };
  const word = warningWord(text);
  if (word) return { use: "warning", word };
  return { use: onSite ? "site" : "mention" };
}
