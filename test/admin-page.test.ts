import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { adminPageHtml } from "../src/adminPage.js";

function element() {
  return {
    value: "",
    checked: false,
    textContent: "",
    innerHTML: "",
    listeners: new Map<string, () => unknown>(),
    addEventListener(event: string, handler: () => unknown) {
      this.listeners.set(event, handler);
    },
    appendChild() {},
    append() {}
  };
}

async function loadAdmin() {
  const elements = new Map<string, ReturnType<typeof element>>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id)!;
  };
  const manual = { ...element(), value: "manual" };
  const automatic = { ...element(), value: "automatic" };
  const select = getElementById("routerModel");
  const requests: Array<{ router_model_id: string | null }> = [];
  let rejectSaves = false;
  let rejectLoads = false;
  const models = [{ id: "available-model" }];
  const config = {
    router_model_mode: "manual",
    router_model_id: "retired-model",
    configured_router_model_available: false,
    models
  };
  const script = adminPageHtml().match(/<script>([\s\S]+)<\/script>/)?.[1];
  assert.ok(script);
  runInNewContext(script, {
    document: {
      getElementById,
      createElement: element,
      querySelector: (selector: string) => {
        if (selector === 'input[name="mode"]:checked') return manual.checked ? manual : automatic;
        if (selector === 'input[value="manual"]') return manual;
        if (selector === 'input[value="automatic"]') return automatic;
        throw new Error("Unexpected selector: " + selector);
      }
    },
    localStorage: { getItem: () => null },
    fetch: async (url: string, options: { method?: string; body?: string }) => {
      if (url === "/admin/usage") return { ok: false };
      assert.equal(url, "/admin/config");
      if (options.method === "POST") {
        const body = JSON.parse(options.body!);
        requests.push(body);
        if (rejectSaves) throw new TypeError("fetch failed");
        return {
          ok: true,
          json: async () => ({
            ...config,
            router_model_mode: body.router_model_id ? "manual" : "automatic",
            router_model_id: body.router_model_id,
            configured_router_model_available: !!body.router_model_id
          })
        };
      }
      if (rejectLoads) throw new TypeError("fetch failed");
      return { ok: true, json: async () => config };
    }
  });
  await setImmediate();
  return {
    manual,
    automatic,
    select,
    requests,
    message: getElementById("message"),
    modelCount: getElementById("modelCount"),
    setLoadFailure: (value: boolean) => { rejectLoads = value; },
    refresh: () => getElementById("refreshButton").listeners.get("click")!(),
    setSaveFailure: (value: boolean) => { rejectSaves = value; },
    save: () => getElementById("saveButton").listeners.get("click")!()
  };
}

test("a failed refresh keeps the model selection until a successful retry", async () => {
  const page = await loadAdmin();
  assert.equal(page.modelCount.textContent, "1");
  page.select.value = "available-model";
  page.setLoadFailure(true);
  await page.refresh();
  assert.match(page.message.textContent, /读取配置失败.*重试/);
  assert.equal(page.manual.checked, true);
  assert.equal(page.select.value, "available-model");
  assert.equal(page.modelCount.textContent, "1");

  page.setLoadFailure(false);
  await page.refresh();
  // Reloading the saved, retired model restores its warning.
  assert.match(page.message.textContent, /请重新选择/);
  assert.doesNotMatch(page.message.textContent, /读取配置失败/);
  assert.deepEqual(page.requests, []);
});

test("admin does not send an update when the saved manual model is unavailable", async () => {
  const page = await loadAdmin();
  assert.equal(page.manual.checked, true);
  assert.match(page.message.textContent, /请重新选择/);
  // A real select returns an empty string after being assigned an unknown option.
  page.select.value = "";
  await page.save();
  assert.deepEqual(page.requests, []);
  assert.equal(page.manual.checked, true);
  assert.match(page.message.textContent, /请选择/);
});

test("admin can save a replacement for an unavailable manual model", async () => {
  const page = await loadAdmin();
  page.select.value = "available-model";
  await page.save();
  assert.deepEqual(page.requests, [{ router_model_id: "available-model" }]);
});

test("admin can still explicitly switch to automatic mode", async () => {
  const page = await loadAdmin();
  page.manual.checked = false;
  page.automatic.checked = true;
  page.select.value = "";
  await page.save();
  assert.deepEqual(page.requests, [{ router_model_id: null }]);
});


