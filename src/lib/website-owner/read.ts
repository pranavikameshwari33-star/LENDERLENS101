import "server-only";

/**
 * Gather what AnySearch can say about who owns a website:
 *
 *   - three web searches (see `ownerQueries`), and
 *   - the site's home page, then up to four of its About, Privacy, Terms and
 *     Contact pages, read with extract.
 *
 * When the owner found has a different domain on record with the RBI, that
 * official domain is read too (`gatherOfficialEvidence`, see brand.ts).
 *
 * TIME. Everything runs against one deadline for the whole request, set by the
 * engine under the route's 60 s limit. Each call gets the smaller of its own
 * limit and the time left; with less than MIN_CALL_MS left, a call is not made
 * and counts as a TIMEOUT. While the site itself is gathered, the time the
 * official-domain read may need (OFFICIAL_RESERVE_MS) is kept back, cutting the
 * site's own calls short if the request is already late. So:
 *   site: searches and home page together, then the chosen pages: 2 x 10 s;
 *   official domain: two searches and the home page together (home up to
 *   25 s), then its About and lending-apps pages with whatever time is left.
 *
 * A gathering in which every search answered, and one stopped by an exhausted
 * quota, are cached per host for 30 minutes; a timeout or a network error is
 * not, so the next attempt is real. The official read is not cached.
 *
 * The AnySearch client never reads or logs an error body (see anysearch.ts).
 */

import {
  EXTRACT_TIMEOUT_MS,
  extractPage,
  searchWeb,
  type ExtractResult,
  type SearchResult,
} from "../site-identity/anysearch";
import { extractLinks, pageText, type ReadPage } from "../site-identity/evaluate";
import { officialQueries, type OfficialPage, type OfficialSiteEvidence } from "./brand";
import { isOnDomain, ownerQueries, type EvidenceSearch, type OwnerEvidence } from "./evidence";
import { chooseAboutPage, chooseLendingAppsPage, chooseOwnerPages } from "./pages";

/** No call is started with less time left than this. */
export const MIN_CALL_MS = 2_000;
/** The site's own calls, at most. */
export const OWNER_CALL_MS = EXTRACT_TIMEOUT_MS;
/** The site's own calls are never cut below this while time is left. */
const OWNER_CALL_FLOOR_MS = 4_000;
/** Reading the official domain's home page, at most. */
export const OFFICIAL_HOME_MS = 25_000;
/** Kept back for the official-domain read while the site itself is gathered. */
export const OFFICIAL_RESERVE_MS = OFFICIAL_HOME_MS + 2_000;
/** Used when no deadline is given. */
const DEFAULT_BUDGET_MS = 55_000;

/** The time a call may take: up to `maxMs`, never past the deadline; null when too little is left. */
export function callTimeout(deadline: number, maxMs: number, now: number = Date.now()): number | null {
  const ms = Math.min(maxMs, deadline - now);
  return ms >= MIN_CALL_MS ? ms : null;
}

/** A call to the site itself: as `callTimeout`, but leaving the official-domain read its time when it can. */
export function ownerCallTimeout(deadline: number, now: number = Date.now()): number | null {
  const cut = Math.min(OWNER_CALL_MS, Math.max(OWNER_CALL_FLOOR_MS, deadline - now - OFFICIAL_RESERVE_MS));
  return callTimeout(deadline, cut, now);
}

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

export type SearchCall = (query: string, timeoutMs: number) => Promise<SearchResult>;
export type ExtractCall = (url: string, timeoutMs: number) => Promise<ExtractResult>;

export interface GatherOptions {
  /** Injected in tests. Default to AnySearch. */
  readonly search?: SearchCall;
  readonly extract?: ExtractCall;
  readonly useCache?: boolean;
  /** When the whole request must be done (epoch ms). */
  readonly deadline?: number;
}

