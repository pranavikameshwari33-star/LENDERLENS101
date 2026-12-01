import "server-only";

/**
 * Read a website's home page and up to four owner pages through AnySearch.
 *
 * Time budget: the home page (one AnySearch timeout, 10 s), then the chosen
 * pages in parallel (one more), so at most about 20 s. A completed read, and
 * an exhausted quota, are cached per host for 30 minutes; a timeout or a
 * network error is not, so the next attempt is a real one.
 *
 * The AnySearch client never reads or logs an error body (see anysearch.ts).
 */

import { extractPage, type ExtractResult } from "../site-identity/anysearch";
import { extractLinks, pageText, type ReadPage } from "../site-identity/evaluate";
import { chooseOwnerPages } from "./pages";

const CACHE_TTL_MS = 30 * 60_000;
const CACHE_MAX_ENTRIES = 200;

const cache = new Map<string, { readonly expiresAt: number; readonly pages: readonly ReadPage[] }>();

function toReadPage(result: ExtractResult): ReadPage {
  return result.ok
    ? { url: result.url, ok: true, title: result.title, text: pageText(result.content), failure: null }
    : { url: result.url, ok: false, title: null, text: "", failure: result.failure };
}

function cacheable(pages: readonly ReadPage[]): boolean {
  const home = pages[0];
  return home !== undefined && (home.ok || home.failure === "QUOTA_EXCEEDED");
}

export interface ReadSiteOptions {
  /** Injected in tests. Defaults to AnySearch. */
  readonly extract?: (url: string) => Promise<ExtractResult>;
  readonly useCache?: boolean;
}

export async function readOwnerPages(hostname: string, options: ReadSiteOptions = {}): Promise<readonly ReadPage[]> {
  const useCache = options.useCache ?? options.extract === undefined;
  if (useCache) {
    const hit = cache.get(hostname);
    if (hit && hit.expiresAt > Date.now()) return hit.pages;
    if (hit) cache.delete(hostname);
  }

  const extract = options.extract ?? ((url: string) => extractPage(url));
  const homeUrl = `https://${hostname}/`;
  const home = await extract(homeUrl);
  const pages: ReadPage[] = [toReadPage(home)];

  if (home.ok) {
    const chosen = chooseOwnerPages(extractLinks(home.content, homeUrl, hostname), homeUrl);
    const results = await Promise.all(chosen.map((link) => extract(link.url)));
    pages.push(...results.map(toReadPage));
  }

  if (useCache && cacheable(pages)) {
    if (cache.size >= CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(hostname, { expiresAt: Date.now() + CACHE_TTL_MS, pages });
  }
  return pages;
}
