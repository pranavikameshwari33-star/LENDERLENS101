/**
 * The website check end to end, with AnySearch faked.
 *
 * No test here makes a network call: every AnySearch answer is a fixture
 * passed in place of `fetch` or of the extract function. The RBI side is the
 * real compiled index, so the record, CIN and name being compared are the
 * real ones.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { isEntityIndexBuilt } from "../src/lib/index/store.ts";
import { ANYSEARCH_EXTRACT_URL, extractPage, type ExtractResult } from "../src/lib/site-identity/anysearch.ts";
import { checkSiteIdentity } from "../src/lib/site-identity/run.ts";
import { siteIdentityTrigger } from "../src/lib/site-identity/trigger.ts";
import { resolveHeadline } from "../src/lib/verify/headline.ts";
import { verify } from "../src/lib/verify/engine.ts";
import { parseVerificationRequest } from "../src/lib/verify/input.ts";

const KEY = "test-anysearch-key-not-real";
const BAJAJ_CIN = "L65910MH1987PLC042961";
const RNVP_CIN = "U74120UP2016PTC076004";
const UNKNOWN_CIN = "U74999KA2020PTC999999";

// ---------------------------------------------------------------------------
// The AnySearch client
// ---------------------------------------------------------------------------

interface Captured {
  url: string;
  init: RequestInit;
}

function fakeFetch(respond: (captured: Captured) => Response | Promise<Response>) {
  const calls: Captured[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const captured = { url: String(input), init: init ?? {} };
    calls.push(captured);
    return respond(captured);
  }) as typeof fetch;
  return { impl, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("the AnySearch client", () => {
  it("sends exactly the documented request, with the key only in the Authorization header", async () => {
    const { impl, calls } = fakeFetch(() =>
      json({ code: 0, message: "success", data: { url: "https://example.com/", title: "Example", content: "Hello" } }),
    );
    const result = await extractPage("https://example.com/", { fetchImpl: impl, apiKey: KEY });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, ANYSEARCH_EXTRACT_URL);
    assert.equal(calls[0].url, "https://api.anysearch.com/v1/extract");
    assert.equal(calls[0].init.method, "POST");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${KEY}`);
    assert.equal(headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { url: "https://example.com/" }, "no other field is sent");

    assert.deepEqual(result, { ok: true, url: "https://example.com/", title: "Example", content: "Hello" });
    assert.ok(!JSON.stringify(result).includes(KEY), "the key never appears in a result");
  });

  it("makes no request at all without a key", async () => {
    const { impl, calls } = fakeFetch(() => json({}));
    const result = await extractPage("https://example.com/", { fetchImpl: impl, apiKey: null });
    assert.equal(calls.length, 0);
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.failure, "NOT_CONFIGURED");
  });

  const STATUSES: [number, string][] = [
    [400, "EXTRACT_FAILED"],
    [401, "KEY_REJECTED"],
    [402, "QUOTA_EXCEEDED"],
    [403, "KEY_REJECTED"],
    [422, "EXTRACT_FAILED"],
    [429, "RATE_LIMITED"],
    [500, "REQUEST_FAILED"],
    [503, "REQUEST_FAILED"],
    [504, "TIMEOUT"],
  ];
  for (const [status, failure] of STATUSES) {
    it(`maps HTTP ${status} to ${failure}, keeping only the status and request id`, async () => {
      const { impl } = fakeFetch(() =>
        json({ code: status, message: "error", error_code: "x" }, status, { "x-request-id": "req-123" }),
      );
      const result = await extractPage("https://example.com/", { fetchImpl: impl, apiKey: KEY });
      assert.deepEqual(result, { ok: false, url: "https://example.com/", failure, httpStatus: status, requestId: "req-123" });
    });
  }

  it("never reads a 402 body, which can carry generated credentials", async () => {
    const secret = "generated-password-and-api-key-from-anysearch";
    let bodyRead = false;
    const body = new ReadableStream({
      pull(controller) {
        bodyRead = true;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ code: 402, message: secret })));
        controller.close();
      },
    }, { highWaterMark: 0 }); // pull only when someone actually reads
    const { impl } = fakeFetch(() => new Response(body, { status: 402 }));
    const logged: unknown[] = [];
    const original = { error: console.error, warn: console.warn, log: console.log };
    console.error = console.warn = console.log = (...args: unknown[]) => void logged.push(...args);
    try {
      const result = await extractPage("https://example.com/", { fetchImpl: impl, apiKey: KEY });
      assert.equal(!result.ok && result.failure, "QUOTA_EXCEEDED");
      assert.ok(!JSON.stringify(result).includes(secret));
    } finally {
      Object.assign(console, original);
    }
    assert.equal(bodyRead, false, "the body stream was discarded unread");
    assert.ok(!JSON.stringify(logged).includes(secret), "nothing from the body was logged");
  });

  it("gives up after its own timeout", async () => {
    const impl = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      })) as typeof fetch;
    const started = Date.now();
    // AbortSignal.timeout's timer does not keep the process alive on its own
    // (a real fetch would); hold the event loop open for this one test.
    const keepAlive = setInterval(() => undefined, 1_000);
    const result = await extractPage("https://example.com/", { fetchImpl: impl, apiKey: KEY, timeoutMs: 50 }).finally(
      () => clearInterval(keepAlive),
    );
    assert.equal(!result.ok && result.failure, "TIMEOUT");
    assert.ok(Date.now() - started < 2_000);
  });

  it("reads a network error, a non-zero code and an unreadable answer as a failed request", async () => {
    const network = fakeFetch(() => Promise.reject(new TypeError("fetch failed")));
    const nonZero = fakeFetch(() => json({ code: 1, message: "no", data: null }));
    const garbage = fakeFetch(() => new Response("<html>not json</html>", { status: 200 }));
    for (const { impl } of [network, nonZero, garbage]) {
      const result = await extractPage("https://example.com/", { fetchImpl: impl, apiKey: KEY });
      assert.equal(!result.ok && result.failure, "REQUEST_FAILED");
    }
  });
});

// ---------------------------------------------------------------------------
// Reading a site
// ---------------------------------------------------------------------------

/** A fake AnySearch: page URL -> content, or a failure for anything else. */
function fakeSite(pages: Record<string, string>, failure: Exclude<ExtractResult, { ok: true }>["failure"] = "EXTRACT_FAILED") {
  const calls: string[] = [];
  const extract = async (url: string): Promise<ExtractResult> => {
    calls.push(url);
    const content = pages[url];
    return content === undefined
      ? { ok: false, url, failure, httpStatus: null, requestId: null }
      : { ok: true, url, title: null, content };
  };
  return { extract, calls };
}