test("admin replaces the saved message when a save loses its connection", async () => {
  const page = await loadAdmin();
  page.select.value = "available-model";
  await page.save();
  assert.match(page.message.textContent, /已保存/);
  page.setSaveFailure(true);
  await page.save();
  assert.match(page.message.textContent, /未确认/);
  assert.doesNotMatch(page.message.textContent, /已保存/);
  assert.equal(page.manual.checked, true);
  assert.equal(page.select.value, "available-model");
  page.setSaveFailure(false);
  await page.save();
  assert.match(page.message.textContent, /已保存/);
  assert.deepEqual(page.requests, [
    { router_model_id: "available-model" },
    { router_model_id: "available-model" },
    { router_model_id: "available-model" }
  ]);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function loadAdminWithHealth(
  healthHandler: () => Promise<{ ok: boolean; status: number; json?: () => Promise<unknown> }>
) {
  const elements = new Map<string, ReturnType<typeof element>>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) elements.set(id, { ...element(), hidden: false } as ReturnType<typeof element>);
    return elements.get(id)!;
  };
  const manual = { ...element(), value: "manual" };
  const automatic = { ...element(), value: "automatic" };
  const config = {
    router_model_mode: "automatic",
    router_model_id: null,
    configured_router_model_available: true,
    models: [{ id: "available-model" }]
  };
  const script = adminPageHtml().match(/<script>([\s\S]+)<\/script>/)?.[1];
  assert.ok(script);
  runInNewContext(script, {
    document: {
      getElementById,
      createElement: element,
      querySelector: (selector: string) => {
        if (selector === 'input[name="mode"]:checked') return manual.checked ? manual : automatic;
        if (selector === 'input[value="manual"]') return manual;
        if (selector === 'input[value="automatic"]') return automatic;
        throw new Error("Unexpected selector: " + selector);
      }
    },
    localStorage: { getItem: () => null },
    fetch: async (url: string) => {
      if (url === "/health") return healthHandler();
      if (url === "/admin/usage") return { ok: false };
      assert.equal(url, "/admin/config");
      return { ok: true, json: async () => config };
    }
  });
  await setImmediate();
  return {
    healthStatus: getElementById("healthStatus"),
    checkHealth: () => getElementById("checkHealth").listeners.get("click")!()
  };
}

test("health check displays result for a single request", async () => {
  const page = await loadAdminWithHealth(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ status: "ok", models: 3 })
  }));
  await page.checkHealth();
  assert.match(page.healthStatus.textContent, /运行中.*3/);
});

test("health check ignores an older 503 after a newer healthy response", async () => {
  const first = deferred<{ ok: boolean; status: number }>();
  const second = deferred<{ ok: boolean; status: number; json: () => Promise<unknown> }>();
  const queue = [first.promise, second.promise];
  const page = await loadAdminWithHealth(() => queue.shift()!);

  const p1 = page.checkHealth();
  const p2 = page.checkHealth();
  second.resolve({ ok: true, status: 200, json: async () => ({ status: "ok", models: 5 }) });
  await p2;
  assert.match(page.healthStatus.textContent, /运行中.*5/);

  first.resolve({ ok: false, status: 503 });
  await p1;
  assert.match(page.healthStatus.textContent, /运行中.*5/);
});

test("health check ignores an older healthy response after a newer 503", async () => {
  const first = deferred<{ ok: boolean; status: number; json: () => Promise<unknown> }>();
  const second = deferred<{ ok: boolean; status: number }>();
  const queue = [first.promise, second.promise];
  const page = await loadAdminWithHealth(() => queue.shift()!);

  const p1 = page.checkHealth();
  const p2 = page.checkHealth();
  second.resolve({ ok: false, status: 503 });
  await p2;
  assert.match(page.healthStatus.textContent, /健康检查失败/);

  first.resolve({ ok: true, status: 200, json: async () => ({ status: "ok", models: 7 }) });
  await p1;
  assert.match(page.healthStatus.textContent, /健康检查失败/);
});

