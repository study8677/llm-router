import test, { TestContext } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners, once } from "node:events";
import { Agent, createServer, request, RequestOptions, ServerResponse } from "node:http";
import { AddressInfo } from "node:net";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createAppState, createHttpServer } from "../src/httpServer.js";
import { FetchUpstreamClient, UpstreamClient, UpstreamError } from "../src/upstream.js";
import type { RequestLog } from "../src/types.js";

const chat = "/v1/chat/completions";

function nextLog(t: TestContext) {
  const logs: RequestLog[] = [];
  t.after(() => {
    assert.equal(logs.length, 1, JSON.stringify(logs));
    assert.notEqual(logs[0].status, 500);
    assert.notEqual(logs[0].error, "internal_error");
  });
  return new Promise<RequestLog>((resolve) => {
    const write = process.stdout.write.bind(process.stdout);
    t.mock.method(process.stdout, "write", (line: string) => {
      if (typeof line !== "string" || !line.startsWith("{")) return write(line);
      const log = JSON.parse(line);
      logs.push(log);
      resolve(log);
      return true;
    });
  });
}

function assertAborted(log: RequestLog) {
  assert.equal(log.event, "request_aborted");
  assert.equal(log.status, 499);
  assert.equal(log.error, "client_closed_request");
}

async function serve(t: TestContext, overrides: Partial<UpstreamClient> = {}, routerApiKey?: string) {
  const dir = await mkdtemp(join(tmpdir(), "llm-router-http-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = await createAppState({
    port: 0, upstreamBaseUrl: "http://relay.invalid", upstreamApiKey: "private-credential",
    runtimeConfigPath: join(dir, "config.json"), autoMaxAttempts: 2, upstreamTimeoutMs: 1000, routerApiKey
  }, {
    async listModels() { return [{ id: "m" }]; },
    async chatCompletions() { throw new Error("unexpected answer"); },
    async chatCompletionsStream() { throw new Error("unexpected stream"); },
    ...overrides
  });
  const server = createHttpServer(state);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const post = (body: string, path = chat) => fetch(url + path, { method: "POST", body });
  return { url, post, server, state };
}

