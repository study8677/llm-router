import assert from "node:assert/strict";
import { once } from "node:events";
import { AddressInfo } from "node:net";
import test, { TestContext } from "node:test";
import { createAppState, createHttpServer } from "../src/httpServer.js";
import { ModelRegistry } from "../src/modelRegistry.js";
import { UpstreamClient, UpstreamError } from "../src/upstream.js";
import { StreamUsage, UsageMeter } from "../src/usage.js";

const models = [
  { id: "a", pricing: { prompt: 1, completion: 2 } },
  { id: "b", pricing: { prompt: 3, completion: 4 } },
  { id: "unknown" }
];
const auth = { authorization: "Bearer local-test" };

async function serverFor(t: TestContext, upstream: Partial<UpstreamClient>) {
  const state = await createAppState({
    port: 0, upstreamBaseUrl: "https://relay.invalid", upstreamApiKey: "test-only",
    routerApiKey: "local-test", runtimeConfigPath: "test/unused.json", upstreamTimeoutMs: 500, autoMaxAttempts: 2
  }, {
    async listModels() { return models; },
    async chatCompletions() { throw new Error("unexpected JSON call"); },
    async chatCompletionsStream() { throw new Error("unexpected stream call"); },
    ...upstream
  });
  const server = createHttpServer(state);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

test("unknown usage and missing prices never become free requests", async () => {
  const meter = new UsageMeter(new ModelRegistry(models));
  for (const usage of [null, {}, { prompt_tokens: -1, completion_tokens: 0 }, { prompt_tokens: 4, completion_tokens: "1" }]) {
    await meter.json("answer", "a", async () => ({ usage }));
  }
  await meter.json("answer", "unknown", async () => ({ usage: { prompt_tokens: 7, completion_tokens: 0 } }));
  const { totals } = meter.snapshot();
  assert.equal(totals.calls, 5);
  assert.equal(totals.known_estimate_usd, null);
  assert.equal(totals.missing_usage_calls, 4);
  assert.equal(totals.unpriced_calls, 1);
  assert.equal(totals.prompt_tokens, 7);
  assert.equal(totals.priced_calls, 0);
});

test("SSE observer tolerates split events, repeated usage and oversized lines", () => {
  const observer = new StreamUsage();
  const line = 'data: {"usage":{"prompt_tokens":5,"completion_tokens":3}}';
  const input = "data: " + "x".repeat(66000) + "\n" + line + "\r\n\r\n" + line + "\ndata: [DONE]";
  const bytes = new TextEncoder().encode(input);
  for (let offset = 0; offset < bytes.length; offset += 31) observer.push(bytes.subarray(offset, offset + 31));
  observer.finish();
  assert.equal(observer.done, true);
  assert.deepEqual(observer.tokens, { prompt_tokens: 5, completion_tokens: 3 });
});

test("usage endpoint uses router authorization and counts both routing decisions on fallback", async (t) => {
  let route = 0;
  const url = await serverFor(t, {
    async chatCompletions(body) {
      if (body.response_format) {
        const content = JSON.stringify({ target_model: ++route === 1 ? "b" : "a", confidence: 1, reason: "private" });
        return { choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 10 } };
      }
      if (body.model === "b") throw new UpstreamError(429, "rate_limit_error", "private", "rate_limit_error", true);
      return { choices: [], usage: { prompt_tokens: 200, completion_tokens: 30 } };
    }
  });
  assert.equal((await fetch(url + "/admin/usage")).status, 401);
  const response = await fetch(url + "/v1/chat/completions", {
    method: "POST", headers: auth, body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "private" }] })
  });
  assert.equal(response.status, 200);
  const usage = await fetch(url + "/admin/usage", { headers: auth });
  assert.equal(usage.headers.get("cache-control"), "no-store");
  const text = await usage.text();
  assert.doesNotMatch(text, /private|local-test|test-only/);
  const { totals, by_model } = JSON.parse(text);
  assert.equal(totals.calls, 4);
  assert.equal(totals.priced_calls, 3);
  assert.equal(totals.failed_calls, 1);
  assert.equal(totals.prompt_tokens, 400);
  assert.equal(totals.completion_tokens, 50);
  assert.ok(Math.abs(totals.known_estimate_usd - 0.0005) < 1e-12);
  assert.deepEqual(by_model.map((r: { stage: string; model: string; calls: number }) => [r.stage, r.model, r.calls]),
    [["router", "a", 2], ["answer", "b", 1], ["answer", "a", 1]]);
});

test("SSE bytes and request options are untouched, unknown and incomplete usage stay distinct", async (t) => {
  const chunk = 'data: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\n';
  const usage = 'data: {"usage":{"prompt_tokens":12,"completion_tokens":3}}\r\n\r\n';
  const done = "data: [DONE]\r\n\r\n";
  const wires = [chunk + usage + usage + done, chunk + done, chunk + usage, chunk + 'data: {"error":true}\n\n' + done];
  let calls = 0;
  const url = await serverFor(t, {
    async chatCompletionsStream(body) {
      assert.equal(body.stream_options, undefined);
      const bytes = new TextEncoder().encode(wires[calls++]);
      return {
        headers: new Headers({ "content-type": "text/event-stream" }),
        body: new ReadableStream({
          start(controller) {
            for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.subarray(i, i + 3));
            controller.close();
          }
        })
      };
    }
  });
  for (const wire of wires) {
    const response = await fetch(url + "/v1/chat/completions", {
      method: "POST", headers: auth, body: JSON.stringify({ model: "b", stream: true, messages: [] })
    });
    assert.equal(await response.text(), wire);
  }
  const { totals } = await (await fetch(url + "/admin/usage", { headers: auth })).json();
  assert.equal(totals.calls, 4);
  assert.equal(totals.failed_calls, 2);
  assert.equal(totals.priced_calls, 1);
  assert.equal(totals.missing_usage_calls, 1);
  assert.equal(totals.known_estimate_usd, 48 / 1_000_000);
});
