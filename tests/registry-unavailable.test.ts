/**
 * Fail to GRAY, never to GREEN.
 *
 * When the compiled RBI index cannot be read, the engine must return an
 * explicit GRAY "NOT VERIFIED" result — not an error, not a verdict reached
 * against an empty registry, and never GREEN — and it must not hand the case
 * on to the AI investigation.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { investigationTrigger } from "../src/lib/investigate/trigger.ts";
import { isEntityIndexBuilt, resetEntityIndexCache } from "../src/lib/index/store.ts";
import { verify } from "../src/lib/verify/engine.ts";
import { resolveHeadline } from "../src/lib/verify/headline.ts";
import { parseVerificationRequest } from "../src/lib/verify/input.ts";
import { REGISTRY_UNAVAILABLE_SHORT } from "../src/lib/verify/unavailable.ts";

const CASES = {
  "a registered NBFC by name": { companyName: "Bajaj Finance Limited" },
  "a CIN": { cin: "L65910MH1987PLC042961" },
  "a website and an e-mail": { website: "https://www.bajajfinserv.in", email: "x@bajajfinserv.in" },
  "a name with loan terms": {
    companyName: "Bajaj Finance Limited",
    loanTerms: { loanAmount: 100000, tenureMonths: 12, upfrontPayment: 5000 },
  },
} as const;

describe("when the RBI reference data cannot be read", () => {
  const originalCwd = process.cwd();
  let emptyRoot: string;

  before(() => {
    emptyRoot = mkdtempSync(path.join(tmpdir(), "lenderlens-no-index-"));
    process.chdir(emptyRoot);
    resetEntityIndexCache();
    assert.equal(isEntityIndexBuilt(), false, "precondition: no index in the working directory");
  });

  after(() => {
    process.chdir(originalCwd);
    resetEntityIndexCache();
    rmSync(emptyRoot, { recursive: true, force: true });
  });

  for (const [label, request] of Object.entries(CASES)) {
    it(`returns GRAY / NOT VERIFIED for ${label}, never GREEN`, async () => {
      const result = await verify(parseVerificationRequest(request), { skipWebsiteCheck: true });

      assert.equal(result.verdict, "gray");
      assert.notEqual(result.verdict, "green");
      assert.equal(result.verdictShort, REGISTRY_UNAVAILABLE_SHORT);
      assert.ok(result.registryUnavailableReason, "the internal cause is recorded");
      assert.match(result.summary, /could not read/i);

      // Not "absent from the RBI lists": nothing was looked up at all.
      assert.equal(result.regulatory.status, "not_verified");
      assert.equal(result.regulatory.primary, null);
      assert.equal(result.signals.length, 0, "no signal is invented from a lookup that never ran");
      assert.ok(result.matrix.every((row) => row.status === "Not checked"));
      assert.equal(result.model.candidatesScored, 0);
      assert.equal(result.query.loanTermsProvided, "loanTerms" in request);

      // The user is never told this lender is safe.
      const headline = resolveHeadline(result, null);
      assert.notEqual(headline.tone, "green");

      // And the AI investigation is not started against records it cannot read.
      assert.equal(investigationTrigger(result).investigate, false);
    });
  }
});

describe("once the RBI reference data is readable again", () => {
  it("verifies normally (the unavailable path is not sticky)", { skip: !isEntityIndexBuilt() }, async () => {
    resetEntityIndexCache();
    const result = await verify(parseVerificationRequest(CASES["a CIN"]), { skipWebsiteCheck: true });
    assert.equal(result.registryUnavailableReason, undefined);
    assert.equal(result.regulatory.status, "verified");
  });
});
