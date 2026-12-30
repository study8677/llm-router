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

test("JSON error envelopes count as failed calls without changing the response", async () => {
  const meter = new UsageMeter(new ModelRegistry(models));
  const response = { error: { message: "model unavailable" } };
  assert.equal(await meter.json("answer", "a", async () => response), response);
  const { totals, by_model } = meter.snapshot();
  assert.equal(totals.failed_calls, 1);
  assert.equal(totals.missing_usage_calls, 0);
  assert.equal(by_model[0].failed_calls, 1);
});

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

test("measured zero token usage stays distinct from missing usage", async () => {
  const meter = new UsageMeter(new ModelRegistry(models));

  await meter.json("answer", "a", async () => ({ usage: null }));
  let snap = meter.snapshot();
  let row = snap.by_model.find((r) => r.stage === "answer" && r.model === "a")!;
  assert.equal(snap.totals.known_estimate_usd, null);
  assert.equal(row.known_estimate_usd, null);
  assert.equal(snap.totals.missing_usage_calls, 1);
  assert.equal(snap.totals.priced_calls, 0);

  await meter.json("answer", "a", async () => ({ usage: { prompt_tokens: 0, completion_tokens: 0 } }));
  snap = meter.snapshot();
  row = snap.by_model.find((r) => r.stage === "answer" && r.model === "a")!;
  assert.equal(snap.totals.known_estimate_usd, 0);
  assert.equal(row.known_estimate_usd, 0);
  assert.equal(snap.totals.missing_usage_calls, 1);
  assert.equal(snap.totals.priced_calls, 1);
  assert.equal(row.missing_usage_calls, 1);
  assert.equal(row.priced_calls, 1);
  assert.equal(snap.totals.prompt_tokens, 0);
  assert.equal(snap.totals.completion_tokens, 0);

  await meter.json("answer", "a", async () => ({ usage: undefined }));
  snap = meter.snapshot();
  row = snap.by_model.find((r) => r.stage === "answer" && r.model === "a")!;
  assert.equal(snap.totals.calls, 3);
  assert.equal(snap.totals.known_estimate_usd, 0);
  assert.equal(row.known_estimate_usd, 0);
  assert.equal(snap.totals.missing_usage_calls, 2);
  assert.equal(snap.totals.priced_calls, 1);
  assert.equal(row.missing_usage_calls, 2);
  assert.equal(row.priced_calls, 1);
  assert.equal(snap.totals.prompt_tokens, 0);
  assert.equal(snap.totals.completion_tokens, 0);
});

function pushChunked(observer: StreamUsage, text: string) {
  const bytes = new TextEncoder().encode(text);
  for (let offset = 0; offset < bytes.length; offset += 31) {
    observer.push(bytes.subarray(offset, offset + 31));
  }
}

function usageLine(length: number, prompt: number, completion: number) {
  const event = 'data: {"usage":{"prompt_tokens":' + prompt + ',"completion_tokens":' + completion + '}}';
  return event + " ".repeat(length - event.length);
}

test("SSE observer accepts valid usage JSON at the 65,536-character line limit", () => {
  const observer = new StreamUsage();
  const line = usageLine(65536, 5, 3);
  assert.equal(line.length, 65536);
  pushChunked(observer, line + "\n");
  assert.equal(observer.done, false);
  assert.deepEqual(observer.tokens, { prompt_tokens: 5, completion_tokens: 3 });

  pushChunked(observer, 'data: {"usage":{"prompt_tokens":1,"completion_tokens":2}}\n');
  assert.deepEqual(observer.tokens, { prompt_tokens: 1, completion_tokens: 2 });
  pushChunked(observer, "data: [DONE]\n");
  assert.equal(observer.done, true);
});

test("SSE observer skips a 65,537-character line and recovers on the next event", () => {
  const observer = new StreamUsage();
  const line = usageLine(65537, 9, 9);
  assert.equal(line.length, 65537);
  pushChunked(observer, line + "\n");
  assert.equal(observer.done, false);
  assert.equal(observer.tokens, undefined);

  pushChunked(observer, 'data: {"usage":{"prompt_tokens":1,"completion_tokens":2}}\n');
  assert.deepEqual(observer.tokens, { prompt_tokens: 1, completion_tokens: 2 });
  pushChunked(observer, "data: [DONE]\n");
  assert.equal(observer.done, true);
});

