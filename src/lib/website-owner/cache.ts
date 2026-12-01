/**
 * Each website's owner finding, kept for 24 hours.
 *
 * The finding for a website input depends on web search results, and those
 * differ from one run to the next. Keeping the finding means the same site
 * gives the same answer all day, and AnySearch is asked once per site per day
 * instead of on every check.
 *
 * Only a COMPLETED finding is kept: a check that AnySearch could not finish
 * (timeout, quota, rate limit, rejected key, not configured, switched off) is
 * not an answer about the site, so the next check tries again.
 *
 * The cache is in memory, per server process, like the rate limiter: it is not
 * shared between instances, and a restart empties it. It is deliberately not
 * written to the database, which stores no website (see README, Audit
 * privacy). It is tied to the RBI index it was computed against, so a rebuilt
 * index starts a fresh cache.
 */

import type { EntityIndex } from "../index/store";
import type { WebsiteOwnerFindings } from "./types";

export const VERDICT_TTL_MS = 24 * 60 * 60_000;
export const VERDICT_CACHE_MAX_ENTRIES = 1_000;

interface Entry {
  readonly expiresAt: number;
  readonly findings: WebsiteOwnerFindings;
}

const caches = new WeakMap<EntityIndex, Map<string, Entry>>();

function cacheFor(index: EntityIndex): Map<string, Entry> {
  let cache = caches.get(index);
  if (!cache) {
    cache = new Map();
    caches.set(index, cache);
  }
  return cache;
}

/** Whether a finding is an answer about the site, and so may be kept. */
export function isKeepable(findings: WebsiteOwnerFindings): boolean {
  return findings.status === "COMPLETED";
}

export function cachedOwner(index: EntityIndex, hostname: string, now: number = Date.now()): WebsiteOwnerFindings | null {
  const cache = cacheFor(index);
  const entry = cache.get(hostname);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    cache.delete(hostname);
    return null;
  }
  return entry.findings;
}

export function rememberOwner(
  index: EntityIndex,
  hostname: string,
  findings: WebsiteOwnerFindings,
  now: number = Date.now(),
): void {
  if (!isKeepable(findings)) return;
  const cache = cacheFor(index);
  cache.delete(hostname);
  if (cache.size >= VERDICT_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(hostname, { expiresAt: now + VERDICT_TTL_MS, findings });
}

/** Test seam. */
export function forgetOwners(index: EntityIndex): void {
  caches.delete(index);
}
