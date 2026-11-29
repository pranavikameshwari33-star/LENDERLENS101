import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { describeDbError, sqlState } from "../src/lib/db/sql.ts";

const withCode = (code: string, message = "boom"): Error => Object.assign(new Error(message), { code });

describe("sqlState", () => {
  it("returns a server SQLSTATE", () => {
    assert.equal(sqlState(withCode("42P01")), "42P01");
    assert.equal(sqlState(withCode("42883")), "42883");
  });

  it("does not mistake a connection failure for a server answer", () => {
    // postgres.js puts a `code` on every error, connection failures included;
    // treating these as SQLSTATEs made /api/health call a dead database
    // "reachable, schema not applied".
    for (const code of ["ECONNREFUSED", "ENOTFOUND", "CONNECT_TIMEOUT", "CONNECTION_CLOSED"]) {
      assert.equal(sqlState(withCode(code)), null, code);
    }
  });

  it("returns null for values without a code", () => {
    assert.equal(sqlState(new Error("x")), null);
    assert.equal(sqlState(null), null);
    assert.equal(sqlState("42P01"), null);
  });
});

describe("describeDbError", () => {
  it("prefixes the code, and omits an empty message", () => {
    assert.equal(describeDbError(withCode("42P01", "relation missing")), "42P01: relation missing");
    assert.equal(describeDbError(withCode("ECONNREFUSED", "")), "ECONNREFUSED");
  });
});