function rawRequest(url: string, options: RequestOptions, chunks: Buffer[] = []) {
  return new Promise<{ status: number | undefined; body: string; connection?: string; reused: boolean }>((resolve, reject) => {
    const req = request(url, options, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body, connection: res.headers.connection, reused: req.reusedSocket }));
      res.on("error", reject);
    });
    req.on("error", reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test("auth accepts either single credential and rejects malformed and duplicate headers", async (t) => {
  const { url } = await serve(t, {}, "local-key");
  for (const authorization of ["local-key", "Basic local-key", "Bearer", "Bearer x", "Bearer local-key!", "Bearer local-key other"]) {
    assert.equal((await fetch(url + "/health", { headers: { authorization } })).status, 401);
  }
  for (const name of ["authorization", "x-router-api-key"]) {
    const headers = { [name]: [name === "authorization" ? "Bearer local-key" : "local-key", "other"] };
    assert.equal((await rawRequest(url, { path: "/health", headers })).status, 401);
  }
  assert.equal((await fetch(url + "/health", { headers: { authorization: "bearer  local-key" } })).status, 200);
  assert.equal((await fetch(url + "/health", { headers: { "x-router-api-key": "local-key" } })).status, 200);
});

test("bad URLs, methods and bodies fail cleanly before any upstream call", async (t) => {
  const { url, post, state } = await serve(t);
  assert.equal((await rawRequest(url, { path: "//[" })).status, 400);
  assert.equal((await fetch(url + "/missing")).status, 404);
  assert.equal((await fetch(url + chat)).status, 404);
  assert.equal((await post("{}", "/health")).status, 404);
  for (const body of ["", "{", "null", "1", "false", '"string"', "[]", "{}", '{"model":"m","messages":{}}']) {
    const res = await post(body);
    assert.equal(res.status, 400, body);
    assert.equal((await res.json() as { error: { code: string } }).error.code, "invalid_request_error");
  }
  assert.equal((await post("null", "/admin/config")).status, 400);
  assert.equal((await post('{"router_model_id":false}', "/config/runtime")).status, 400);
  assert.equal((await post('{"routerModelId":" m "}', "/config/runtime")).status, 200);
  assert.equal((await post('{"router_model_id":null}', "/admin/config")).status, 200);
  assert.deepEqual(state.runtimeConfig.get(), {});
  assert.equal(state.engine.usage.snapshot().totals.calls, 0);
});

test("declared and chunked payloads over 10 MiB get JSON 413, including admin requests", { timeout: 10000 }, async (t) => {
  const { url, state } = await serve(t);
  const limit = 10 * 1024 * 1024;
  const declared = await rawRequest(url, { method: "POST", path: chat, headers: { "content-length": limit + 1 } });
  assert.equal(declared.connection, "close");
  const chunk = Buffer.alloc(1024 * 1024, 32);
  const chunked = await rawRequest(url, { method: "PUT", path: "/admin/config" }, [
    ...Array(10).fill(chunk), Buffer.from("{}")
  ]);
  for (const result of [declared, chunked]) {
    assert.equal(result.status, 413);
    assert.equal(JSON.parse(result.body).error.code, "payload_too_large");
  }
  assert.equal((await fetch(url + "/health")).status, 200);
  assert.equal(state.engine.usage.snapshot().totals.calls, 0);
});

test("an upstream 413 after a complete upload preserves the keep-alive connection", async (t) => {
  const { url } = await serve(t, {
    async chatCompletions() {
      throw new UpstreamError(413, "payload_too_large", "relay limit", "invalid_request_error", false);
    }
  });
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  const result = await rawRequest(url, { agent, method: "POST", path: chat }, [Buffer.from('{"model":"m","messages":[]}')]);
  assert.equal(result.status, 413);
  assert.equal(result.connection, "keep-alive");
  assert.equal((await rawRequest(url, { agent, path: "/health" })).reused, true);
});

test("SSE respects a client's Connection: close header", async (t) => {
  const { url } = await serve(t, {
    async chatCompletionsStream() {
      return { headers: new Headers(), body: new Response("data: [DONE]\n\n").body! };
    }
  });
  const result = await rawRequest(url, { method: "POST", path: chat, headers: { connection: "close" } },
    [Buffer.from('{"model":"m","messages":[],"stream":true}')]);
  assert.equal(result.connection, "close");
  assert.equal(result.body, "data: [DONE]\n\n");
});

test("client errors hide credentials even in echoed model IDs and custom upstream exceptions", async (t) => {
  const { post } = await serve(t, {
    async chatCompletions() {
      throw new UpstreamError(401, "authentication_error", "private-credential Bearer hidden", "authentication_error", false);
    }
  });
  for (const [model, status] of [["sk-1234567890ab", 404], ["m", 401]] as const) {
    const res = await post(JSON.stringify({ model, messages: [] }));
    assert.equal(res.status, status);
    assert.doesNotMatch(await res.text(), /sk-1234567890ab|private-credential|hidden/);
  }
});

test("stream forwarding skips unsafe model headers, blocks HTML and removes listeners", async (t) => {
  const model = "model\r\nx-extra: injected";
  let signal!: AbortSignal;
  const { post, server } = await serve(t, {
    async listModels() { return [{ id: model }]; },
    async chatCompletionsStream(_body, _id, caller) {
      signal = caller!;
      return {
        headers: new Headers({ "content-type": "text/html", "set-cookie": "secret", "cache-control": "no-store" }),
        body: new Response("data: [DONE]\n\n").body!
      };
    }
  });
  let closeListeners = -1;
  server.once("request", (_req, res) => {
    res.once("finish", () => { closeListeners = res.listenerCount("close"); });
  });
  const res = await post(JSON.stringify({ model, messages: [], stream: true }));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "data: [DONE]\n\n");
  assert.match(res.headers.get("content-type")!, /^text\/event-stream/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  for (const header of ["x-extra", "set-cookie", "x-llm-router-target-model", "x-llm-router-original-model"]) {
    assert.equal(res.headers.has(header), false);
  }
  assert.equal(closeListeners, 0);
  assert.equal(signal.aborted, false);
  assert.equal(getEventListeners(signal, "abort").length, 0);
});

test("a stream failure after headers closes the response without a JSON trailer or retry", async (t) => {
  let fail!: () => void;
  const { post, state } = await serve(t, {
    async chatCompletionsStream() {
      return {
        headers: new Headers(),
        body: new ReadableStream({
          start(output) {
            output.enqueue(new TextEncoder().encode("data: partial\n\n"));
            fail = () => output.error(new Error("broken stream"));
          }
        })
      };
    }
  });
  const res = await post(JSON.stringify({ model: "m", messages: [], stream: true }));
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "data: partial\n\n");
  fail();
  await assert.rejects(reader.read());
  const { totals } = state.engine.usage.snapshot();
  assert.equal(totals.calls, 1);
  assert.equal(totals.failed_calls, 1);
});

