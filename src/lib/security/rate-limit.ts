import "server-only";

/**
 * Request throttling for the verification endpoint.
 *
 * The endpoint makes an outbound HTTP request on the caller's behalf, so it has
 * to be rate limited or it becomes someone else's request amplifier.
 *
 * Privacy
 * -------
 * A raw IP address is personal data, and this application has no reason to hold
 * one. The bucket key is
 *
 *     SHA-256( pepper || client identifier )
 *
 * truncated to 128 bits, held in memory only, and never logged or written to the
 * database. The pepper is a server-side secret (`RATE_LIMIT_PEPPER`); without it
 * the hash of a v4 address would be trivially reversible by enumeration, which
 * is the whole reason a plain hash is not enough.
 *
 * When no pepper is configured the module generates a random one per process.
 * That is correct for development and for a single instance; it means buckets
 * are not shared across a restart or across replicas, which is a availability
 * trade-off rather than a security one, and it is reported by `/api/health`.
 *
 * Scope
 * -----
 * A fixed-window counter in process memory. Deliberately not a distributed
 * limiter: this is a demonstration deployment, and an in-memory window is
 * honest about what it protects (one instance) rather than pretending to more.
 */

import { createHash, randomBytes } from "node:crypto";

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  /** Unix seconds at which the current window ends. */
  readonly resetAt: number;
  readonly retryAfterSeconds: number;
}

export interface RateLimitOptions {
  readonly limit: number;
  readonly windowMs: number;
}

export const VERIFY_RATE_LIMIT: RateLimitOptions = { limit: 20, windowMs: 60_000 };
export const SEARCH_RATE_LIMIT: RateLimitOptions = { limit: 60, windowMs: 60_000 };
/**
 * Reading a website through AnySearch costs up to five paid calls, so it has a
 * tighter allowance of its own. Use it with `rateLimitScope`, so it does not
 * share a bucket with the endpoint's own limit.
 */
export const SITE_READ_RATE_LIMIT: RateLimitOptions = { limit: 6, windowMs: 60_000 };

/**
 * A client identifier for a separately counted limit. Buckets are keyed on the
 * identifier alone, so two limits on the same client need distinct scopes.
 */
export function rateLimitScope(scope: string, clientIdentifierValue: string): string {
  return `${scope}\u0000${clientIdentifierValue}`;
}

/** Buckets are evicted once this many are held, oldest window first. */
const MAX_BUCKETS = 10_000;

interface Bucket {
  count: number;
  windowStart: number;
}

const buckets = new Map<string, Bucket>();

let pepper: string | null = null;
let pepperIsEphemeral = false;

function getPepper(): string {
  if (pepper) return pepper;

  const configured = process.env.RATE_LIMIT_PEPPER?.trim();
  if (configured && configured.length >= 16) {
    pepper = configured;
    pepperIsEphemeral = false;
  } else {
    pepper = randomBytes(32).toString("hex");
    pepperIsEphemeral = true;
  }
  return pepper;
}

/** Whether the pepper is a per-process random value rather than a configured secret. */
export function isPepperEphemeral(): boolean {
  getPepper();
  return pepperIsEphemeral;
}

/**
 * Derive a stable, non-reversible bucket key.
 *
 * Exported so tests can assert that the same input yields the same key and that
 * the key never contains the input.
 */
export function bucketKey(clientIdentifier: string): string {
  return createHash("sha256")
    .update(getPepper())
    .update("\0")
    .update(clientIdentifier)
    .digest("hex")
    .slice(0, 32);
}

/**
 * Best-effort client identifier from proxy headers.
 *
 * Returns a constant when nothing is available, which throttles all anonymous
 * traffic together rather than failing open.
 */
export function clientIdentifier(request: Request): string {
  const headers = request.headers;
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return headers.get("x-real-ip")?.trim() ?? headers.get("cf-connecting-ip")?.trim() ?? "unknown";
}

export function checkRateLimit(
  clientIdentifierValue: string,
  options: RateLimitOptions,
  now: number = Date.now(),
): RateLimitDecision {
  const key = bucketKey(clientIdentifierValue);
  const bucket = buckets.get(key);

  if (!bucket || now - bucket.windowStart >= options.windowMs) {
    evictIfCrowded(now, options.windowMs);
    buckets.set(key, { count: 1, windowStart: now });
    return {
      allowed: true,
      limit: options.limit,
      remaining: options.limit - 1,
      resetAt: Math.ceil((now + options.windowMs) / 1000),
      retryAfterSeconds: 0,
    };
  }

  bucket.count += 1;
  const resetAtMs = bucket.windowStart + options.windowMs;
  const allowed = bucket.count <= options.limit;

  return {
    allowed,
    limit: options.limit,
    remaining: Math.max(0, options.limit - bucket.count),
    resetAt: Math.ceil(resetAtMs / 1000),
    retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((resetAtMs - now) / 1000)),
  };
}

function evictIfCrowded(now: number, windowMs: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (now - bucket.windowStart >= windowMs) buckets.delete(key);
  }
  // Still full of live windows: drop the oldest half rather than grow forever.
  if (buckets.size >= MAX_BUCKETS) {
    const ordered = [...buckets.entries()].sort((a, b) => a[1].windowStart - b[1].windowStart);
    for (const [key] of ordered.slice(0, Math.floor(ordered.length / 2))) buckets.delete(key);
  }
}

/** Headers describing the decision, in the conventional form. */
export function rateLimitHeaders(decision: RateLimitDecision): Record<string, string> {
  const headers: Record<string, string> = {
    "RateLimit-Limit": String(decision.limit),
    "RateLimit-Remaining": String(decision.remaining),
    "RateLimit-Reset": String(decision.resetAt),
  };
  if (!decision.allowed) headers["Retry-After"] = String(decision.retryAfterSeconds);
  return headers;
}

/** Test seam: clear every bucket. */
export function resetRateLimits(): void {
  buckets.clear();
}
