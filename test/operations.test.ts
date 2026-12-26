import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { AddressInfo } from "node:net";
import { mkdtemp, mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RuntimeConfigStore } from "../src/runtimeConfig.js";
import { resolveModelPrice } from "../src/priceCatalog.js";
import { ModelRegistry } from "../src/modelRegistry.js";
import { UsageMeter } from "../src/usage.js";
import { createAppState, createHttpServer } from "../src/httpServer.js";
import { UpstreamClient } from "../src/upstream.js";

test("invalid runtime updates reject asynchronously and leave queued saves intact", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "llm-router-validation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  const store = new RuntimeConfigStore(path);
  const first = store.update({ routerModelId: "first" });
  await assert.rejects(() => store.update(JSON.parse('{"routerModelId":42}')), /must be a string or null/);
  assert.deepEqual(await first, { routerModelId: "first" });
  assert.deepEqual(store.get(), { routerModelId: "first" });
  await store.update({ routerModelId: "last" });
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { routerModelId: "last" });
});

test("a failed save preserves the active model and the next saves commit in order", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "llm-router-operations-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  const store = new RuntimeConfigStore(path);
  await store.update({ routerModelId: "first" });
  await rm(path);
  await mkdir(path); // Simulate a failed rename even when tests run as root.
  await assert.rejects(store.update({ routerModelId: "unsaved" }));
  assert.deepEqual(store.get(), { routerModelId: "first" });
  assert.deepEqual(await readdir(dir), ["config.json"]);
  await rmdir(path);
  const values = [{ routerModelId: "second" }, { routerModelId: "third" }, { routerModelId: "last" }];
  assert.deepEqual(await Promise.all(values.map((value) => store.update(value))), values);
  const reloaded = new RuntimeConfigStore(path);
  await reloaded.load();
  assert.deepEqual(reloaded.get(), values.at(-1));
  assert.deepEqual(store.get(), reloaded.get());
});

test("HTTP POST /admin/config write failure preserves original in-memory config and routing behavior", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "llm-router-http-save-fail-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configPath = join(dir, "config.json");
  const routerCalls: string[] = [];
  const upstream: UpstreamClient = {
    async listModels() {
      return [
        { id: "cheap-router", input_cost_per_million: 0.1, output_cost_per_million: 0.2 },
        { id: "first-router", input_cost_per_million: 1, output_cost_per_million: 2 },
        { id: "second-router", input_cost_per_million: 3, output_cost_per_million: 4 }
      ];
    },
    async chatCompletions(body) {
      if (body.response_format) {
        routerCalls.push(String(body.model));
        return {
          choices: [{ message: { content: JSON.stringify({ target_model: "cheap-router", confidence: 1, reason: "ok" }) } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 }
        };
      }
      return { choices: [{ message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
    },
    async chatCompletionsStream() {
      throw new Error("unused");
    }
  };

  const state = await createAppState(
    {
      port: 0,
      upstreamBaseUrl: "https://relay.invalid",
      upstreamApiKey: "test-only",
      runtimeConfigPath: configPath,
      upstreamTimeoutMs: 500,
      autoMaxAttempts: 2
    },
    upstream
  );
  const server = createHttpServer(state);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const firstSave = await fetch(`${baseUrl}/admin/config`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ router_model_id: "first-router" })
  });
  assert.equal(firstSave.status, 200);

  await rm(configPath);
  await mkdir(configPath);

  const failedSave = await fetch(`${baseUrl}/admin/config`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ router_model_id: "second-router" })
  });
  assert.equal(failedSave.status, 500);

  const current = await (await fetch(`${baseUrl}/admin/config`)).json() as {
    router_model_id: string | null;
    effective_router_model_id: string | null;
  };
  assert.equal(current.router_model_id, "first-router");
  assert.equal(current.effective_router_model_id, "first-router");

  const chat = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "hi" }] })
  });
  assert.equal(chat.status, 200);
  assert.deepEqual(routerCalls, ["first-router"]);
});

test("explicit per-million prices take precedence and preserve small values and zero", async () => {
  const stringPrice = resolveModelPrice({
    id: "relay", input_cost_per_million: "5e-4", output_cost_per_million: 0,
    pricing: { prompt: 1, completion: 2 }
  });
  assert.deepEqual(stringPrice, { inputUsdPer1MTokens: 0.0005, outputUsdPer1MTokens: 0, source: "upstream" });

  const numericLowModel = {
    id: "low-per-million",
    input_cost_per_million: 0.0005,
    output_cost_per_million: 0.0005
  };
  const numericPrice = resolveModelPrice(numericLowModel);
  assert.deepEqual(numericPrice, { inputUsdPer1MTokens: 0.0005, outputUsdPer1MTokens: 0.0005, source: "upstream" });
  assert.notEqual(numericPrice?.inputUsdPer1MTokens, 500);

  const meter = new UsageMeter(new ModelRegistry([numericLowModel]));
  await meter.json("answer", "low-per-million", async () => ({
    usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 }
  }));
  assert.ok(Math.abs((meter.snapshot().totals.known_estimate_usd ?? 0) - 0.001) < 1e-12);

  assert.equal(resolveModelPrice({ id: "relay", pricing: { prompt: "0.000001", completion: 1 } })?.inputUsdPer1MTokens, 1);
});