test("disconnect during stream startup cancels even a late upstream result", { timeout: 5000 }, async (t) => {
  let cancelled!: () => void;
  const cancellation = new Promise<void>((resolve) => { cancelled = resolve; });
  let notifyStart!: () => void;
  const started = new Promise<void>((resolve) => { notifyStart = resolve; });
  const { url, state } = await serve(t, {
    async chatCompletionsStream(_body, _id, signal) {
      notifyStart();
      await once(signal!, "abort");
      const body = new ReadableStream({
        cancel() {
          cancelled();
          throw new DOMException("body already aborted", "AbortError");
        }
      });
      return { headers: new Headers(), body };
    }
  });
  const caller = new AbortController();
  const pending = fetch(url + chat, {
    method: "POST", signal: caller.signal, body: JSON.stringify({ model: "m", messages: [], stream: true })
  });
  await started;
  const logged = nextLog(t);
  caller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await cancellation;
  assertAborted(await logged);
  assert.equal(state.engine.usage.snapshot().totals.failed_calls, 1);
});

test("a real fetch stream aborted between its first chunk and HTTP handoff logs only a 499", { timeout: 5000 }, async (t) => {
  const relay = createServer((_req, res) => res.write("data: first\n\n"));
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  const caller = new AbortController();
  const { url, state } = await serve(t, {
    async chatCompletionsStream(body, id, signal) {
      const client = new FetchUpstreamClient({
        ...state.config, upstreamBaseUrl: "http://127.0.0.1:" + (relay.address() as AddressInfo).port
      });
      const stream = await client.chatCompletionsStream(body, id, signal);
      // Hold the real, unread body until the router observes the downstream close.
      const aborted = once(signal!, "abort");
      caller.abort();
      await aborted;
      return stream;
    }
  });
  const logged = nextLog(t);
  const pending = fetch(url + chat, {
    method: "POST", signal: caller.signal, body: JSON.stringify({ model: "m", messages: [], stream: true })
  });
  await assert.rejects(pending, { name: "AbortError" });
  assertAborted(await logged);
  const { totals } = state.engine.usage.snapshot();
  assert.equal(totals.calls, 1);
  assert.equal(totals.failed_calls, 1);
});

test("a late JSON result after disconnect logs a 499", { timeout: 5000 }, async (t) => {
  const caller = new AbortController();
  const { url } = await serve(t, {
    async chatCompletions(_body, _id, signal) {
      const aborted = once(signal!, "abort");
      caller.abort();
      await aborted;
      return { ok: true };
    }
  });
  const logged = nextLog(t);
  await assert.rejects(fetch(url + chat, {
    method: "POST", signal: caller.signal, body: JSON.stringify({ model: "m", messages: [] })
  }), { name: "AbortError" });
  assertAborted(await logged);
});

