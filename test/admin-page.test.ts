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

test("configuration feedback has a persistent, polite, atomic status region", () => {
  const message = adminPageHtml().match(/<[^<>]*\sid="message"[^<>]*>/)?.[0];
  assert.ok(message);
  assert.match(message, /\srole="status"/);
  assert.match(message, /\saria-live="polite"/);
  assert.match(message, /\saria-atomic="true"/);
});

test("the routing mode radios share a group named by its visible label", () => {
  const html = adminPageHtml();
  const group = html.match(/<div\b[^>]*\srole="radiogroup"[^>]*>[\s\S]*?<\/div>/)?.[0];
  assert.ok(group);
  assert.match(group, /<div\b[^>]*\saria-labelledby="routing-mode-label"/);
  assert.match(html, /<span\b[^>]*\sid="routing-mode-label"[^>]*>选择方式<\/span>/);
  assert.match(group, /<label\b[^>]*>\s*<input type="radio" name="mode" value="automatic" checked>/);
  assert.match(group, /<label\b[^>]*>\s*<input type="radio" name="mode" value="manual">/);
});

test("the routing model selector is described by its unique visible hint", () => {
  const html = adminPageHtml();
  const select = html.match(/<select\b[^>]*\sid="routerModel"[^>]*>/)?.[0];
  assert.ok(select);
  assert.match(select, /\saria-describedby="router-model-hint"/);
  assert.equal(html.match(/\sid="router-model-hint"/g)?.length, 1);
  assert.match(html, /<div\b[^>]*\sid="router-model-hint"[^>]*>路由模型只输出 JSON 决策，不直接回答用户。最终回答仍会单独调用目标模型。<\/div>/);
});

test("the native usage table is inside a named, keyboard-focusable region", () => {
  const wrapper = adminPageHtml().match(/(<div\b[^>]*\sclass="usage-scroll"[^>]*>)\s*<table\b/)?.[1];
  assert.ok(wrapper);
  assert.match(wrapper, /\srole="region"/);
  assert.match(wrapper, /\saria-label="[^"]+"/);
  assert.match(wrapper, /\stabindex="0"/);
});