describe("reading the lender's website", { skip: !isEntityIndexBuilt() }, () => {
  it("compares against the record the SERVER holds for the id, and stops when the home page confirms", async () => {
    const site = fakeSite({ "https://bajajfinserv.in/": `Bajaj Finance Limited · CIN: ${BAJAJ_CIN} · [Contact](/contact)` });
    const result = await checkSiteIdentity(
      { hostname: "bajajfinserv.in", recordId: "registered_nbfc:931", discovered: true },
      { extract: site.extract },
    );
    assert.equal(result.record?.name, "Bajaj Finance Limited");
    assert.equal(result.record?.cin, BAJAJ_CIN);
    assert.equal(result.outcome, "confirms");
    assert.equal(result.showsRecordName, true);
    assert.deepEqual(site.calls, ["https://bajajfinserv.in/"], "no further page was spent");
  });

  it("reads at most two further pages, chosen from the home page's own links on the same site", async () => {
    const site = fakeSite({
      "https://bajajfinserv.in/":
        "[Blog](/blog) [Grievance](/grievance) [Contact us](/contact-us) [About](/about) [Elsewhere](https://elsewhere.example/contact)",
      "https://bajajfinserv.in/grievance": "Grievance officer",
      "https://bajajfinserv.in/contact-us": `Registered office · CIN ${BAJAJ_CIN}`,
    });
    const result = await checkSiteIdentity(
      { hostname: "bajajfinserv.in", recordId: "registered_nbfc:931", discovered: true },
      { extract: site.extract },
    );
    assert.deepEqual(site.calls, [
      "https://bajajfinserv.in/",
      "https://bajajfinserv.in/grievance",
      "https://bajajfinserv.in/contact-us",
    ]);
    assert.equal(result.outcome, "confirms");
  });

  it("treats an unknown record id as no record, rather than trusting the browser", async () => {
    const site = fakeSite({ "https://example.in/": `CIN ${BAJAJ_CIN}` });
    const result = await checkSiteIdentity({ hostname: "example.in", recordId: "registered_nbfc:9999999", discovered: false }, site);
    assert.equal(result.record, null);
    assert.equal(result.outcome, "other_rbi_record", "Bajaj's CIN on a site not matched to Bajaj is a caution");
    assert.equal(result.caution, true);
  });

  it("does not caution when the CIN's own RBI record lists this domain", async () => {
    const site = fakeSite({ "https://i2ifunding.com/": `RNVP Technology Private Limited CIN: ${RNVP_CIN}` });
    const result = await checkSiteIdentity({ hostname: "i2ifunding.com", recordId: null, discovered: false }, site);
    assert.equal(result.outcome, "record_lists_this_site");
    assert.equal(result.caution, false);
  });
});

// ---------------------------------------------------------------------------
// The rule, end to end: verify -> trigger -> website check -> banner
// ---------------------------------------------------------------------------

async function endToEnd(request: Parameters<typeof parseVerificationRequest>[0], homeContent: string | null, failure?: Exclude<ExtractResult, { ok: true }>["failure"]) {
  const result = await verify(parseVerificationRequest(request), { skipWebsiteCheck: true });
  const trigger = siteIdentityTrigger(result);
  assert.equal(trigger.check, true, "the website check runs for this case");
  const home = `https://${trigger.hostname}/`;
  const site = fakeSite(homeContent === null ? {} : { [home]: homeContent }, failure);
  const siteIdentity = await checkSiteIdentity(
    { hostname: trigger.hostname!, recordId: trigger.recordId, discovered: trigger.discovered },
    { extract: site.extract },
  );
  return { result, trigger, siteIdentity, banner: resolveHeadline(result, siteIdentity), before: resolveHeadline(result, null) };
}

