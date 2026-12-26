import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, parsePositiveInteger, parseUpstreamTimeoutMs } from "../src/config.js";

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

test("configuration restricts PORT to valid listening ports", (t) => {
  const cwd = process.cwd();
  const env = process.env;
  const dir = mkdtempSync(join(tmpdir(), "llm-router-port-"));
  t.after(() => {
    process.env = env;
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  process.env = {
    UPSTREAM_BASE_URL: "https://relay.invalid",
    UPSTREAM_API_KEY: "test-only",
    UPSTREAM_TIMEOUT_MS: "65536",
    AUTO_MAX_ATTEMPTS: "65536"
  };

  const config = loadConfig();
  assert.equal(config.port, 8787);
  assert.equal(config.upstreamTimeoutMs, 65536);
  assert.equal(config.autoMaxAttempts, 65536);
  for (const [raw, expected] of [["", 8787], ["  ", 8787], ["1", 1], [" 65535 ", 65535]] as const) {
    process.env.PORT = raw;
    assert.equal(loadConfig().port, expected);
  }

  for (const raw of ["0", "-1", "2.5", "1e3", "65535abc", "9007199254740992"]) {
    process.env.PORT = raw;
    assert.throws(() => loadConfig(), /PORT must be a positive integer/);
  }

  process.env.PORT = "65536";
  assert.throws(() => loadConfig(), /PORT.*65535/);
});

test("dotenv handles exports, comments, empty values and existing environment overrides", (t) => {
  const cwd = process.cwd();
  const env = process.env;
  const dir = mkdtempSync(join(tmpdir(), "llm-router-env-"));
  t.after(() => {
    process.env = env;
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  process.env = { PORT: "9000", ROUTER_API_KEY: "" };
  writeFileSync(".env", [
    "# comment", "", "invalid", "=ignored", "not a key=ignored",
    'export UPSTREAM_BASE_URL = "https://relay.invalid/prefix///" # comment',
    "UPSTREAM_API_KEY=abc#123== # trailing comment",
    "PORT=8888", "ROUTER_API_KEY=ignored", "EMPTY=", "COMMENT= # empty",
    "LLM_ROUTER_CONFIG_PATH='path with # spaces' # comment",
    "export AUTO_MAX_ATTEMPTS=4", "UPSTREAM_TIMEOUT_MS=2000 # ms"
  ].join("\r\n"));
  assert.deepEqual(loadConfig(), {
    port: 9000, upstreamBaseUrl: "https://relay.invalid/prefix", upstreamApiKey: "abc#123==",
    routerApiKey: undefined, runtimeConfigPath: "path with # spaces", autoMaxAttempts: 4, upstreamTimeoutMs: 2000
  });
  assert.equal(process.env.EMPTY, "");
  assert.equal(process.env.COMMENT, "");
  assert.equal(process.env["not a key"], undefined);

  for (const url of ["relay", "http:/example.org", "https:///relay", "ftp://relay", "file:///a", "https://host:65536",
    "https://user:secret@host", "https://secret@host", "http://host?x=y", "https://host/#test", "http://host\\path", "http://bad host"]) {
    process.env.UPSTREAM_BASE_URL = url;
    assert.throws(() => loadConfig(), { message: /^UPSTREAM_BASE_URL .*HTTP.*$/ });
  }
  process.env.UPSTREAM_BASE_URL = " http://[::1]:8080/a%20b/// ";
  assert.equal(loadConfig().upstreamBaseUrl, "http://[::1]:8080/a%20b");
  process.env.UPSTREAM_API_KEY = "  ";
  assert.throws(() => loadConfig(), /Missing required environment variable: UPSTREAM_API_KEY/);
});