test("admin replaces the validation message after a valid manual selection is saved", async () => {
  const page = await loadAdmin();
  assert.equal(page.manual.checked, true);
  assert.match(page.message.textContent, /请重新选择/);
  // A real select returns an empty string after being assigned an unknown option.
  page.select.value = "";
  await page.save();
  assert.deepEqual(page.requests, []);
  assert.equal(page.manual.checked, true);
  assert.match(page.message.textContent, /请选择/);
  page.select.value = "available-model";
  await page.save();
  assert.match(page.message.textContent, /已保存/);
  assert.doesNotMatch(page.message.textContent, /请选择/);
  assert.equal(page.manual.checked, true);
  assert.equal(page.select.value, "available-model");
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

test("admin clears the saved message when a 200 save response body cannot be decoded", async () => {
  const elements = new Map<string, ReturnType<typeof element>>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id)!;
  };
  const manual = { ...element(), value: "manual" };
  const automatic = { ...element(), value: "automatic" };
  const select = getElementById("routerModel");
  const message = getElementById("message");
  const requests: Array<{ router_model_id: string | null }> = [];
  const models = [{ id: "model-a" }, { id: "model-b" }];
  const config = {
    router_model_mode: "manual",
    router_model_id: "model-a",
    configured_router_model_available: true,
    models
  };
  let corruptNextSaveBody = false;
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
        if (corruptNextSaveBody) {
          corruptNextSaveBody = false;
          return {
            ok: true,
            status: 200,
            json: async () => {
              throw new SyntaxError("Unexpected token < in JSON");
            }
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...config,
            router_model_mode: body.router_model_id ? "manual" : "automatic",
            router_model_id: body.router_model_id,
            configured_router_model_available: !!body.router_model_id
          })
        };
      }
      return { ok: true, status: 200, json: async () => config };
    }
  });
  await setImmediate();
  const save = () => getElementById("saveButton").listeners.get("click")!();

  select.value = "model-a";
  await save();
  assert.match(message.textContent, /已保存/);

  select.value = "model-b";
  corruptNextSaveBody = true;
  await save();
  assert.match(message.textContent, /未确认/);
  assert.doesNotMatch(message.textContent, /已保存/);
  assert.equal(manual.checked, true);
  assert.equal(select.value, "model-b");
  assert.deepEqual(requests, [
    { router_model_id: "model-a" },
    { router_model_id: "model-b" }
  ]);

  await save();
  assert.match(message.textContent, /已保存/);
  assert.equal(select.value, "model-b");
  assert.deepEqual(requests, [
    { router_model_id: "model-a" },
    { router_model_id: "model-b" },
    { router_model_id: "model-b" }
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


interface UsageNode {
  value: string;
  checked: boolean;
  hidden: boolean;
  textContent: string;
  innerHTML: string;
  children: UsageNode[];
  listeners: Map<string, () => unknown>;
  addEventListener(event: string, handler: () => unknown): void;
  appendChild(child: UsageNode): void;
  append(child: UsageNode): void;
  replaceChildren(): void;
}

type UsageFetchResult = { ok: boolean; json: () => Promise<unknown> };

function usageNode(): UsageNode {
  return {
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
    appendChild(child: UsageNode) {
      this.children.push(child);
    },
    append(child: UsageNode) {
      this.children.push(child);
    },
    replaceChildren() {
      this.children = [];
    }
  };
}

function usageSnapshot(calls: number, model: string, missing = 0, unpriced = 0) {
  return {
    since: "2026-12-22T00:00:00.000Z",
    totals: {
      calls,
      failed_calls: calls > 0 ? 1 : 0,
      priced_calls: calls - unpriced,
      unpriced_calls: unpriced,
      missing_usage_calls: missing,
      known_estimate_usd: calls > 0 ? calls * 0.25 : null
    },
    by_model: calls > 0 ? [{
      stage: "answer",
      model,
      calls,
      failed_calls: 1,
      priced_calls: calls - unpriced,
      unpriced_calls: unpriced,
      prompt_tokens: 100 * calls,
      completion_tokens: 50 * calls,
      price_source: unpriced > 0 ? "unknown" : "catalog",
      known_estimate_usd: calls * 0.25
    }] : []
  };
}

async function loadAdminWithUsage(usageHandler: () => Promise<UsageFetchResult>) {
  const elements = new Map<string, UsageNode>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) elements.set(id, usageNode());
    return elements.get(id)!;
  };
  const manual = { ...usageNode(), value: "manual" };
  const automatic = { ...usageNode(), value: "automatic" };
  const script = adminPageHtml().match(/<script>([\s\S]+)<\/script>/)?.[1];
  assert.ok(script);
  runInNewContext(script, {
    document: {
      getElementById,
      createElement: usageNode,
      querySelector: (selector: string) => {
        if (selector === 'input[name="mode"]:checked') return manual.checked ? manual : automatic;
        if (selector === 'input[value="manual"]') return manual;
        if (selector === 'input[value="automatic"]') return automatic;
        throw new Error("Unexpected selector: " + selector);
      }
    },
    localStorage: { getItem: () => null },
    fetch: async (url: string) => {
      if (url === "/health") return { ok: true, status: 200, json: async () => ({ status: "ok", models: 1 }) };
      if (url === "/admin/usage") return usageHandler();
      assert.equal(url, "/admin/config");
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
  });
  await setImmediate();
  return {
    usageContent: getElementById("usageContent"),
    usageStatus: getElementById("usageStatus"),
    callCount: getElementById("callCount"),
    failedCount: getElementById("failedCount"),
    pricedCount: getElementById("pricedCount"),
    estimate: getElementById("estimate"),
    usageRows: getElementById("usageRows"),
    refreshUsage: (): Promise<void> => getElementById("refreshUsage").listeners.get("click")!() as Promise<void>
  };
}

function assertLatestUsage(
  page: Awaited<ReturnType<typeof loadAdminWithUsage>>,
  calls: number,
  model: string,
  status: string
) {
  assert.equal(String(page.callCount.textContent), String(calls));
  assert.equal(String(page.failedCount.textContent), "1");
  assert.equal(page.pricedCount.textContent, `${calls - 2} / ${calls}`);
  assert.equal(page.estimate.textContent, `$${(calls * 0.25).toFixed(6)}`);
  assert.equal(page.usageRows.children.length, 1);
  assert.equal(page.usageRows.children[0].children[1].textContent, model);
  assert.equal(page.usageContent.hidden, false);
  assert.equal(page.usageStatus.textContent, status);
}

test("usage dashboard shows missing usage and unpriced calls for each model", async () => {
  const row = (model: string, missing: number, unpriced: number) => ({
    stage: "answer", model, calls: 2, failed_calls: 0, priced_calls: 0,
    missing_usage_calls: missing, unpriced_calls: unpriced,
    prompt_tokens: 0, completion_tokens: 0, price_source: null, known_estimate_usd: null
  });
  const snapshot = {
    since: "2026-12-22T00:00:00.000Z",
    totals: { calls: 4, failed_calls: 0, priced_calls: 0, missing_usage_calls: 1, unpriced_calls: 3, known_estimate_usd: null },
    by_model: [row("a", 1, 1), row("b", 0, 2)]
  };
  const page = await loadAdminWithUsage(async () => ({ ok: true, json: async () => snapshot }));
  const counts = () => page.usageRows.children.map(({ children }) =>
    [children[1], children[6], children[7]].map(cell => String(cell?.textContent)));
  const totals = page.usageStatus.textContent;
  assert.match(totals, /缺少用量 1 次，有用量但缺价格 3 次/);
  assert.deepEqual(counts(), [["a", "1", "1"], ["b", "0", "2"]]);

  snapshot.by_model = [row("a", 0, 2), row("b", 1, 1)];
  await page.refreshUsage();
  assert.deepEqual(counts(), [["a", "0", "2"], ["b", "1", "1"]]);
  assert.equal(page.usageStatus.textContent, totals);
  assert.equal(page.pricedCount.textContent, "0 / 4");
  assert.equal(page.estimate.textContent, "—");
});

test("usage dashboard ignores an older successful response after a newer refresh", async () => {
  const first = deferred<UsageFetchResult>();
  const second = deferred<UsageFetchResult>();
  const queue = [first.promise, second.promise];
  const page = await loadAdminWithUsage(() => queue.shift()!);

  const refresh = page.refreshUsage();
  second.resolve({ ok: true, json: async () => usageSnapshot(9, "new-model", 1, 2) });
  await refresh;
  const latestStatus = page.usageStatus.textContent;
  assertLatestUsage(page, 9, "new-model", latestStatus);

  first.resolve({ ok: true, json: async () => usageSnapshot(1, "old-model", 7, 8) });
  await setImmediate();
  assertLatestUsage(page, 9, "new-model", latestStatus);
});

test("usage dashboard ignores an older failed response after a newer refresh", async () => {
  const first = deferred<UsageFetchResult>();
  const second = deferred<UsageFetchResult>();
  const queue = [first.promise, second.promise];
  const page = await loadAdminWithUsage(() => queue.shift()!);

  const refresh = page.refreshUsage();
  second.resolve({ ok: true, json: async () => usageSnapshot(9, "new-model", 1, 2) });
  await refresh;
  const latestStatus = page.usageStatus.textContent;
  assertLatestUsage(page, 9, "new-model", latestStatus);

  first.reject(new Error("network failed"));
  await setImmediate();
  assertLatestUsage(page, 9, "new-model", latestStatus);
});

test("usage dashboard keeps a newer empty snapshot when an older populated response resolves later", async () => {
  const first = deferred<UsageFetchResult>();
  const second = deferred<UsageFetchResult>();
  const queue = [first.promise, second.promise];
  const page = await loadAdminWithUsage(() => queue.shift()!);

  const refresh = page.refreshUsage();
  second.resolve({ ok: true, json: async () => usageSnapshot(0, "none") });
  await refresh;
  const emptyStatus = page.usageStatus.textContent;
  assert.ok(emptyStatus.length > 0);
  assert.equal(page.usageContent.hidden, true);
  assert.equal(page.callCount.textContent, "");
  assert.equal(page.usageRows.children.length, 0);

  first.resolve({ ok: true, json: async () => usageSnapshot(1, "old-model", 7, 8) });
  await setImmediate();
  assert.equal(page.usageStatus.textContent, emptyStatus);
  assert.equal(page.usageContent.hidden, true);
  assert.equal(page.callCount.textContent, "");
  assert.equal(page.usageRows.children.length, 0);
});

interface ConfigFetchResult {
  ok: boolean;
  status?: number;
  json: () => Promise<{
    router_model_mode: "manual" | "automatic";
    router_model_id: string | null;
    configured_router_model_available: boolean;
    models: Array<{ id: string }>;
  }>;
}

function configSnapshot(modelId: string) {
  return {
    router_model_mode: "manual" as const,
    router_model_id: modelId,
    configured_router_model_available: true,
    models: [{ id: "model-a" }, { id: "model-b" }, { id: "model-c" }]
  };
}

async function loadAdminForConfigRace(
  getConfig: () => Promise<ConfigFetchResult>,
  postConfig: (body: { router_model_id: string | null }) => Promise<ConfigFetchResult>
) {
  const elements = new Map<string, ReturnType<typeof element>>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id)!;
  };
  const manual = { ...element(), value: "manual" };
  const automatic = { ...element(), value: "automatic" };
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
    fetch: async (url: string, options: { method?: string; body?: string } = {}) => {
      if (url === "/admin/usage") return { ok: false };
      if (url === "/health") return { ok: true, status: 200, json: async () => ({ status: "ok", models: 3 }) };
      assert.equal(url, "/admin/config");
      if (options.method === "POST") return postConfig(JSON.parse(options.body!));
      return getConfig();
    }
  });
  await setImmediate();
  return {
    manual,
    automatic,
    select: getElementById("routerModel"),
    message: getElementById("message"),
    effectiveModel: getElementById("effectiveModel"),
    editModel: (value: string) => {
      const select = getElementById("routerModel");
      select.value = value;
      select.listeners.get("change")?.();
    },
    editMode: (mode: "manual" | "automatic") => {
      manual.checked = mode === "manual";
      automatic.checked = mode === "automatic";
      (manual.checked ? manual : automatic).listeners.get("change")?.();
    },
    refresh: () => getElementById("refreshButton").listeners.get("click")!(),
    save: () => getElementById("saveButton").listeners.get("click")!()
  };
}

