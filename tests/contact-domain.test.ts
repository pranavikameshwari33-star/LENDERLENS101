import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { findByEmailDomain } from "../src/lib/index/search.ts";
import { isEntityIndexBuilt } from "../src/lib/index/store.ts";
import { isMailProviderDomain } from "../src/lib/normalize.ts";
import { verify } from "../src/lib/verify/engine.ts";
import { parseVerificationRequest } from "../src/lib/verify/input.ts";
import { confidenceLabelFor } from "../src/lib/verify/types.ts";

/**
 * The contact domain the RBI publishes for a lender is an identifier; a
 * mailbox provider's domain is not.
 *
 * These tests run against the real compiled index, because the original bug
 * was that real data was not being read. They assert the wiring, not any one
 * company.
 */

const check = (request: Parameters<typeof parseVerificationRequest>[0]) =>
  verify(parseVerificationRequest(request), { skipWebsiteCheck: true });

describe("the RBI's published contact domain as an identifier", { skip: !isEntityIndexBuilt() }, () => {
  it("reaches the one record the RBI publishes that domain for", () => {
    const found = findByEmailDomain("i2ifunding.com");
    assert.equal(found.length, 1);
    assert.equal(found[0].name, "RNVP Technology Private Limited");
    assert.equal(found[0].standing, "registered");
    assert.equal(found[0].cin, "U74120UP2016PTC076004");
  });

  it("identifies the record when the lender's e-mail is on that domain", async () => {
    const result = await check({ companyName: "RNVP Technology Private Limited", email: "support@i2ifunding.com" });
    assert.ok(result.regulatory.primary?.routes.includes("email_domain"));
    assert.equal(result.verdict, "green");
  });

  it("never treats a mailbox provider as a lender's domain", async () => {
    // Thousands of RBI records list a gmail.com address; that identifies none of them.
    const result = await check({ companyName: "20Th Century Holdings Private Limited", email: "someone@gmail.com" });
    assert.ok(!result.regulatory.primary?.routes.includes("email_domain"));
    assert.equal(result.verdict, "amber", "a name and a gmail address stay a name-only match");
  });

  it("finds nothing for a domain the RBI holds no address on", () => {
    assert.deepEqual(findByEmailDomain("example.com"), []);
  });
});

describe("mailbox providers and wording", () => {
  it("treats a mailbox provider as one, whatever its form", () => {
    assert.equal(isMailProviderDomain("gmail.com"), true);
    assert.equal(isMailProviderDomain("WWW.Gmail.com"), true);
    assert.equal(isMailProviderDomain("i2ifunding.com"), false);
    assert.equal(isMailProviderDomain(null), false);
  });

  it("says how the record was reached, in words", () => {
    assert.equal(
      confidenceLabelFor("contact_domain", 0),
      "identified by the contact address the RBI publishes for this company",
    );
  });
});
