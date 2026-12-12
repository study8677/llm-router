import test, { TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer, RequestListener } from "node:http";
import { once } from "node:events";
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