test("malformed, negative, and partial prices cannot win auto routing or bill as free", async () => {
  const invalid = [-1, "-0.01", -0.0005, "0.1junk", "Infinity", "", "0x1", "1e999", NaN, true, null, undefined];
  const models = [
    ...invalid.map((prompt, index) => ({ id: "bad-pricing-" + index, pricing: { prompt, completion: 0 } })),
    ...invalid.map((rate, index) => ({ id: "bad-per-million-" + index, input_cost_per_million: rate, output_cost_per_million: 0 })),
    { id: "partial-per-million", input_cost_per_million: 0.25 },
    { id: "partial-pricing", pricing: { prompt: 0.25 } },
    { id: "known", pricing: { prompt: "1", completion: 2 } }
  ];
  const registry = new ModelRegistry(models);
  assert.equal(registry.cheapestPricedModel()?.model.id, "known");
  assert.ok(registry.all().slice(0, -1).every((model) => model.price === undefined));

  const meter = new UsageMeter(registry);
  await meter.json("answer", "bad-per-million-0", async () => ({ usage: { prompt_tokens: 50, completion_tokens: 50 } }));
  await meter.json("answer", "partial-per-million", async () => ({ usage: { prompt_tokens: 50, completion_tokens: 50 } }));
  const { totals } = meter.snapshot();
  assert.equal(totals.calls, 2);
  assert.equal(totals.unpriced_calls, 2);
  assert.equal(totals.priced_calls, 0);
  assert.equal(totals.known_estimate_usd, null);
});

test("admin endpoints require ROUTER_API_KEY while /admin shell stays accessible", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "llm-router-auth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = await createAppState(
    {
      port: 0,
      upstreamBaseUrl: "https://relay.invalid",
      upstreamApiKey: "test-only",
      routerApiKey: "secret-admin-key",
      runtimeConfigPath: join(dir, "config.json"),
      upstreamTimeoutMs: 500,
      autoMaxAttempts: 2
    },
    {
      async listModels() {
        return [{ id: "m1", input_cost_per_million: 0.1, output_cost_per_million: 0.2 }];
      },
      async chatCompletions() {
        throw new Error("unused");
      },
      async chatCompletionsStream() {
        throw new Error("unused");
      }
    }
  );
  const server = createHttpServer(state);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  assert.equal((await fetch(`${baseUrl}/admin`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/health`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/admin/config`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/admin/usage`)).status, 401);
  assert.equal(
    (await fetch(`${baseUrl}/admin/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ router_model_id: "m1" })
    })).status,
    401
  );
  assert.equal(
    (await fetch(`${baseUrl}/admin/config`, {
      headers: { authorization: "Bearer wrong-key" }
    })).status,
    401
  );

  assert.equal(
    (await fetch(`${baseUrl}/health`, {
      headers: { authorization: "Bearer secret-admin-key" }
    })).status,
    200
  );
  assert.equal(
    (await fetch(`${baseUrl}/admin/usage`, {
      headers: { "x-router-api-key": "secret-admin-key" }
    })).status,
    200
  );
  assert.equal(
    (await fetch(`${baseUrl}/admin/config`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer secret-admin-key"
      },
      body: JSON.stringify({ router_model_id: "m1" })
    })).status,
    200
  );
});

test("independent stores racing on one path commit whole files and leave no temporary files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "llm-router-race-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  const values = Array.from({ length: 16 }, (_, i) => ({ routerModelId: "model-" + i }));
  assert.deepEqual(await Promise.all(values.map((value) => new RuntimeConfigStore(path).update(value))), values);
  const saved = await readFile(path, "utf8");
  assert.ok(values.some((value) => saved === JSON.stringify(value, null, 2) + "\n"));
  assert.deepEqual(await readdir(dir), ["config.json"]);
});

test("corrupt runtime configuration fails explicitly without exposing contents or losing active state", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "llm-router-corrupt-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  const store = new RuntimeConfigStore(path);
  await writeFile(path, '{"router_model_id":"  selected  "}');
  await store.load();
  for (const raw of ["private contents", "null", "[]", '{"routerModelId":42}']) {
    await writeFile(path, raw);
    await assert.rejects(store.load(), (error: Error) => {
      assert.match(error.message, /runtime/i);
      assert.doesNotMatch(error.message, /private contents/);
      return true;
    });
    assert.deepEqual(store.get(), { routerModelId: "selected" });
    assert.equal(await readFile(path, "utf8"), raw);
  }
  await store.update({ routerModelId: " " });
  await store.load();
  assert.deepEqual(store.get(), {});
});