for (const [name, ending] of [["LF", "\n"], ["CRLF", "\r\n"], ["CR", "\r"]]) {
  test(`SSE observer handles ${name} across chunk boundaries`, () => {
    const observer = new StreamUsage();
    const encoder = new TextEncoder();
    const input = usageLine(100, 5, 3) + ending + ending + "data: [DONE]" + ending;
    for (const byte of encoder.encode(input)) observer.push(Uint8Array.of(byte));
    assert.deepEqual(observer.tokens, { prompt_tokens: 5, completion_tokens: 3 });
    assert.equal(observer.done, true);
    assert.equal(observer.failed, false);
  });

  test(`SSE observer counts only payload characters with ${name} and recovers after oversize`, () => {
    const observer = new StreamUsage();
    const encoder = new TextEncoder();
    pushChunked(observer, usageLine(65536, 5, 3));
    for (const byte of encoder.encode(ending)) observer.push(Uint8Array.of(byte));
    assert.deepEqual(observer.tokens, { prompt_tokens: 5, completion_tokens: 3 });
    pushChunked(observer, usageLine(65537, 9, 9) + ending);
    assert.deepEqual(observer.tokens, { prompt_tokens: 5, completion_tokens: 3 });
    pushChunked(observer, usageLine(100, 1, 2) + ending);
    assert.deepEqual(observer.tokens, { prompt_tokens: 1, completion_tokens: 2 });
    pushChunked(observer, "data: [DONE]" + ending);
    observer.finish();
    assert.equal(observer.done, true);
    assert.equal(observer.failed, false);
  });
}