test("stale config refresh response after save does not revert saved model, and a fresh refresh wins", async () => {
  const stale = deferred<ConfigFetchResult>();
  const fresh = deferred<ConfigFetchResult>();
  const getQueue = [Promise.resolve<ConfigFetchResult>({ ok: true, json: async () => configSnapshot("model-a") }), stale.promise, fresh.promise];
  const page = await loadAdminForConfigRace(
    () => getQueue.shift()!,
    async (body) => ({ ok: true, json: async () => configSnapshot(body.router_model_id!) })
  );

  const inFlightRefresh = page.refresh();
  page.manual.checked = true;
  page.select.value = "model-b";
  await page.save();
  assert.equal(page.select.value, "model-b");
  assert.equal(page.manual.checked, true);

  stale.resolve({ ok: true, json: async () => configSnapshot("model-a") });
  await inFlightRefresh;
  await setImmediate();
  assert.equal(page.select.value, "model-b");
  assert.equal(page.manual.checked, true);

  const nextRefresh = page.refresh();
  fresh.resolve({ ok: true, json: async () => configSnapshot("model-c") });
  await nextRefresh;
  assert.equal(page.select.value, "model-c");
  assert.equal(page.manual.checked, true);
});

test("stale config refresh finishing JSON parsing after save does not revert saved model", async () => {
  const staleJson = deferred<ReturnType<typeof configSnapshot>>();
  const getQueue = [
    Promise.resolve<ConfigFetchResult>({ ok: true, json: async () => configSnapshot("model-a") }),
    Promise.resolve<ConfigFetchResult>({ ok: true, json: () => staleJson.promise })
  ];
  const page = await loadAdminForConfigRace(
    () => getQueue.shift()!,
    async (body) => ({ ok: true, json: async () => configSnapshot(body.router_model_id!) })
  );

  const inFlightRefresh = page.refresh();
  await setImmediate();
  page.manual.checked = true;
  page.select.value = "model-b";
  await page.save();
  assert.equal(page.select.value, "model-b");

  staleJson.resolve(configSnapshot("model-a"));
  await inFlightRefresh;
  await setImmediate();
  assert.equal(page.select.value, "model-b");
  assert.equal(page.manual.checked, true);
});

