import test, { TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer, RequestListener } from "node:http";
import { getEventListeners, once } from "node:events";
import { AddressInfo } from "node:net";
import { FetchUpstreamClient } from "../src/upstream.js";
import { RouterEngine } from "../src/routerEngine.js";
import { ModelRegistry } from "../src/modelRegistry.js";

async function relay(t: TestContext, listener: RequestListener) {
  const server = createServer(listener);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const config = {
    port: 0, upstreamBaseUrl: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    upstreamApiKey: "test", runtimeConfigPath: "", upstreamTimeoutMs: 300, autoMaxAttempts: 2
  };
  return { client: new FetchUpstreamClient(config), config };
}

test("deadline covers JSON body even after HTTP 200", { timeout: 5000 }, async (t) => {
  const { client } = await relay(t, (_req, res) => res.write("{"));
  await assert.rejects(client.chatCompletions({}, "id"), { code: "timeout_error", retryable: true });
});

test("an empty stream is retryable before any output", async (t) => {
  const { client } = await relay(t, (_req, res) => res.end());
  await assert.rejects(client.chatCompletionsStream({}, "id"), { code: "upstream_invalid_response", retryable: true });
});

test("auto retries a stalled first byte and forwards the next model exactly once", { timeout: 5000 }, async (t) => {
  let count = 0;
  const wire = "data: first\n\ndata: [DONE]\n\n";
  const { config, client } = await relay(t, (_req, res) => {
    count++;
    if (count === 2) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
    } else if (count === 4) {
      res.end(wire);
    } else {
      const target_model = count === 1 ? "first" : "second";
      const content = JSON.stringify({ target_model, confidence: 0.9, reason: "test" });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    }
  });
  const registry = new ModelRegistry([{ id: "gpt-4.1-nano" }, { id: "first" }, { id: "second" }]);
  const result = await new RouterEngine(config, client, registry).handleChatCompletionStream(
    { model: "auto", stream: true, messages: [] }, "id"
  );
  assert.deepEqual(result.attempts.map((a) => a.status), ["failed", "success"]);
  assert.equal(result.attempts[0].reason, "timeout_error");
  assert.equal(await new Response(result.stream.body).text(), wire);
  assert.equal(count, 4);
});

test("a stalled stream after its first bytes cannot be retried", { timeout: 5000 }, async (t) => {
  const { client } = await relay(t, (_req, res) => res.write("data: first\n\n"));
  const stream = await client.chatCompletionsStream({}, "id");
  const reader = stream.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "data: first\n\n");
  await assert.rejects(reader.read(), { code: "timeout_error", retryable: false });
});

test("client cancellation aborts the routing call and prevents another attempt", async (t) => {
  const controller = new AbortController();
  let calls = 0;
  const { client, config } = await relay(t, (_req, res) => {
    calls++;
    res.write("{");
    controller.abort();
  });
  const engine = new RouterEngine(config, client, new ModelRegistry([{ id: "gpt-4.1-nano" }]));
  await assert.rejects(engine.handleChatCompletionStream({ model: "auto", messages: [] }, "id", controller.signal),
    { code: "client_closed_request", retryable: false });
  assert.equal(calls, 1);
});

test("model discovery filters malformed rows, preserves metadata and rejects broken payloads", async (t) => {
  let payload = "";
  const { client, config } = await relay(t, (req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.url, "/prefix/v1/models");
    assert.equal(req.headers.authorization, "Bearer test");
    res.end(payload);
  });
  config.upstreamBaseUrl += "/prefix";
  for (payload of ["", "<html>", "null", "{}", '{"data":{}}', '{"data":[null,{},{"id":" "},{"id":123}]}']) {
    await assert.rejects(client.listModels(), { status: 502, code: "upstream_invalid_response", retryable: false });
  }
  payload = '{"data":[]}';
  assert.deepEqual(await client.listModels(), []);
  const valid = { id: "model", features: { vision: true } };
  payload = JSON.stringify({ data: [null, {}, valid] });
  assert.deepEqual(await client.listModels(), [valid]);
});

