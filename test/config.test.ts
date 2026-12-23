import test from "node:test";
import assert from "node:assert/strict";
import { parsePositiveInteger, parseUpstreamTimeoutMs } from "../src/config.js";

test("upstream timeout respects the Node.js timer range", () => {
  assert.equal(parseUpstreamTimeoutMs(undefined), 30_000);
  assert.equal(parseUpstreamTimeoutMs("  "), 30_000);
  assert.equal(parseUpstreamTimeoutMs(" 1500 "), 1500);
  assert.equal(parseUpstreamTimeoutMs("2147483647"), 2_147_483_647);
  assert.throws(() => parseUpstreamTimeoutMs("2147483648"), /UPSTREAM_TIMEOUT_MS.*2147483647/);
  assert.equal(parsePositiveInteger("AUTO_MAX_ATTEMPTS", "2147483648", 2), 2_147_483_648);
});

test("positive integer parser accepts trimmed decimal integers", () => {
  assert.equal(parsePositiveInteger("PORT", "8787", 3000), 8787);
  assert.equal(parsePositiveInteger("UPSTREAM_TIMEOUT_MS", " 30000 ", 1000), 30000);
  assert.equal(parsePositiveInteger("AUTO_MAX_ATTEMPTS", "2", 5), 2);
});

test("positive integer parser preserves defaults for missing and blank values", () => {
  assert.equal(parsePositiveInteger("PORT", undefined, 8787), 8787);
  assert.equal(parsePositiveInteger("PORT", "", 8787), 8787);
  assert.equal(parsePositiveInteger("PORT", "   ", 8787), 8787);
});

test("positive integer parser rejects malformed, fractional, zero and unsafe values", () => {
  for (const value of ["30s", "8787abc", "2.9", "1e2", "0", "-1", "+2", "9007199254740992"]) {
    assert.throws(
      () => parsePositiveInteger("UPSTREAM_TIMEOUT_MS", value, 30000),
      /UPSTREAM_TIMEOUT_MS must be a positive integer/
    );
  }
});
