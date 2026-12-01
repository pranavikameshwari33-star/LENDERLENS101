import "server-only";

/**
 * AnySearch, used for two things: fetching the text of a page (extract), and,
 * for a website input, a web search for who owns the site (search, below).
 *
 *   POST https://api.anysearch.com/v1/extract
 *   Authorization: Bearer <ANYSEARCH_API_KEY>
 *   { "url": "<public http(s) URL>" }
 *   200 -> { code: 0, data: { url, title, content } }
 *
 * The key is read here, in a module the `server-only` package keeps out of the
 * client bundle, and there is deliberately no NEXT_PUBLIC_ variant.
 *
 * An error answer's BODY is never read, parsed or logged. AnySearch documents
 * that a 402 body can carry generated credentials; only the status code and
 * the X-Request-ID header are kept. Every failure becomes a status, never an
 * exception, so a caller cannot forget to handle one.
 */

import type { SiteIdentityFailure } from "./types";

export const ANYSEARCH_EXTRACT_URL = "https://api.anysearch.com/v1/extract";

/** Per call. AnySearch itself gives up after 30 s; LenderLens waits less. */
export const EXTRACT_TIMEOUT_MS = 10_000;

/** A page longer than this is cut. AnySearch already caps content at 50,000 characters. */
const MAX_CONTENT_CHARS = 60_000;

export type ExtractFailure = SiteIdentityFailure;

export type ExtractResult =
  | { readonly ok: true; readonly url: string; readonly title: string | null; readonly content: string }
  | {
      readonly ok: false;
      readonly url: string;
      readonly failure: ExtractFailure;
      readonly httpStatus: number | null;
      readonly requestId: string | null;
    };

export interface ExtractOptions {
  /** Injected in tests. Defaults to the global fetch. */
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  /** Overrides the environment. Tests only. */
  readonly apiKey?: string | null;
}

export function anySearchKey(): string | null {
  const key = process.env.ANYSEARCH_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

export function isAnySearchConfigured(): boolean {
  return anySearchKey() !== null;
}

/** HTTP status -> what it means for this check. */
export function failureForStatus(status: number): ExtractFailure {
  switch (status) {
    case 400:
    case 422:
      return "EXTRACT_FAILED";
    case 401:
    case 403:
      return "KEY_REJECTED";
    case 402:
      return "QUOTA_EXCEEDED";
    case 408:
    case 504:
      return "TIMEOUT";
    case 429:
      return "RATE_LIMITED";
    default:
      return "REQUEST_FAILED";
  }
}

export async function extractPage(url: string, options: ExtractOptions = {}): Promise<ExtractResult> {
  const key = options.apiKey === undefined ? anySearchKey() : options.apiKey;
  const failed = (failure: ExtractFailure, httpStatus: number | null = null, requestId: string | null = null) =>
    ({ ok: false, url, failure, httpStatus, requestId }) as const;

  if (!key) return failed("NOT_CONFIGURED");

  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? EXTRACT_TIMEOUT_MS;

  let response: Response;
  try {
    response = await doFetch(ANYSEARCH_EXTRACT_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return failed(name === "TimeoutError" || name === "AbortError" ? "TIMEOUT" : "REQUEST_FAILED");
  }

  const requestId = response.headers.get("x-request-id");

  if (!response.ok) {
    // Discard the body unread: it may hold credentials (402).
    await response.body?.cancel().catch(() => undefined);
    return failed(failureForStatus(response.status), response.status, requestId);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return failed(name === "TimeoutError" || name === "AbortError" ? "TIMEOUT" : "REQUEST_FAILED", response.status, requestId);
  }

  const envelope = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const data = (typeof envelope.data === "object" && envelope.data !== null ? envelope.data : null) as
    | Record<string, unknown>
    | null;

  if (envelope.code !== 0 || !data || typeof data.content !== "string") {
    return failed("REQUEST_FAILED", response.status, requestId);
  }

  const title = typeof data.title === "string" && data.title.trim().length > 0 ? data.title.trim().slice(0, 200) : null;
  return { ok: true, url, title, content: data.content.slice(0, MAX_CONTENT_CHARS) };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/**
 *   POST https://api.anysearch.com/v1/search
 *   Authorization: Bearer <ANYSEARCH_API_KEY>
 *   { "query": "...", "max_results": 1..10, "language": "en" }
 *   200 -> { code: 0, data: { results: [{ title, url, snippet?, content? }], metadata } }
 *
 * Errors as for extract, plus 415 (content type) and 502 (upstream). The same
 * rule applies: an error body (402 may carry credentials) is never read.
 */
export const ANYSEARCH_SEARCH_URL = "https://api.anysearch.com/v1/search";

/** AnySearch's own maximum. */
export const SEARCH_MAX_RESULTS = 10;

export interface SearchHit {
  readonly url: string;
  readonly title: string | null;
  readonly snippet: string;
  readonly content: string;
}

export type SearchResult =
  | { readonly ok: true; readonly query: string; readonly hits: readonly SearchHit[] }
  | {
      readonly ok: false;
      readonly query: string;
      readonly failure: ExtractFailure;
      readonly httpStatus: number | null;
      readonly requestId: string | null;
    };

/** A search has no page to fail on: a refused request is LenderLens's own failure. */
function searchFailureForStatus(status: number): ExtractFailure {
  const failure = failureForStatus(status);
  return failure === "EXTRACT_FAILED" ? "REQUEST_FAILED" : failure;
}

/** Hit text is short (a snippet); anything longer is cut. */
const MAX_HIT_CHARS = 2_000;

function hitString(value: unknown, max = MAX_HIT_CHARS): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export async function searchWeb(query: string, options: ExtractOptions = {}): Promise<SearchResult> {
  const key = options.apiKey === undefined ? anySearchKey() : options.apiKey;
  const failed = (failure: ExtractFailure, httpStatus: number | null = null, requestId: string | null = null) =>
    ({ ok: false, query, failure, httpStatus, requestId }) as const;

  if (!key) return failed("NOT_CONFIGURED");

  const doFetch = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(ANYSEARCH_SEARCH_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, max_results: SEARCH_MAX_RESULTS, language: "en" }),
      signal: AbortSignal.timeout(options.timeoutMs ?? EXTRACT_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return failed(name === "TimeoutError" || name === "AbortError" ? "TIMEOUT" : "REQUEST_FAILED");
  }

  const requestId = response.headers.get("x-request-id");
  if (!response.ok) {
    // Discard the body unread: it may hold credentials (402).
    await response.body?.cancel().catch(() => undefined);
    return failed(searchFailureForStatus(response.status), response.status, requestId);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return failed(name === "TimeoutError" || name === "AbortError" ? "TIMEOUT" : "REQUEST_FAILED", response.status, requestId);
  }

  const envelope = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const data = (typeof envelope.data === "object" && envelope.data !== null ? envelope.data : null) as
    | Record<string, unknown>
    | null;
  if (envelope.code !== 0 || !data || !Array.isArray(data.results)) {
    return failed("REQUEST_FAILED", response.status, requestId);
  }

  const hits: SearchHit[] = [];
  for (const item of data.results.slice(0, SEARCH_MAX_RESULTS)) {
    if (typeof item !== "object" || item === null) continue;
    const hit = item as Record<string, unknown>;
    const url = hitString(hit.url, 2_048);
    if (!/^https?:\/\//i.test(url)) continue;
    const title = hitString(hit.title, 200).trim();
    hits.push({ url, title: title.length > 0 ? title : null, snippet: hitString(hit.snippet), content: hitString(hit.content) });
  }
  return { ok: true, query, hits };
}