describe("what the website check may do to a verdict", { skip: !isEntityIndexBuilt() }, () => {
  it("GREEN (by CIN) + the site shows that CIN: confirmed, still GREEN", async () => {
    const run = await endToEnd({ cin: BAJAJ_CIN }, `Bajaj Finance Limited | CIN ${BAJAJ_CIN}`);
    assert.equal(run.result.verdict, "green");
    assert.equal(run.trigger.hostname, "bajajfinserv.in", "the RBI-recorded contact domain was read");
    assert.equal(run.siteIdentity.outcome, "confirms");
    assert.equal(run.banner.tone, "green");
    assert.equal(run.banner.short, "LOW RISK");
  });

  it("GREEN + the site shows a different registered company's CIN: lowered to CAUTION", async () => {
    const run = await endToEnd({ cin: BAJAJ_CIN }, `CIN ${RNVP_CIN}`);
    assert.equal(run.siteIdentity.outcome, "contradicts");
    assert.equal(run.banner.tone, "amber");
    assert.equal(run.banner.short, "CAUTION");
    assert.match(run.banner.detail, /RNVP Technology Private Limited/);
  });

  it("GREEN + the site shows a CIN no RBI record carries: lowered to CAUTION", async () => {
    const run = await endToEnd({ cin: BAJAJ_CIN }, `CIN ${UNKNOWN_CIN}`);
    assert.equal(run.siteIdentity.outcome, "contradicts");
    assert.equal(run.banner.tone, "amber");
  });

  it('AMBER ("Bajaj Finance", a name only) + the site shows the right CIN: still AMBER, never GREEN', async () => {
    const run = await endToEnd({ companyName: "Bajaj Finance" }, `CIN ${BAJAJ_CIN}`);
    assert.equal(run.result.verdict, "amber");
    assert.equal(run.siteIdentity.outcome, "confirms");
    assert.equal(run.banner.tone, "amber");
    assert.deepEqual(run.banner, run.before);
  });

  it("GRAY (an unknown site) + a CIN in no RBI record: an unverified claim, banner unchanged", async () => {
    const run = await endToEnd({ website: "quick-loan-offers.in" }, `CIN ${UNKNOWN_CIN}`);
    assert.equal(run.result.verdict, "gray");
    assert.equal(run.siteIdentity.outcome, "unverified_claim");
    assert.equal(run.siteIdentity.caution, false);
    assert.deepEqual(run.banner, run.before);
    assert.equal(run.banner.short, "HIGH RISK");
  });

  it("GRAY + a registered company's CIN: a caution, banner still HIGH RISK", async () => {
    const run = await endToEnd({ website: "quick-loan-offers.in" }, `We are Bajaj Finance Limited, CIN ${BAJAJ_CIN}`);
    assert.equal(run.siteIdentity.outcome, "other_rbi_record");
    assert.equal(run.siteIdentity.caution, true);
    assert.equal(run.banner.short, "HIGH RISK");
  });

  for (const failure of ["TIMEOUT", "QUOTA_EXCEEDED", "KEY_REJECTED", "RATE_LIMITED", "REQUEST_FAILED"] as const) {
    it(`GREEN + AnySearch ${failure}: the verdict is unchanged`, async () => {
      const run = await endToEnd({ cin: BAJAJ_CIN }, null, failure);
      assert.equal(run.siteIdentity.status, failure);
      assert.equal(run.siteIdentity.outcome, "not_run");
      assert.deepEqual(run.banner, run.before);
      assert.equal(run.banner.short, "LOW RISK");
    });
  }
});

// ---------------------------------------------------------------------------
// Where the key can and cannot go
// ---------------------------------------------------------------------------

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(full) : /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

describe("the AnySearch key", () => {
  const files = sourceFiles("src");

  it("is never a NEXT_PUBLIC_ variable", () => {
    for (const file of [...files, ".env.example", "next.config.ts"]) {
      assert.ok(!/NEXT_PUBLIC_ANYSEARCH/.test(fs.readFileSync(file, "utf8")), file);
    }
  });

  it("is read only in a server-only module", () => {
    const readers = files.filter((file) => fs.readFileSync(file, "utf8").includes("process.env.ANYSEARCH_API_KEY"));
    assert.deepEqual(readers.map((file) => file.replace(/\\/g, "/")), ["src/lib/site-identity/anysearch.ts"]);
    assert.match(fs.readFileSync(readers[0], "utf8"), /^import "server-only";/);
  });

  it("is not reachable from a client component", () => {
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      if (!source.startsWith('"use client"')) continue;
      assert.ok(!/site-identity\/(anysearch|run)/.test(source), `${file} must not import the AnySearch client`);
    }
  });

  it("contains no hard-coded domain or company in the check itself", () => {
    for (const file of files.filter((file) => file.replace(/\\/g, "/").includes("src/lib/site-identity/"))) {
      const code = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      assert.ok(!/bajaj|i2ifunding|rnvp/i.test(code), `${file} must not special-case a lender`);
    }
  });
});
