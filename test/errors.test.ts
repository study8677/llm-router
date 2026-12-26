import test from "node:test";
import assert from "node:assert/strict";
import { normalizeUpstreamStatus, sanitizeErrorMessage } from "../src/errors.js";
import { logEvent } from "../src/logger.js";

test("error sanitization redacts multiple credentials without hiding diagnostics", () => {
  const message = 'Authorization: bEAReR\tjwt.part-1_a+/==, x-api-key: abc; {"api_key":"xyz"} sk-short SK-proj-hidden1234567890';
  assert.equal(sanitizeErrorMessage(message), 'Authorization: Bearer ***, x-api-key: ***; {"api_key":"***"} sk-short sk-***');
  assert.equal(sanitizeErrorMessage("apiKey=abcdef&ok=1 access_token=secret"), "apiKey=***&ok=1 access_token=***");
  assert.equal(sanitizeErrorMessage("key was echoed twice $xyz $xyz", "$xyz"), "key was echoed twice *** ***");
  assert.equal(sanitizeErrorMessage("task-id invalid, API key missing"), "task-id invalid, API key missing");
  assert.equal(sanitizeErrorMessage("(Bearer one) [Bearer two] {Bearer three} access token: four"),
    "(Bearer ***) [Bearer ***] {Bearer ***} access token: ***");
});

test("diagnostics and structured logs preserve relay hosts and model IDs while redacting keys", (t) => {
  const host = "https://sk-relay.example.com";
  const model = "vendor/gpt-4o-sk-v2";
  const keys = "sk-proj-ab_cd-123456789 sk-ant-1234567890ab sk-1234567890ab";
  const redacted = "sk-*** sk-*** sk-***";
  assert.equal(sanitizeErrorMessage([host, model, keys].join(" ")), [host, model, redacted].join(" "));
  assert.equal(sanitizeErrorMessage("vendor/sk-long-model-name gpt-sk-long-model-name"), "vendor/sk-long-model-name gpt-sk-long-model-name");
  const write = t.mock.method(process.stdout, "write", () => true);
  logEvent({ request_id: "id", event: "test", upstream_base_url: host, target_model: model, error: keys });
  const logged = JSON.parse(String(write.mock.calls[0].arguments[0]));
  assert.equal(logged.upstream_base_url, host);
  assert.equal(logged.target_model, model);
  assert.equal(logged.error, redacted);
});

test("only transport failures, deadlines, throttling and server errors allow fallback", () => {
  for (const [status, code, type, retryable] of [
    [0, "network_error", "api_error", true],
    [400, "invalid_request_error", "invalid_request_error", false],
    [401, "authentication_error", "authentication_error", false],
    [403, "permission_error", "permission_error", false],
    [404, "model_not_found", "invalid_request_error", false],
    [408, "timeout_error", "timeout_error", true],
    [409, "conflict_error", "invalid_request_error", false],
    [413, "payload_too_large", "invalid_request_error", false],
    [422, "invalid_request_error", "invalid_request_error", false],
    [429, "rate_limit_error", "rate_limit_error", true],
    [500, "upstream_error", "server_error", true],
    [503, "upstream_error", "server_error", true],
    [599, "upstream_error", "server_error", true],
    [600, "upstream_error", "api_error", false],
    [418, "upstream_error", "api_error", false]
  ] as const) {
    assert.deepEqual(normalizeUpstreamStatus(status), { code, type, retryable }, String(status));
  }
});
