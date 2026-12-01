import { after, NextResponse } from "next/server";

import {
  checkRateLimit,
  clientIdentifier,
  rateLimitHeaders,
  rateLimitScope,
  SITE_READ_RATE_LIMIT,
  VERIFY_RATE_LIMIT,
} from "@/lib/security/rate-limit";
import { ownerQueries } from "@/lib/website-owner/evidence";
import { gatherOwnerEvidence } from "@/lib/website-owner/read";
import { recordVerification } from "@/lib/audit/record";
import { verify, VerificationUnavailableError } from "@/lib/verify/engine";
import {
  DISCLOSURE_KEYS,
  InvalidInputError,
  parseVerificationRequest,
  type DisclosureKey,
  type LoanTermsInput,
  type VerificationRequest,
} from "@/lib/verify/input";

/**
 * POST /api/verify
 *
 * Runs the full verification pipeline and returns a VerificationResult.
 *
 * Server-only by construction. The DATABASE_URL credential never leaves this
 * process, the compiled RBI index is never sent to the browser, and the
 * outbound request to the lender's site is made from here — which is also why
 * the endpoint is rate limited.
 *
 * A raw stack trace is never returned. Configuration problems answer 503 with
 * an actionable message; anything unexpected answers 500 with a generic one and
 * is logged server-side.
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
/**
 * A website input may search for and read the site, and its owner's official
 * site, through AnySearch: all done within 55 s of the start (see engine.ts).
 */
export const maxDuration = 60;

const MAX_BODY_BYTES = 16 * 1024;

export async function POST(request: Request): Promise<Response> {
  const decision = checkRateLimit(clientIdentifier(request), VERIFY_RATE_LIMIT);
  if (!decision.allowed) {
    return NextResponse.json(
      {
        error:
          `Too many checks from this connection. Try again in ${decision.retryAfterSeconds} seconds.`,
      },
      { status: 429, headers: rateLimitHeaders(decision) },
    );
  }

  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
    }
    body = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  return handle(body, rateLimitHeaders(decision), clientIdentifier(request));
}

/** GET /api/verify?q=... — the same check, convenient for links and testing. */
export async function GET(request: Request): Promise<Response> {
  const decision = checkRateLimit(clientIdentifier(request), VERIFY_RATE_LIMIT);
  if (!decision.allowed) {
    return NextResponse.json(
      { error: `Too many checks. Try again in ${decision.retryAfterSeconds} seconds.` },
      { status: 429, headers: rateLimitHeaders(decision) },
    );
  }

  const params = new URL(request.url).searchParams;
  return handle(
    {
      query: params.get("q") ?? undefined,
      companyName: params.get("name") ?? undefined,
      cin: params.get("cin") ?? undefined,
      website: params.get("website") ?? undefined,
      email: params.get("email") ?? undefined,
      skipWebsiteCheck: params.get("skipWebsiteCheck") === "true",
    },
    rateLimitHeaders(decision),
    clientIdentifier(request),
  );
}

async function handle(body: unknown, headers: Record<string, string>, client: string): Promise<Response> {
  const fields = readRequestFields(body);

  let parsed;
  try {
    parsed = parseVerificationRequest(fields.request);
  } catch (error) {
    if (error instanceof InvalidInputError) {
      return NextResponse.json({ error: error.message }, { status: 400, headers });
    }
    throw error;
  }

  try {
    // For a website input the engine may read the site through AnySearch.
    // That has its own, tighter allowance; over it, the read is not made and
    // the result is NOT VERIFIED rather than an error.
    const result = await verify(parsed, {
      skipWebsiteCheck: fields.skipWebsiteCheck,
      // A site's owner finding is reused for 24 hours; a cached one costs no AnySearch call.
      cacheWebsiteOwner: true,
      readSite: async (hostname, domain, deadline) => {
        const allowance = checkRateLimit(rateLimitScope("site-read", client), SITE_READ_RATE_LIMIT);
        if (!allowance.allowed) {
          return {
            searches: ownerQueries(domain).map((query) => ({ query, ok: false, failure: "RATE_LIMITED", hits: [] })),
            pages: [{ url: `https://${hostname}/`, ok: false, title: null, text: "", failure: "RATE_LIMITED" }],
          };
        }
        return gatherOwnerEvidence(hostname, domain, { deadline });
      },
    });

    // The audit write runs after the response has been sent, so it never
    // delays or fails a verification. `after` keeps the function alive until
    // it finishes; a bare un-awaited promise could be frozen mid-write on a
    // serverless platform and the row silently lost. recordVerification
    // swallows its own errors.
    after(() => recordVerification(result));

    return NextResponse.json(result, {
      headers: { ...headers, "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof VerificationUnavailableError) {
      return NextResponse.json({ error: error.message }, { status: 503, headers });
    }

    console.error("verification failed", error);
    return NextResponse.json(
      { error: "The verification could not be completed. Please try again." },
      { status: 500, headers },
    );
  }
}

/**
 * Read only the fields we know about, ignoring anything else in the body. An
 * unexpected key is dropped rather than rejected, so a newer client talking to
 * an older deployment degrades instead of failing.
 */
function readRequestFields(body: unknown): {
  request: VerificationRequest;
  skipWebsiteCheck: boolean;
} {
  if (typeof body !== "object" || body === null) {
    return { request: {}, skipWebsiteCheck: false };
  }

  const source = body as Record<string, unknown>;
  const text = (key: string): string | undefined =>
    typeof source[key] === "string" ? source[key] : undefined;

  return {
    request: {
      query: text("query"),
      companyName: text("companyName"),
      cin: text("cin"),
      website: text("website"),
      email: text("email"),
      loanTerms: readLoanTerms(source.loanTerms),
      disclosures: readDisclosures(source.disclosures),
      disclosuresAnswered: source.disclosuresAnswered === true,
    },
    skipWebsiteCheck: source.skipWebsiteCheck === true,
  };
}

const LOAN_TERM_KEYS: readonly (keyof LoanTermsInput)[] = [
  "loanAmount",
  "interestRatePercent",
  "aprPercent",
  "processingFee",
  "upfrontPayment",
  "totalRepayment",
  "tenureMonths",
  "lateFee",
  "prepaymentCharge",
  "collateralDemanded",
  "otherTerms",
];

function readLoanTerms(value: unknown): Partial<Record<keyof LoanTermsInput, unknown>> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const source = value as Record<string, unknown>;
  const picked: Partial<Record<keyof LoanTermsInput, unknown>> = {};
  for (const key of LOAN_TERM_KEYS) {
    if (source[key] !== undefined) picked[key] = source[key];
  }
  return picked;
}

function readDisclosures(value: unknown): Partial<Record<DisclosureKey, unknown>> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const source = value as Record<string, unknown>;
  const picked: Partial<Record<DisclosureKey, unknown>> = {};
  for (const key of DISCLOSURE_KEYS) {
    if (source[key] !== undefined) picked[key] = source[key];
  }
  return picked;
}