/** The calls, made only when there is time for them. */
function timed(options: GatherOptions) {
  const search: SearchCall = options.search ?? ((query, timeoutMs) => searchWeb(query, { timeoutMs }));
  const extract: ExtractCall = options.extract ?? ((url, timeoutMs) => extractPage(url, { timeoutMs }));
  return {
    search: (query: string, timeoutMs: number | null): Promise<SearchResult> =>
      timeoutMs === null
        ? Promise.resolve({ ok: false, query, failure: "TIMEOUT", httpStatus: null, requestId: null })
        : search(query, timeoutMs),
    extract: (url: string, timeoutMs: number | null): Promise<ExtractResult> =>
      timeoutMs === null
        ? Promise.resolve({ ok: false, url, failure: "TIMEOUT", httpStatus: null, requestId: null })
        : extract(url, timeoutMs),
  };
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

  const deadline = options.deadline ?? Date.now() + DEFAULT_BUDGET_MS;
  const { search, extract } = timed(options);
  const homeUrl = `https://${hostname}/`;

  const first = ownerCallTimeout(deadline);
  const [searches, home] = await Promise.all([
    Promise.all(ownerQueries(domain).map((query) => search(query, first))),
    extract(homeUrl, first),
  ]);
  const pages: ReadPage[] = [toReadPage(home)];
  if (home.ok) {
    const chosen = chooseOwnerPages(extractLinks(home.content, homeUrl, hostname), homeUrl);
    const second = ownerCallTimeout(deadline);
    const results = await Promise.all(chosen.map((link) => extract(link.url, second)));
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

// ---------------------------------------------------------------------------
// The owner's official domain
// ---------------------------------------------------------------------------

function toOfficialPage(result: ExtractResult): OfficialPage {
  return result.ok
    ? { url: result.url, ok: true, title: result.title, content: result.content, failure: null }
    : { url: result.url, ok: false, title: null, content: "", failure: result.failure };
}

/**
 * What an owner's official (RBI-recorded) domain says about `domain`: two
 * searches (see `officialQueries`) with its home page (up to 25 s), then, in
 * parallel with the time left, its About page and its lending-service-
 * providers / digital-lending-apps page. That page is the one the home page
 * links to, or, when the home page could not be read or links none, a search
 * result on the official domain that is such a page. At most five AnySearch
 * calls. Not cached.
 */
export async function gatherOfficialEvidence(
  officialDomain: string,
  domain: string,
  options: Omit<GatherOptions, "useCache"> = {},
): Promise<OfficialSiteEvidence> {
  const deadline = options.deadline ?? Date.now() + DEFAULT_BUDGET_MS;
  const { search, extract } = timed(options);
  const homeUrl = `https://${officialDomain}/`;

  const searchMs = callTimeout(deadline, OWNER_CALL_MS);
  const [searches, home] = await Promise.all([
    Promise.all(officialQueries(officialDomain, domain).map((query) => search(query, searchMs))),
    extract(homeUrl, callTimeout(deadline, OFFICIAL_HOME_MS)),
  ]);
  const links = home.ok ? extractLinks(home.content, homeUrl, officialDomain) : [];
  const about = chooseAboutPage(links, homeUrl);
  const lendingApps =
    chooseLendingAppsPage(links, homeUrl) ??
    chooseLendingAppsPage(
      searches
        .flatMap((result) => (result.ok ? result.hits : []))
        .filter((hit) => isOnDomain(hit.url, officialDomain))
        .map((hit) => ({ url: hit.url, label: hit.title ?? "" })),
      homeUrl,
    );
  const more = [about, lendingApps].filter(
    (link, i, all): link is NonNullable<typeof link> => link !== null && all.findIndex((other) => other?.url === link.url) === i,
  );
  const moreMs = callTimeout(deadline, OWNER_CALL_MS);
  const read = await Promise.all(more.map((link) => extract(link.url, moreMs)));
  const pages: OfficialPage[] = [toOfficialPage(home), ...read.map(toOfficialPage)];
  return { officialDomain, searches: searches.map(toEvidenceSearch), pages };
}