test("SSE usage accounting is equal for all line endings and forwards original bytes", async (t) => {
  const encoder = new TextEncoder();
  const wires = ["\n", "\r\n", "\r"].map(ending => encoder.encode(
    'data: {"choices":[{"delta":{"content":"你好"}}]}' + ending + ending +
    usageLine(65536, 12, 3) + ending + ending + "data: [DONE]" + ending + ending
  ));
  let calls = 0;
  const url = await serverFor(t, {
    async chatCompletionsStream(body) {
      assert.equal(body.stream_options, undefined);
      const bytes = wires[calls++];
      return {
        headers: new Headers({ "content-type": "text/event-stream" }),
        body: new ReadableStream({
          start(controller) {
            for (let i = 0; i < bytes.length; i += 257) controller.enqueue(bytes.subarray(i, i + 257));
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
    assert.equal(response.status, 200);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), wire);
  }
  const { totals } = await (await fetch(url + "/admin/usage", { headers: auth })).json();
  assert.equal(totals.calls, 3);
  assert.equal(totals.failed_calls, 0);
  assert.equal(totals.missing_usage_calls, 0);
  assert.equal(totals.priced_calls, 3);
  assert.equal(totals.prompt_tokens, 36);
  assert.equal(totals.completion_tokens, 9);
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

test("client-aborted mid-stream SSE request is counted once as failed and never double-billed", async (t) => {
  let streamCancelled = false;
  let releaseHold!: () => void;
  const hold = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  t.after(() => releaseHold());

  const url = await serverFor(t, {
    async chatCompletionsStream() {
      const encoder = new TextEncoder();
      return {
        headers: new Headers({ "content-type": "text/event-stream" }),
        body: new ReadableStream<Uint8Array>({
          async pull(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
            controller.enqueue(encoder.encode('data: {"usage":{"prompt_tokens":100,"completion_tokens":20}}\n\n'));
            await hold;
          },
          cancel() {
            streamCancelled = true;
            releaseHold();
          }
        })
      };
    }
  });

  const abortController = new AbortController();
  const response = await fetch(url + "/v1/chat/completions", {
    method: "POST",
    headers: auth,
    signal: abortController.signal,
    body: JSON.stringify({ model: "b", stream: true, messages: [{ role: "user", content: "hello" }] })
  });
  const reader = response.body!.getReader();
  const firstChunk = await reader.read();
  assert.equal(firstChunk.done, false);

  abortController.abort();
  await reader.cancel().catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 40));
  releaseHold();

  const snapshot = await (await fetch(url + "/admin/usage", { headers: auth })).json() as {
    totals: {
      calls: number;
      failed_calls: number;
      priced_calls: number;
      missing_usage_calls: number;
      unpriced_calls: number;
      prompt_tokens: number;
      completion_tokens: number;
      known_estimate_usd: number | null;
    };
  };
  assert.equal(streamCancelled, true);
  assert.equal(snapshot.totals.calls, 1);
  assert.equal(snapshot.totals.failed_calls, 1);
  assert.equal(snapshot.totals.priced_calls, 0);
  assert.equal(snapshot.totals.missing_usage_calls, 0);
  assert.equal(snapshot.totals.unpriced_calls, 0);
  assert.equal(snapshot.totals.prompt_tokens, 0);
  assert.equal(snapshot.totals.completion_tokens, 0);
  assert.equal(snapshot.totals.known_estimate_usd, null);
});

test("client-aborted pre-first-byte auto stream is recorded once without retry or double-billing", async (t) => {
  let streamCalls = 0;
  const url = await serverFor(t, {
    async chatCompletions(body) {
      if (body.response_format) {
        return {
          choices: [{ message: { content: JSON.stringify({ target_model: "b", confidence: 1, reason: "ok" }) } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 }
        };
      }
      throw new Error("unexpected JSON answer");
    },
    async chatCompletionsStream(_body, _requestId, signal) {
      streamCalls++;
      return await new Promise((_, reject) => {
        signal?.addEventListener("abort", () => {
          reject(new UpstreamError(499, "client_closed_request", "Client closed request", "api_error", false));
        });
      });
    }
  });

  const abortController = new AbortController();
  const pending = fetch(url + "/v1/chat/completions", {
    method: "POST",
    headers: auth,
    signal: abortController.signal,
    body: JSON.stringify({ model: "auto", stream: true, messages: [{ role: "user", content: "hello" }] })
  });

  await new Promise((resolve) => setTimeout(resolve, 30));
  abortController.abort();
  await assert.rejects(pending);
  await new Promise((resolve) => setTimeout(resolve, 30));

  const { totals, by_model } = await (await fetch(url + "/admin/usage", { headers: auth })).json() as {
    totals: { calls: number; failed_calls: number; priced_calls: number };
    by_model: Array<{ stage: string; model: string; calls: number; failed_calls: number }>;
  };
  assert.equal(streamCalls, 1);
  assert.equal(totals.calls, 2); // 1 router call + 1 aborted answer start
  assert.equal(totals.failed_calls, 1);
  assert.equal(totals.priced_calls, 1); // only the completed router call
  assert.deepEqual(
    by_model.map((r) => [r.stage, r.model, r.calls, r.failed_calls]),
    [["router", "a", 1, 0], ["answer", "b", 1, 1]]
  );
});


test("StreamUsage recognizes usage JSON spanning multiple SSE data lines (whole and byte-by-byte)", () => {
  const sse = [
    'data: {"choices":[],',
    'data: "usage":{"prompt_tokens":5,"completion_tokens":3}}',
    "",
    "data: [DONE]",
    "",
  ].join("\n");
  const bytes = new TextEncoder().encode(sse);

  const whole = new StreamUsage();
  whole.push(bytes);
  whole.finish();
  assert.deepEqual(whole.tokens, { prompt_tokens: 5, completion_tokens: 3 });
  assert.equal(whole.done, true);

  const chunked = new StreamUsage();
  for (let i = 0; i < bytes.length; i++) chunked.push(bytes.subarray(i, i + 1));
  chunked.finish();
  assert.deepEqual(chunked.tokens, { prompt_tokens: 5, completion_tokens: 3 });
  assert.equal(chunked.done, true);
});

test("StreamUsage recovers after an oversized multiline SSE event", () => {
  const big = "x".repeat(40000);
  const sse = [
    `data: {"a":"${big}",`,
    `data: "b":"${big}"}`,
    "",
    'data: {"usage":{"prompt_tokens":7,"completion_tokens":4}}',
    "",
    "data: [DONE]",
    "",
  ].join("\n");

  const observer = new StreamUsage();
  observer.push(new TextEncoder().encode(sse));
  observer.finish();
  assert.deepEqual(observer.tokens, { prompt_tokens: 7, completion_tokens: 4 });
  assert.equal(observer.done, true);
});

test("StreamUsage preserves single-line events with CRLF and missing trailing blank line", () => {
  const sse = 'data: {"usage":{"prompt_tokens":2,"completion_tokens":9}}\r\n\r\ndata: {"usage":{"prompt_tokens":6,"completion_tokens":11}}';
  const observer = new StreamUsage();
  observer.push(new TextEncoder().encode(sse));
  observer.finish();
  assert.deepEqual(observer.tokens, { prompt_tokens: 6, completion_tokens: 11 });
  assert.equal(observer.done, false);
});