test("stale config refresh failure after save preserves saved model and status message", async () => {
  const stale = deferred<ConfigFetchResult>();
  const getQueue = [Promise.resolve<ConfigFetchResult>({ ok: true, json: async () => configSnapshot("model-a") }), stale.promise];
  const page = await loadAdminForConfigRace(
    () => getQueue.shift()!,
    async (body) => ({ ok: true, json: async () => configSnapshot(body.router_model_id!) })
  );

  const inFlightRefresh = page.refresh();
  page.manual.checked = true;
  page.select.value = "model-b";
  await page.save();
  const savedMessage = page.message.textContent;
  assert.equal(page.select.value, "model-b");

  stale.reject(new TypeError("fetch failed"));
  await inFlightRefresh;
  await setImmediate();
  assert.equal(page.select.value, "model-b");
  assert.equal(page.message.textContent, savedMessage);
});

for (const outcome of ["success", "invalid JSON", "HTTP error", "network error"] as const) {
  test("a late save " + outcome + " cannot overwrite a newer confirmed save", async () => {
    const older = deferred<ConfigFetchResult>();
    const body = deferred<ReturnType<typeof configSnapshot>>();
    const page = await loadAdminForConfigRace(
      async () => ({ ok: true, json: async () => configSnapshot("model-a") }),
      async ({ router_model_id }) => router_model_id === "model-a"
        ? older.promise
        : { ok: true, json: async () => configSnapshot("model-b") }
    );

    const first = page.save();
    if (outcome !== "network error") {
      older.resolve({ ok: outcome !== "HTTP error", json: () => body.promise });
      await setImmediate();
    }
    page.select.value = "model-b";
    await page.save();
    const saved = page.message.textContent;
    assert.match(saved, /已保存/);

    if (outcome === "network error") older.reject(new TypeError("fetch failed"));
    else if (outcome === "invalid JSON") body.reject(new SyntaxError("invalid JSON"));
    else body.resolve(configSnapshot("model-a"));
    await first;
    assert.equal(page.select.value, "model-b");
    assert.equal(page.message.textContent, saved);
  });
}