test("health check ignores an older slow response json body after a newer response", async () => {
  const firstJson = deferred<{ status: string; models: number }>();
  const secondJson = deferred<{ status: string; models: number }>();
  const queue = [
    Promise.resolve({ ok: true, status: 200, json: () => firstJson.promise }),
    Promise.resolve({ ok: true, status: 200, json: () => secondJson.promise })
  ];
  const page = await loadAdminWithHealth(() => queue.shift()!);

  const p1 = page.checkHealth();
  const p2 = page.checkHealth();
  secondJson.resolve({ status: "ok", models: 2 });
  await p2;
  assert.match(page.healthStatus.textContent, /运行中.*2/);

  firstJson.resolve({ status: "ok", models: 99 });
  await p1;
  assert.match(page.healthStatus.textContent, /运行中.*2/);
});

test("usage dashboard distinguishes null, zero, sub-microdollar, and rounded estimates", async () => {
  interface MockNode {
    value: string;
    checked: boolean;
    hidden: boolean;
    textContent: string;
    innerHTML: string;
    children: MockNode[];
    listeners: Map<string, () => unknown>;
    addEventListener(event: string, handler: () => unknown): void;
    appendChild(child: MockNode): void;
    append(child: MockNode): void;
    replaceChildren(): void;
  }
  const mkNode = (): MockNode => {
    const node: MockNode = {
      value: "",
      checked: false,
      hidden: false,
      textContent: "",
      innerHTML: "",
      children: [],
      listeners: new Map<string, () => unknown>(),
      addEventListener(event: string, handler: () => unknown) {
        this.listeners.set(event, handler);
      },
      appendChild(child: MockNode) {
        this.children.push(child);
      },
      append(child: MockNode) {
        this.children.push(child);
      },
      replaceChildren() {
        this.children = [];
      }
    };
    return node;
  };

  const cases: Array<{ estimate: number | null; expected: string }> = [
    { estimate: null, expected: "—" },
    { estimate: 0, expected: "$0.000000" },
    { estimate: 0.0000004, expected: "< $0.000001" },
    { estimate: 0.000001, expected: "$0.000001" },
    { estimate: 0.0000018, expected: "$0.000002" }
  ];

  const script = adminPageHtml().match(/<script>([\s\S]+)<\/script>/)?.[1];
  assert.ok(script);

  for (const { estimate, expected } of cases) {
    const elements = new Map<string, ReturnType<typeof mkNode>>();
    const getElementById = (id: string) => {
      if (!elements.has(id)) elements.set(id, mkNode());
      return elements.get(id)!;
    };
    const manual = { ...mkNode(), value: "manual" };
    const automatic = { ...mkNode(), value: "automatic" };
    runInNewContext(script, {
      document: {
        getElementById,
        createElement: mkNode,
        querySelector: (selector: string) => {
          if (selector === 'input[name="mode"]:checked') return manual.checked ? manual : automatic;
          if (selector === 'input[value="manual"]') return manual;
          if (selector === 'input[value="automatic"]') return automatic;
          throw new Error("Unexpected selector: " + selector);
        }
      },
      localStorage: { getItem: () => null },
      fetch: async (url: string) => {
        if (url === "/admin/config") {
          return {
            ok: true,
            json: async () => ({
              router_model_mode: "automatic",
              router_model_id: null,
              configured_router_model_available: true,
              models: [{ id: "m1" }]
            })
          };
        }
        assert.equal(url, "/admin/usage");
        return {
          ok: true,
          json: async () => ({
            since: "2026-12-22T00:00:00.000Z",
            totals: {
              calls: 1,
              failed_calls: 0,
              priced_calls: estimate === null ? 0 : 1,
              unpriced_calls: estimate === null ? 1 : 0,
              missing_usage_calls: 0,
              known_estimate_usd: estimate
            },
            by_model: [
              {
                stage: "answer",
                model: "m1",
                calls: 1,
                failed_calls: 0,
                priced_calls: estimate === null ? 0 : 1,
                unpriced_calls: estimate === null ? 1 : 0,
                prompt_tokens: 100,
                completion_tokens: 50,
                price_source: estimate === null ? "unknown" : "catalog",
                known_estimate_usd: estimate
              }
            ]
          })
        };
      }
    });
    await setImmediate();
    assert.equal(getElementById("estimate").textContent, expected, `total for ${String(estimate)}`);
    const rows = getElementById("usageRows").children;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].children.at(-1)?.textContent, expected, `row for ${String(estimate)}`);
    assert.equal(getElementById("usageContent").hidden, false);
  }
});
