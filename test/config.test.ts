import test from "node:test";
import assert from "node:assert/strict";
import { parsePositiveIntEnv } from "../src/config.js";

test("parsePositiveIntEnv returns default for undefined or blank values", () => {
  assert.equal(parsePositiveIntEnv("UPSTREAM_TIMEOUT_MS", undefined, 30_000), 30_000);
  assert.equal(parsePositiveIntEnv("UPSTREAM_TIMEOUT_MS", "", 30_000), 30_000);
  assert.equal(parsePositiveIntEnv("UPSTREAM_TIMEOUT_MS", "   ", 30_000), 30_000);
});

test("parsePositiveIntEnv accepts valid whitespace-padded positive decimal integers", () => {
  assert.equal(parsePositiveIntEnv("UPSTREAM_TIMEOUT_MS", "  30000  ", 30_000), 30_000);
  assert.equal(parsePositiveIntEnv("PORT", "8787", 8787), 8787);
  assert.equal(parsePositiveIntEnv("AUTO_MAX_ATTEMPTS", "2", 2), 2);
});

test("parsePositiveIntEnv rejects trailing units, decimals, signs, and non-positive values", () => {
  for (const invalid of ["30s", "8787abc", "2.9", "0", "-5", "+10", "1e3", "0x10", "abc"]) {
    assert.throws(
      () => parsePositiveIntEnv("UPSTREAM_TIMEOUT_MS", invalid, 30_000),
      /UPSTREAM_TIMEOUT_MS must be a positive integer/
    );
  }
});