test("a confirmed save preserves an unsaved model selected during the request", async () => {
  const pending = deferred<ConfigFetchResult>();
  const requests: Array<{ router_model_id: string | null }> = [];
  const page = await loadAdminForConfigRace(
    async () => ({ ok: true, json: async () => ({ ...configSnapshot("model-c"), effective_router_model_id: "model-c" }) }),
    async (body) => {
      requests.push(body);
      return requests.length === 1 ? pending.promise : { ok: true, json: async () => ({ ...configSnapshot(body.router_model_id!), effective_router_model_id: body.router_model_id }) };
    }
  );
  page.editModel("model-a");
  const saving = page.save();
  page.editModel("model-b");
  pending.resolve({ ok: true, json: async () => ({ ...configSnapshot("model-a"), effective_router_model_id: "model-a" }) });
  await saving;
  assert.equal(page.select.value, "model-b");
  assert.equal(page.manual.checked, true);
  assert.equal(page.effectiveModel.textContent, "model-a");
  assert.match(page.message.textContent, /未保存/);
  assert.deepEqual(requests, [{ router_model_id: "model-a" }]);

  await page.save();
  assert.equal(page.select.value, "model-b");
  assert.equal(page.effectiveModel.textContent, "model-b");
  assert.match(page.message.textContent, /已保存/);
  assert.deepEqual(requests, [{ router_model_id: "model-a" }, { router_model_id: "model-b" }]);
});

test("a confirmed save preserves a change to automatic mode during response decoding", async () => {
  const body = deferred<ReturnType<typeof configSnapshot>>();
  const page = await loadAdminForConfigRace(
    async () => ({ ok: true, json: async () => configSnapshot("model-c") }),
    async () => ({ ok: true, json: () => body.promise })
  );
  page.editModel("model-a");
  const saving = page.save();
  await setImmediate();
  page.editMode("automatic");
  body.resolve(configSnapshot("model-a"));
  await saving;
  assert.equal(page.automatic.checked, true);
  assert.match(page.message.textContent, /未保存/);
});

test("an ordinary confirmed save is marked unsaved after subsequent form edits", async () => {
  const page = await loadAdminForConfigRace(
    async () => ({ ok: true, json: async () => configSnapshot("model-a") }),
    async (body) => ({ ok: true, json: async () => configSnapshot(body.router_model_id!) })
  );
  await page.save();
  assert.match(page.message.textContent, /已保存/);
  page.editModel("model-b");
  assert.match(page.message.textContent, /未保存/);
  assert.doesNotMatch(page.message.textContent, /已保存/);
  page.editModel("model-a");
  assert.doesNotMatch(page.message.textContent, /未保存/);
  page.editMode("automatic");
  assert.match(page.message.textContent, /未保存/);
});

