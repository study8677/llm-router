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
    setSaveFailure: (value: boolean) => { rejectSaves = value; },
    save: () => getElementById("saveButton").listeners.get("click")!()
  };
}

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
