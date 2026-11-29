import { NextResponse } from "next/server";

import { extractHostname, InvalidInputError } from "@/lib/verify/input";
import {
  checkRateLimit,
  clientIdentifier,
  rateLimitHeaders,
  rateLimitScope,
  type RateLimitOptions,
} from "@/lib/security/rate-limit";
import { isAnySearchConfigured } from "@/lib/site-identity/anysearch";
import { checkSiteIdentity } from "@/lib/site-identity/run";
import type { SiteIdentityResponse, SiteIdentityResult } from "@/lib/site-identity/types";

/**
 * POST /api/site-identity
 *
 * Reads the lender's website through AnySearch and compares it with the RBI
 * record the verification matched: same CIN? same registered name?
 *
 * Called by the page after /api/verify has answered. A failure here must
 * change nothing about that answer, so every degradation is a 200: either
 * `available: false` with a sentence that is safe to show (not configured,
 * rate limited), or a result whose `status` says the check could not run.
 * The AnySearch key, and AnySearch's own error bodies, never leave the server.
 *
 * Each request costs at most three AnySearch calls. A tight rate limit and a
 * short cache keep that bounded.
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 2 * 1024;

const SITE_IDENTITY_RATE_LIMIT: RateLimitOptions = { limit: 6, windowMs: 60_000 };

const CACHE_TTL_MS = 30 * 60_000;
const CACHE_MAX_ENTRIES = 100;

/** `<source>:<row>`, as the index builds ids. */
const RECORD_ID = /^[a-z_]{1,40}:\d{1,7}$/;

const cache = new Map<string, { readonly expiresAt: number; readonly result: SiteIdentityResult }>();

function cached(key: string): SiteIdentityResult | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.result;
}

/**
 * A completed check, and an exhausted quota (asking again before it resets
 * only spends a request to be told so). A timeout, a rate limit or a network
 * error is transient and is never cached.
 */
function cacheable(result: SiteIdentityResult): boolean {
  return result.status === "COMPLETED" || result.status === "QUOTA_EXCEEDED";
}

function remember(key: string, result: SiteIdentityResult): void {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, result });
}

function respond(body: SiteIdentityResponse, headers: Record<string, string>): Response {
  return NextResponse.json(body, { status: 200, headers: { ...headers, "Cache-Control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  const decision = checkRateLimit(rateLimitScope("site-identity", clientIdentifier(request)), SITE_IDENTITY_RATE_LIMIT);
  const headers = rateLimitHeaders(decision);

  if (!decision.allowed) {
    return respond(
      {
        available: false,
        reason: `Too many website checks from this connection. Try again in ${decision.retryAfterSeconds} seconds.`,
      },
      headers,
    );
  }

  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "Request body is too large." }, { status: 413, headers });
    }
    body = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400, headers });
  }

  const source = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const rawDomain = typeof source.domain === "string" ? source.domain : "";
  const recordId = typeof source.recordId === "string" && RECORD_ID.test(source.recordId) ? source.recordId : null;
  const discovered = source.discovered === true;

  if (rawDomain.length === 0 || rawDomain.length > 300) {
    return NextResponse.json({ error: "A domain is required." }, { status: 400, headers });
  }

  let hostname: string | null;
  try {
    hostname = extractHostname(rawDomain);
  } catch (error) {
    if (error instanceof InvalidInputError) {
      return NextResponse.json({ error: error.message }, { status: 400, headers });
    }
    throw error;
  }
  if (!hostname) {
    return NextResponse.json(
      { error: `"${rawDomain}" is not a website address this service can read.` },
      { status: 400, headers },
    );
  }

  if (!isAnySearchConfigured()) {
    return respond(
      {
        available: false,
        reason: "The website check is not set up on this deployment, so only the checks above were run.",
      },
      headers,
    );
  }

  const key = `${hostname}|${recordId ?? ""}|${discovered ? "d" : "u"}`;
  const hit = cached(key);
  if (hit) return respond({ available: true, siteIdentity: hit }, headers);

  try {
    const siteIdentity = await checkSiteIdentity({ hostname, recordId, discovered });
    if (cacheable(siteIdentity)) remember(key, siteIdentity);
    return respond({ available: true, siteIdentity }, headers);
  } catch (error) {
    // Only the reference index can throw here; the AnySearch client never does.
    console.error("website check failed:", error instanceof Error ? error.message : "unknown error");
    return respond(
      { available: false, reason: "The website check could not be completed. The checks above are unaffected." },
      headers,
    );
  }
}