test("reverting to the submitted selection while saving produces a normal confirmation", async () => {
  const pending = deferred<ConfigFetchResult>();
  const page = await loadAdminForConfigRace(
    async () => ({ ok: true, json: async () => configSnapshot("model-c") }),
    async () => pending.promise
  );
  page.editModel("model-a");
  const saving = page.save();
  page.editModel("model-b");
  page.editModel("model-a");
  pending.resolve({ ok: true, json: async () => configSnapshot("model-a") });
  await saving;
  assert.equal(page.select.value, "model-a");
  assert.match(page.message.textContent, /已保存/);
});

test("an explicit refresh discards the draft instead of restoring it on save completion", async () => {
  const pending = deferred<ConfigFetchResult>();
  const page = await loadAdminForConfigRace(
    async () => ({ ok: true, json: async () => configSnapshot("model-c") }),
    async () => pending.promise
  );
  page.editModel("model-a");
  const saving = page.save();
  page.editModel("model-b");
  await page.refresh();
  assert.equal(page.select.value, "model-c");
  pending.resolve({ ok: true, json: async () => configSnapshot("model-a") });
  await saving;
  assert.equal(page.select.value, "model-a");
  assert.match(page.message.textContent, /已保存/);
});

test("refresh retains a newer model edit, including when an earlier save then completes", async () => {
  const refreshing = deferred<ConfigFetchResult>();
  const saving = deferred<ConfigFetchResult>();
  const reads = [Promise.resolve<ConfigFetchResult>({ ok: true, json: async () => configSnapshot("model-a") }), refreshing.promise];
  const page = await loadAdminForConfigRace(() => reads.shift()!, () => saving.promise);
  const save = page.save();
  const refresh = page.refresh();
  page.editModel("model-b");
  refreshing.resolve({ ok: true, json: async () => ({ ...configSnapshot("model-c"), effective_router_model_id: "model-c" }) });
  await refresh;
  assert.equal(page.select.value, "model-b");
  assert.equal(page.effectiveModel.textContent, "model-c");
  assert.match(page.message.textContent, /未保存/);

  saving.resolve({ ok: true, json: async () => configSnapshot("model-a") });
  await save;
  assert.equal(page.select.value, "model-b");
  assert.match(page.message.textContent, /未保存/);
});

test("refresh clears the unsaved notice when an edit made during decoding matches its response", async () => {
  const decoding = deferred<ReturnType<typeof configSnapshot>>();
  const reads = [
    { ok: true, json: async () => configSnapshot("model-a") },
    { ok: true, json: () => decoding.promise }
  ];
  const page = await loadAdminForConfigRace(async () => reads.shift()!, async () => assert.fail("unexpected save"));
  const refresh = page.refresh();
  await setImmediate();
  page.editModel("model-b");
  assert.match(page.message.textContent, /未保存/);
  decoding.resolve(configSnapshot("model-b"));
  await refresh;
  assert.equal(page.select.value, "model-b");
  assert.doesNotMatch(page.message.textContent, /未保存/);
});

test("a matching refresh preserves the newer selection when an earlier save finishes", async () => {
  const refreshing = deferred<ConfigFetchResult>();
  const saving = deferred<ConfigFetchResult>();
  const reads = [Promise.resolve<ConfigFetchResult>({ ok: true, json: async () => configSnapshot("model-b") }), refreshing.promise];
  const page = await loadAdminForConfigRace(() => reads.shift()!, () => saving.promise);
  page.editModel("model-a");
  const save = page.save();
  const refresh = page.refresh();
  page.editModel("model-b");
  refreshing.resolve({ ok: true, json: async () => configSnapshot("model-b") });
  await refresh;
  assert.equal(page.select.value, "model-b");
  assert.doesNotMatch(page.message.textContent, /未保存/);

  saving.resolve({ ok: true, json: async () => ({ ...configSnapshot("model-a"), effective_router_model_id: "model-a" }) });
  await save;
  assert.equal(page.select.value, "model-b");
  assert.equal(page.effectiveModel.textContent, "model-a");
  assert.match(page.message.textContent, /未保存/);
});
