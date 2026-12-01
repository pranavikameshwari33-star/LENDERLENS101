/**
 * Only an identifier can produce GREEN — end to end, against the real index.
 *
 * A record reached by name (exact, or accepted by the model or the similarity
 * fallback) is capped at AMBER; a CIN is GREEN; a typo that resolves to
 * nothing is GRAY. And no rejected near-miss candidate ever leaves the API.
 *
 * The model-off cases run in a temporary directory holding only a copy of the
 * entity index, so the model genuinely cannot load. Nothing in the project is
 * moved or modified.
 */
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { INDEX_FILE_PATH, isEntityIndexBuilt, resetEntityIndexCache } from "../src/lib/index/store.ts";
import { isModelBuilt, resetModelCache } from "../src/lib/ml/model.ts";
import { verify } from "../src/lib/verify/engine.ts";
import { parseVerificationRequest } from "../src/lib/verify/input.ts";
import type { VerificationResult } from "../src/lib/verify/types.ts";

const PROJECT_ROOT = process.cwd();

const check = (request: Parameters<typeof parseVerificationRequest>[0]) =>
  verify(parseVerificationRequest(request), { skipWebsiteCheck: true });

function everyReturnedMatch(result: VerificationResult) {
  const r = result.regulatory;
  return [...r.registered, ...r.cancelled, ...r.cancellationRecords, ...r.banks];
}

function assertNoNearMisses(result: VerificationResult): void {
  for (const match of everyReturnedMatch(result)) {
    assert.ok(
      match.acceptedByModel,
      `rejected near-miss leaked into the response: ${match.entity.name} (${match.matchProbability})`,
    );
  }
  if (!result.regulatory.primary) {
    assert.equal(result.model.bestEntityName, null, "no candidate name when nothing was accepted");
  }
}

function suite(label: string, modelOn: boolean): void {
  describe(`${label}`, { skip: !isEntityIndexBuilt() || (modelOn && !isModelBuilt()) }, () => {
    let sandbox: string | null = null;

    before(() => {
      if (!modelOn) {
        sandbox = mkdtempSync(path.join(tmpdir(), "lenderlens-no-model-"));
        mkdirSync(path.join(sandbox, path.dirname(INDEX_FILE_PATH)), { recursive: true });
        copyFileSync(path.join(PROJECT_ROOT, INDEX_FILE_PATH), path.join(sandbox, INDEX_FILE_PATH));
        process.chdir(sandbox);
      }
      resetEntityIndexCache();
      resetModelCache();
    });

    after(() => {
      process.chdir(PROJECT_ROOT);
      resetEntityIndexCache();
      resetModelCache();
      if (sandbox) rmSync(sandbox, { recursive: true, force: true });
    });

    it("runs with the model " + (modelOn ? "loaded" : "unavailable"), async () => {
      const result = await check({ companyName: "Bajaj Finance" });
      assert.equal(result.model.available, modelOn);
    });

    it('"Bajaj Finance" (a name match, not an identifier) is AMBER, never GREEN', async () => {
      const result = await check({ companyName: "Bajaj Finance" });
      assert.equal(result.regulatory.status, "verified");
      assert.equal(result.regulatory.primary?.entity.id, "registered_nbfc:931");
      assert.equal(result.verdict, "amber");
      assert.match(result.headline, /by name only/);
      assertNoNearMisses(result);
    });

    it('the exact registered name alone is AMBER too — a real name is what impersonators copy', async () => {
      const result = await check({ companyName: "Bajaj Finance Limited" });
      assert.equal(result.regulatory.primary?.identifiedBy, "exact_name");
      assert.equal(result.verdict, "amber");
      assertNoNearMisses(result);
    });

    it("the CIN is GREEN", async () => {
      const result = await check({ cin: "L65910MH1987PLC042961" });
      assert.equal(result.regulatory.primary?.identifiedBy, "cin");
      assert.equal(result.verdict, "green");
      assertNoNearMisses(result);
    });

    it("the name with the RBI-recorded e-mail domain is GREEN", async () => {
      const result = await check({ companyName: "Bajaj Finance Limited", email: "care@bajajfinserv.in" });
      assert.ok(result.regulatory.primary?.routes.includes("email_domain"));
      assert.equal(result.verdict, "green");
    });

    it('the typo "Bajaj Finanse Limited" is GRAY, and no lookalike is returned', async () => {
      const result = await check({ companyName: "Bajaj Finanse Limited" });
      assert.equal(result.verdict, "gray");
      assert.equal(result.regulatory.primary, null);
      assert.equal(everyReturnedMatch(result).length, 0, "near-misses such as 'Bajaj Finance Limited' are not listed");
      assertNoNearMisses(result);
    });
  });
}

suite("with the matching model", true);
suite("without the matching model", false);
