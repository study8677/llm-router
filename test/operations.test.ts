import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RuntimeConfigStore } from "../src/runtimeConfig.js";
import { resolveModelPrice } from "../src/priceCatalog.js";
import { ModelRegistry } from "../src/modelRegistry.js";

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

test("explicit per-million prices take precedence and preserve small values and zero", () => {
  const price = resolveModelPrice({
    id: "relay", input_cost_per_million: "5e-4", output_cost_per_million: 0,
    pricing: { prompt: 1, completion: 2 }
  });
  assert.deepEqual(price, { inputUsdPer1MTokens: 0.0005, outputUsdPer1MTokens: 0, source: "upstream" });
  assert.equal(resolveModelPrice({ id: "relay", pricing: { prompt: "0.000001", completion: 1 } })?.inputUsdPer1MTokens, 1);
});

test("malformed and negative relay prices cannot win the automatic routing slot", () => {
  const invalid = [-1, "-0.01", "0.1junk", "Infinity", "", "0x1", "1e999", NaN, true, undefined];
  const registry = new ModelRegistry([
    ...invalid.map((prompt, index) => ({ id: "bad-" + index, pricing: { prompt, completion: 0 } })),
    { id: "known", pricing: { prompt: "1", completion: 2 } }
  ]);
  assert.equal(registry.cheapestPricedModel()?.model.id, "known");
  assert.ok(registry.all().slice(0, -1).every((model) => model.price === undefined));
});