test("disconnect while SSE waits for drain cancels the body and logs stream_incomplete", { timeout: 5000 }, async (t) => {
  let cancelled = false;
  const { url, server, state } = await serve(t, {
    async chatCompletionsStream() {
      const body = new ReadableStream<Uint8Array>({
        start(output) { output.enqueue(Buffer.alloc(256 * 1024, 32)); },
        cancel() { cancelled = true; }
      });
      return { headers: new Headers(), body };
    }
  });
  const caller = new AbortController();
  let response!: ServerResponse;
  server.once("request", (_req, res) => {
    response = res;
    // Keep the large write buffered until the real client disconnects.
    res.cork();
    res.on("newListener", (event) => {
      if (event === "drain") queueMicrotask(() => caller.abort());
    });
  });
  const logged = nextLog(t);
  await assert.rejects(fetch(url + chat, {
    method: "POST", signal: caller.signal, body: JSON.stringify({ model: "m", messages: [], stream: true })
  }), { name: "AbortError" });
  const log = await logged;
  assert.equal(log.event, "stream_incomplete");
  assert.equal(log.status, undefined);
  assert.equal(log.error, undefined);
  assert.equal(response.listenerCount("drain"), 0);
  assert.equal(cancelled, true);
  assert.equal(state.engine.usage.snapshot().totals.failed_calls, 1);
});

for (const failure of ["write", "drain"]) {
  test(`SSE ${failure} errors cancel the upstream body without a client abort`, { timeout: 5000 }, async (t) => {
    let signal!: AbortSignal;
    let cancellations = 0;
    const body = new ReadableStream<Uint8Array>({
      start(output) { output.enqueue(Buffer.from('data: {"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\n')); },
      cancel() { cancellations++; }
    });
    const { post, server, state } = await serve(t, {
      async chatCompletionsStream(_body, _id, caller) {
        signal = caller!;
        return { headers: new Headers(), body };
      }
    });
    server.once("request", (_req, res) => {
      t.mock.method(res, "write", () => {
        res.writeHead(200);
        if (failure === "write") throw new Error("write failed");
        // Report backpressure, then fail after once() has installed its listeners.
        queueMicrotask(() => res.emit("error", new Error("drain failed")));
        return false;
      });
    });
    await assert.rejects(post(JSON.stringify({ model: "m", messages: [], stream: true })));
    assert.equal(signal.aborted, false);
    assert.equal(cancellations, 1);
    assert.equal(body.locked, false);
    const { totals } = state.engine.usage.snapshot();
    assert.equal(totals.calls, 1);
    assert.equal(totals.failed_calls, 1);
    assert.equal(totals.prompt_tokens, 0);
    assert.equal(totals.completion_tokens, 0);
  });
}

test("a signal already aborted at SSE entry cancels the unread stream", { timeout: 5000 }, async (t) => {
  let response!: ServerResponse;
  let cancelled = false;
  const { post, server } = await serve(t, {
    async chatCompletionsStream() {
      // Deliver close before the socket reports destruction to canStartResponse.
      response.emit("close");
      return {
        headers: new Headers(),
        body: new ReadableStream({ cancel() { cancelled = true; throw new Error("already closed"); } })
      };
    }
  });
  server.once("request", (_req, res) => { response = res; });
  const logged = nextLog(t);
  const pending = assert.rejects(post(JSON.stringify({ model: "m", messages: [], stream: true })));
  assert.equal((await logged).event, "stream_incomplete");
  assert.equal(cancelled, true);
  response.destroy();
  await pending;
});

test("a DONE marker without a writable response end counts as incomplete", { timeout: 5000 }, async (t) => {
  let response!: ServerResponse;
  const { post, server, state } = await serve(t, {
    async chatCompletionsStream() {
      const body = new ReadableStream<Uint8Array>({
        start(output) { output.enqueue(Buffer.from("data: [DONE]\n\n")); },
        pull(output) {
          response.destroy();
          output.close();
        }
      }, { highWaterMark: 0 });
      return { headers: new Headers(), body };
    }
  });
  server.once("request", (_req, res) => { response = res; });
  const logged = nextLog(t);
  const pending = assert.rejects(post(JSON.stringify({ model: "m", messages: [], stream: true })).then(res => res.text()));
  assert.equal((await logged).event, "stream_incomplete");
  assert.equal(response.writableEnded, false);
  assert.equal(state.engine.usage.snapshot().totals.failed_calls, 1);
  await pending;
});