test("HTTP errors preserve status and safe diagnostics across error envelope formats", async (t) => {
  let status = 401;
  let payload = "";
  const { client } = await relay(t, (req, res) => {
    assert.equal(req.headers["x-llm-router-request-id"], "trace");
    assert.equal(req.headers.authorization, "Bearer test");
    assert.equal(req.headers["content-type"], "application/json");
    res.writeHead(status).end(payload);
  });
  for (const [raw, expected] of [
    ['{"error":"rejected test"}', "rejected ***"],
    ['{"error":{"message":"invalid Bearer token123"}}', "invalid Bearer ***"],
    ['{"message":"invalid sk-1234567890ab"}', "invalid sk-***"],
    ['{"error":{"message":123}}', "Upstream request failed with HTTP 401"],
    ['{"message":" "}', "Upstream request failed with HTTP 401"],
    ["{}", "Upstream request failed with HTTP 401"],
    ["", "Upstream request failed with HTTP 401"]
  ]) {
    payload = raw;
    await assert.rejects(client.chatCompletions({}, "trace"), {
      status, message: expected, code: "authentication_error", retryable: false
    });
  }
  status = 503;
  payload = "<html>private details</html>";
  await assert.rejects(client.chatCompletionsStream({}, "trace"), {
    status, message: "Upstream request failed with HTTP 503", code: "upstream_error", retryable: true
  });
});

test("transport errors before headers can retry, broken JSON cannot", async (t) => {
  const { client } = await relay(t, (req, res) => {
    if (req.headers["x-llm-router-request-id"] === "broken") res.destroy();
    else res.end("{");
  });
  await assert.rejects(client.chatCompletions({}, "broken"), { status: 502, code: "network_error", retryable: true });
  await assert.rejects(client.chatCompletions({}, "json"), { status: 502, code: "upstream_invalid_response", retryable: false });
});

test("successful requests leave a reusable caller signal free of abort listeners", async (t) => {
  const { client } = await relay(t, (_req, res) => res.end("{}"));
  const controller = new AbortController();
  const { signal } = controller;
  for (let i = 0; i < 12; i++) {
    assert.deepEqual(await client.chatCompletions({}, "json", signal), {});
    const stream = await client.chatCompletionsStream({}, "sse", signal);
    assert.equal(await new Response(stream.body).text(), "{}");
  }
  assert.equal(getEventListeners(signal, "abort").length, 0);
  controller.abort();
  await assert.rejects(client.chatCompletions({}, "abort", signal), { status: 499, retryable: false });
});

test("cancelling a stream closes the upstream connection without aborting the caller", { timeout: 5000 }, async (t) => {
  let closed!: Promise<unknown>;
  const { client } = await relay(t, (_req, res) => {
    closed = once(res, "close");
    res.write("data: ready\n\n");
  });
  const { signal } = new AbortController();
  const { body } = await client.chatCompletionsStream({}, "id", signal);
  await body.cancel();
  await closed;
  assert.equal(signal.aborted, false);
  assert.equal(getEventListeners(signal, "abort").length, 0);
});

test("cancel resolves after the caller already aborted a real fetch body", async (t) => {
  const { client } = await relay(t, (_req, res) => res.write("data: ready\n\n"));
  const controller = new AbortController();
  const { body } = await client.chatCompletionsStream({}, "id", controller.signal);
  controller.abort();
  await assert.doesNotReject(body.cancel());
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("pending reads distinguish caller cancellation from a lost connection after output", async (t) => {
  let disconnect!: () => void;
  const { client } = await relay(t, (_req, res) => {
    disconnect = () => res.destroy();
    res.write("A");
  });
  for (const abort of [true, false]) {
    const controller = new AbortController();
    const { body } = await client.chatCompletionsStream({}, "id", controller.signal);
    const reader = body.getReader();
    assert.equal((await reader.read()).done, false);
    const read = reader.read();
    if (abort) controller.abort();
    else disconnect();
    await assert.rejects(read, { code: abort ? "client_closed_request" : "network_error", retryable: false });
  }
});
