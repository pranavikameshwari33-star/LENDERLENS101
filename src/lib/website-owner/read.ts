import "server-only";

/**
 * Gather what AnySearch can say about who owns a website:
 *
 *   - three web searches (see `ownerQueries`), and
 *   - the site's home page, then up to four of its About, Privacy, Terms and
 *     Contact pages, read with extract.
 *
 * Time budget: the searches and the home page run together (one AnySearch
 * timeout, 10 s), then the chosen pages in parallel (one more), so at most
 * about 20 s and eight AnySearch calls. A gathering in which every search
 * answered, and one stopped by an exhausted quota, are cached per host for 30
 * minutes; a timeout or a network error is not, so the next attempt is real.
 *
 * The AnySearch client never reads or logs an error body (see anysearch.ts).
 */

import {
  extractPage,
  searchWeb,
  type ExtractResult,
  type SearchResult,
} from "../site-identity/anysearch";
import { extractLinks, pageText, type ReadPage } from "../site-identity/evaluate";
import { ownerQueries, type EvidenceSearch, type OwnerEvidence } from "./evidence";
import { chooseOwnerPages } from "./pages";

const CACHE_TTL_MS = 30 * 60_000;
const CACHE_MAX_ENTRIES = 200;

const cache = new Map<string, { readonly expiresAt: number; readonly evidence: OwnerEvidence }>();

function toReadPage(result: ExtractResult): ReadPage {
  return result.ok
    ? { url: result.url, ok: true, title: result.title, text: pageText(result.content), failure: null }
    : { url: result.url, ok: false, title: null, text: "", failure: result.failure };
}

function toEvidenceSearch(result: SearchResult): EvidenceSearch {
  return result.ok
    ? { query: result.query, ok: true, failure: null, hits: result.hits }
    : { query: result.query, ok: false, failure: result.failure, hits: [] };
}

function cacheable(evidence: OwnerEvidence): boolean {
  const failures = [...evidence.searches.map((search) => search.failure), evidence.pages[0]?.failure ?? null];
  return failures.includes("QUOTA_EXCEEDED") || evidence.searches.every((search) => search.ok);
}

export interface GatherOptions {
  /** Injected in tests. Default to AnySearch. */
  readonly search?: (query: string) => Promise<SearchResult>;
  readonly extract?: (url: string) => Promise<ExtractResult>;
  readonly useCache?: boolean;
}

/**
 * @param hostname the site as entered (its pages are read here)
 * @param domain its registrable domain (what is searched for)
 */
export async function gatherOwnerEvidence(
  hostname: string,
  domain: string,
  options: GatherOptions = {},
): Promise<OwnerEvidence> {
  const useCache = options.useCache ?? (options.extract === undefined && options.search === undefined);
  const key = `${hostname} ${domain}`;
  if (useCache) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.evidence;
    if (hit) cache.delete(key);
  }

  const search = options.search ?? ((query: string) => searchWeb(query));
  const extract = options.extract ?? ((url: string) => extractPage(url));
  const homeUrl = `https://${hostname}/`;

  const [searches, home] = await Promise.all([Promise.all(ownerQueries(domain).map(search)), extract(homeUrl)]);
  const pages: ReadPage[] = [toReadPage(home)];
  if (home.ok) {
    const chosen = chooseOwnerPages(extractLinks(home.content, homeUrl, hostname), homeUrl);
    const results = await Promise.all(chosen.map((link) => extract(link.url)));
    pages.push(...results.map(toReadPage));
  }

  const evidence: OwnerEvidence = { searches: searches.map(toEvidenceSearch), pages };
  if (useCache && cacheable(evidence)) {
    if (cache.size >= CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, evidence });
  }
  return evidence;
}
