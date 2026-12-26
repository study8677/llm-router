import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, Server } from "node:http";
import { AddressInfo, createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

async function listen(server: Server, host?: string) {
  server.listen(0, host);
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

async function freePort() {
  const probe = createServer();
  const port = await listen(probe);
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function waitForRefusal(port: number) {
  const deadline = performance.now() + 3000;
  while (performance.now() < deadline) {
    const socket = createConnection(port, "127.0.0.1");
    try {
      await once(socket, "connect");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ECONNREFUSED") return;
      if (code !== "ECONNRESET") throw error;
    } finally {
      socket.destroy();
    }
    await delay(10);
  }
  assert.fail("server continued accepting connections after shutdown");
}

async function start(t: TestContext, relayPort: number, port: number, preload?: string, apiKey = "  private-key  ") {
  const cwd = await mkdtemp(join(tmpdir(), "llm-router-start-"));
  const args = import.meta.url.endsWith(".ts")
    ? ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../src/server.ts", import.meta.url))]
    : [fileURLToPath(new URL("../src/server.js", import.meta.url))];
  if (preload) args.unshift("--import", "data:text/javascript," + encodeURIComponent(preload));
  const child = spawn(process.execPath, args, {
    cwd,
    env: {
      TMPDIR: cwd,
      NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE,
      PORT: String(port), UPSTREAM_BASE_URL: "http://127.0.0.1:" + relayPort + "/private-path",
      UPSTREAM_API_KEY: apiKey, ROUTER_API_KEY: "local"
    }
  });
  const closed = once(child, "close");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
    await rm(cwd, { recursive: true, force: true });
  });
  let output = "";
  child.stdout.on("data", (data) => { output += data; });
  child.stderr.on("data", (data) => { output += data; });
  const started = once(child.stdout, "data");
  return { child, closed, started, logs: () => output };
}

test("a whitespace-only upstream key leaves the startup error readable", { timeout: 10000 }, async (t) => {
  const app = await start(t, 1, 8787, undefined, " ");
  assert.deepEqual(await app.closed, [1, null], app.logs());
  assert.match(app.logs(), /"request_id":"startup","event":"server_failed"/);
  assert.match(app.logs(), /Missing required environment variable: UPSTREAM_API_KEY/);
  assert.doesNotMatch(app.logs(), /\*\*\*/);
});

test("startup errors are logged safely and occupied ports exit with a failure code", { timeout: 10000 }, async (t) => {
  let reject = true;
  const relay = createServer((_req, res) => {
    if (reject) res.writeHead(401).end(JSON.stringify({ error: "invalid private-key Bearer hidden sk-1234567890ab" }));
    else res.end('{"data":[]}');
  });
  const port = await listen(relay);
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  for (const failure of [/invalid/, /EADDRINUSE/]) {
    const app = await start(t, port, port);
    assert.deepEqual(await app.closed, [1, null], app.logs());
    assert.match(app.logs(), /"request_id":"startup","event":"server_failed"/);
    assert.match(app.logs(), failure);
    assert.doesNotMatch(app.logs(), /private-key|hidden|sk-1234567890ab|Unhandled|ERR_SERVER_NOT_RUNNING/);
    reject = false;
  }
});

test("server failures scrub raw and trimmed keys before and after listening", { timeout: 10000 }, async (t) => {
  const relay = createServer((_req, res) => res.end('{"data":[]}'));
  const relayPort = await listen(relay, "127.0.0.1");
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  for (const phase of ["startup", "server"]) {
    // Inject an error outside the upstream client, which already sanitizes its own errors.
    const app = await start(t, relayPort, await freePort(), `
      import { Server } from "node:http";
      const listen = Server.prototype.listen;
      Server.prototype.listen = function (...args) {
        const fail = () => this.emit("error", new Error("raw[  private-key  ] trimmed[private-key]"));
        if ("${phase}" === "startup") return fail();
        this.once("listening", () => setImmediate(fail));
        return listen.apply(this, args);
      };
      process.on("exit", () => console.log("signals", process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")));
    `);
    assert.deepEqual(await app.closed, [1, null], app.logs());
    assert.ok(app.logs().includes(`"request_id":"${phase}","event":"server_failed"`), app.logs());
    assert.ok(app.logs().includes("raw[***] trimmed[***]"), app.logs());
    assert.doesNotMatch(app.logs(), /private-key|ERR_SERVER_NOT_RUNNING/);
    assert.match(app.logs(), /signals 0 0/);
  }
});

for (const [signal, stream] of [["SIGINT", false], ["SIGTERM", true]] as const) {
  test(`${signal} promptly drains in-flight keep-alive ${stream ? "SSE" : "JSON"} responses`, { timeout: 10000 }, async (t) => {
    const relay = createServer((req, res) => {
      if (req.method === "GET") res.end('{"data":[{"id":"m"}]}');
      else res.write(stream ? "data: first\n\n" : '{"ok":');
    });
    const relayPort = await listen(relay, "127.0.0.1");
    t.after(() => { relay.closeAllConnections(); relay.close(); });
    const port = await freePort();
    const app = await start(t, relayPort, port);
    await Promise.race([app.started, app.closed]);
    assert.match(app.logs(), /server_started/);
    assert.doesNotMatch(app.logs(), /private-path/);
    const request = once(relay, "request");
    const answer = fetch("http://127.0.0.1:" + port + "/v1/chat/completions", {
      method: "POST", headers: { authorization: "Bearer local" },
      body: JSON.stringify({ model: "m", messages: [], stream })
    });
    const [, res] = await request;
    // Ensure SSE headers are already on the wire when the signal arrives.
    if (stream) assert.equal((await answer).headers.get("connection"), "keep-alive");
    assert.ok(app.child.kill(signal));
    await waitForRefusal(port);
    const startTime = performance.now();
    res.end(stream ? "data: [DONE]\n\n" : "true}");
    const response = await answer;
    if (stream) {
      assert.equal(await response.text(), "data: first\n\ndata: [DONE]\n\n");
    } else {
      assert.equal(response.headers.get("connection"), "close");
      assert.deepEqual(await response.json(), { ok: true });
    }
    assert.deepEqual(await app.closed, [0, null], app.logs());
    const elapsed = performance.now() - startTime;
    assert.ok(elapsed < 1500, `shutdown took ${elapsed} ms after the response was released`);
    assert.match(app.logs(), /server_stopped/);
  });
}
