export function adminPageHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>LLM Router Admin</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f6f7f9;
      --panel: #ffffff;
      --text: #1d2430;
      --muted: #667085;
      --line: #d9dee7;
      --accent: #1b6ef3;
      --accent-dark: #1453b8;
      --ok: #107c41;
      --warn: #b45309;
      --danger: #b42318;
      --shadow: 0 18px 50px rgba(15, 23, 42, 0.08);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background: var(--bg);
      color: var(--text);
      font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .shell { max-width: 1120px; margin: 0 auto; padding: 32px 20px 48px; }
    header { display: flex; justify-content: space-between; gap: 20px; align-items: flex-start; margin-bottom: 24px; }
    h1 { margin: 0; font-size: 30px; line-height: 1.1; letter-spacing: 0; }
    .subtitle { margin: 8px 0 0; color: var(--muted); max-width: 680px; }
    .top-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
    .grid { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(320px, 0.7fr); gap: 16px; }
    .panel {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 8px;
      box-shadow: var(--shadow);
      padding: 20px;
    }
    .panel h2 { margin: 0 0 14px; font-size: 18px; letter-spacing: 0; }
    .field { margin: 16px 0; }
    label, .field-label { display: block; font-weight: 650; margin-bottom: 6px; }
    .hint { color: var(--muted); font-size: 13px; margin-top: 6px; }
    input, select {
      width: 100%;
      min-height: 42px;
      border: 1px solid var(--line);
      border-radius: 6px;
      padding: 9px 10px;
      color: var(--text);
      background: #fff;
      font: inherit;
    }
    input:focus, select:focus { outline: 2px solid rgba(27, 110, 243, 0.18); border-color: var(--accent); }
    .segmented {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      margin-top: 8px;
    }
    .segment {
      display: flex;
      gap: 10px;
      align-items: flex-start;
      min-height: 72px;
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 12px;
      cursor: pointer;
      background: #fff;
    }
    .segment input { width: auto; min-height: auto; margin-top: 3px; }
    .segment strong { display: block; }
    .segment span { color: var(--muted); font-size: 13px; }
    .actions { display: flex; gap: 10px; align-items: center; margin-top: 18px; flex-wrap: wrap; }
    button, .link-button {
      appearance: none;
      border: 1px solid var(--line);
      border-radius: 6px;
      background: #fff;
      color: var(--text);
      padding: 9px 13px;
      min-height: 40px;
      font: inherit;
      cursor: pointer;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    button.primary:hover { background: var(--accent-dark); }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .status {
      border-radius: 8px;
      border: 1px solid var(--line);
      background: #fbfcfe;
      padding: 14px;
      margin-bottom: 12px;
    }
    .status-title { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; }
    .status-value { font-size: 18px; font-weight: 700; margin-top: 4px; overflow-wrap: anywhere; }
    .pill { display: inline-flex; border-radius: 999px; padding: 3px 9px; font-size: 12px; background: #eef4ff; color: #1849a9; }
    .pill.ok { background: #ecfdf3; color: var(--ok); }
    .pill.warn { background: #fffaeb; color: var(--warn); }
    .message { min-height: 22px; margin-top: 10px; font-weight: 600; }
    .message.ok { color: var(--ok); }
    .message.error { color: var(--danger); }
    .models { margin-top: 16px; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
    .model-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 12px;
      padding: 10px 12px;
      border-top: 1px solid var(--line);
      align-items: center;
    }
    .model-row:first-child { border-top: 0; }
    .model-id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
    .price { color: var(--muted); font-size: 12px; text-align: right; }
    .usage { margin-top: 16px; }
    .usage-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .usage-head h2 { margin: 0; }
    .usage-overview { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 14px; margin: 18px 0; }
    .usage-overview strong { display: block; font-size: 22px; font-weight: 650; }
    .usage-scroll { overflow-x: auto; }
    .usage-scroll:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .usage table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .usage td, .usage th { text-align: right; padding: 10px 8px; border-bottom: 1px solid var(--line); }
    .usage td:first-child, .usage th:first-child, .usage td:nth-child(2), .usage th:nth-child(2) { text-align: left; }
    .usage th { color: var(--muted); font-size: 12px; }
    @media (max-width: 840px) {
      header { display: block; }
      .top-actions { justify-content: flex-start; margin-top: 14px; }
      .grid { grid-template-columns: 1fr; }
      .segmented { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main class="shell">
    <header>
      <div>
        <h1>LLM Router Admin</h1>
        <p class="subtitle">配置本地 auto 路由行为。默认使用最便宜的已知价格模型做路由，也可以手动指定一个上游模型。</p>
      </div>
      <div class="top-actions">
        <a class="link-button" href="#upstreamModels">模型列表</a>
        <button type="button" id="checkHealth">健康检查</button>
      </div>
    </header>

    <p id="healthStatus" role="status" hidden></p>

    <section class="grid">
      <div class="panel">
        <h2>Auto 路由模型</h2>
        <div class="field" id="apiKeyField" hidden>
          <label for="apiKey">Router API Key</label>
          <input id="apiKey" type="password" autocomplete="off" placeholder="ROUTER_API_KEY">
          <div class="hint">当前服务开启了入口保护。Key 只保存在此浏览器的 localStorage。</div>
        </div>

        <div class="field">
          <span class="field-label" id="routing-mode-label">选择方式</span>
          <div class="segmented" role="radiogroup" aria-labelledby="routing-mode-label">
            <label class="segment">
              <input type="radio" name="mode" value="automatic" checked>
              <span><strong>自动选择</strong><span>使用价格已知且最便宜的模型做路由。</span></span>
            </label>
            <label class="segment">
              <input type="radio" name="mode" value="manual">
              <span><strong>手动指定</strong><span>固定使用下面选择的模型做路由。</span></span>
            </label>
          </div>
        </div>

        <div class="field">
          <label for="routerModel">路由模型</label>
          <select id="routerModel" aria-describedby="router-model-hint"></select>
          <div id="router-model-hint" class="hint">路由模型只输出 JSON 决策，不直接回答用户。最终回答仍会单独调用目标模型。</div>
        </div>

        <div class="actions">
          <button class="primary" id="saveButton" type="button">保存配置</button>
          <button id="refreshButton" type="button">刷新</button>
          <span id="modePill" class="pill">loading</span>
        </div>
        <div id="message" class="message" role="status" aria-live="polite" aria-atomic="true"></div>
      </div>

      <aside class="panel">
        <h2>当前状态</h2>
        <div class="status">
          <div class="status-title">生效路由模型</div>
          <div id="effectiveModel" class="status-value">-</div>
        </div>
        <div class="status">
          <div class="status-title">自动候选</div>
          <div id="automaticModel" class="status-value">-</div>
        </div>
        <div class="status">
          <div class="status-title">模型数量</div>
          <div id="modelCount" class="status-value">-</div>
        </div>
      </aside>
    </section>

    <section class="panel usage" aria-labelledby="usageTitle">
      <div class="usage-head">
        <h2 id="usageTitle">本次运行的调用与费用</h2>
        <button type="button" id="refreshUsage">刷新用量</button>
      </div>
      <p class="hint" id="usageStatus" aria-live="polite">正在读取用量…</p>
      <div id="usageContent" hidden>
        <div class="usage-overview">
          <div>上游调用<strong id="callCount"></strong></div>
          <div>失败或中断<strong id="failedCount"></strong></div>
          <div>可估算调用<strong id="pricedCount"></strong></div>
          <div>已知费用小计（估算）<strong id="estimate"></strong></div>
        </div>
        <div class="usage-scroll" role="region" aria-label="分模型用量滚动区域" tabindex="0">
          <table aria-label="分模型用量">
            <thead><tr><th>环节</th><th>模型</th><th>调用</th><th>失败</th><th>输入 / 输出 token</th><th>可估算</th><th>缺少用量</th><th>有用量但缺价格</th><th>价格来源</th><th>估算小计</th></tr></thead>
            <tbody id="usageRows"></tbody>
          </table>
        </div>
        <p class="hint">路由、回答和重试单独计数。小计只含有用量和价格的调用，实际费用以供应商账单为准。</p>
      </div>
    </section>

    <section class="panel" style="margin-top:16px">
      <h2 id="upstreamModels">上游模型</h2>
      <div id="models" class="models"></div>
    </section>
  </main>

  <script>
    const state = { models: [], config: null };
    const apiKeyInput = document.getElementById("apiKey");
    const apiKeyField = document.getElementById("apiKeyField");
    const routerModelSelect = document.getElementById("routerModel");
    const message = document.getElementById("message");
    const modePill = document.getElementById("modePill");

    apiKeyInput.value = localStorage.getItem("llm-router-admin-key") || "";
    let healthRequest = 0;
    document.getElementById("checkHealth").addEventListener("click", async () => {
      const version = ++healthRequest;
      const status = document.getElementById("healthStatus");
      status.hidden = false;
      status.textContent = "检查中…";
      try {
        const response = await fetch("/health", { headers: headers(), cache: "no-store" });
        if (version !== healthRequest) return;
        if (response.status === 401) {
          apiKeyField.hidden = false;
          status.textContent = "请先填写有效的 ROUTER_API_KEY。";
          return;
        }
        if (!response.ok) throw new Error();
        const info = await response.json();
        if (version !== healthRequest) return;
        if (info.status !== "ok") throw new Error();
        status.textContent = "路由服务运行中，启动时已加载 " + info.models + " 个模型。";
      } catch {
        if (version === healthRequest) {
          status.textContent = "健康检查失败，请检查本地服务。";
        }
      }
    });

    document.getElementById("saveButton").addEventListener("click", saveConfig);
    document.getElementById("refreshButton").addEventListener("click", loadConfig);
    document.getElementById("refreshUsage").addEventListener("click", loadUsage);
    routerModelSelect.addEventListener("change", onConfigEdit);
    document.querySelector('input[value="manual"]').addEventListener("change", onConfigEdit);
    document.querySelector('input[value="automatic"]').addEventListener("change", onConfigEdit);
    apiKeyInput.addEventListener("change", () => {
      localStorage.setItem("llm-router-admin-key", apiKeyInput.value);
      loadConfig();
    });

    function headers() {
      const key = apiKeyInput.value.trim();
      return key ? { authorization: "Bearer " + key, "content-type": "application/json" } : { "content-type": "application/json" };
    }

    let configRequest = 0;
    async function loadConfig() {
      const version = ++configRequest;
      const startingEditVersion = editVersion;
      setMessage("", "");
      loadUsage();
      let nextConfig;
      try {
        const response = await fetch("/admin/config", { headers: headers() });
        if (version !== configRequest) return;
        if (response.status === 401) {
          apiKeyField.hidden = false;
          setMessage("需要填写 ROUTER_API_KEY 才能读取配置。", "error");
          return;
        }
        if (!response.ok) {
          setMessage("读取配置失败：" + response.status, "error");
          return;
        }
        nextConfig = await response.json();
        if (version !== configRequest) return;
      } catch {
        if (version === configRequest) {
          setMessage("读取配置失败，请检查连接后点击刷新重试。", "error");
        }
        return;
      }
      const draft = editVersion !== startingEditVersion ? draftSelection() : null;
      const preserveDraft = draft && !matchesConfig(draft, nextConfig);
      if (draft && !preserveDraft) setMessage("", "");
      state.config = nextConfig;
      apiKeyField.hidden = true;
      state.models = state.config.models || [];
      render(draft);
      if (preserveDraft) showUnsaved();
    }

    function money(value) {
      if (value === null) return "—";
      return value > 0 && value < 0.000001 ? "< $0.000001" : "$" + value.toFixed(6);
    }

    let usageRequest = 0;
    async function loadUsage() {
      const version = ++usageRequest;
      const content = document.getElementById("usageContent");
      const status = document.getElementById("usageStatus");
      content.hidden = true;
      status.textContent = "正在读取用量…";
      try {
        const response = await fetch("/admin/usage", { headers: headers() });
        if (!response.ok) throw new Error("读取用量失败，请检查访问权限后重试。");
        const { since, totals, by_model } = await response.json();
        if (version !== usageRequest) return;
        const start = new Date(since).toLocaleString();
        if (!totals.calls) {
          status.textContent = "自 " + start + " 启动以来，暂无已结束的模型调用。";
          return;
        }
        status.textContent = "自 " + start + " 起，缺少用量 " + totals.missing_usage_calls +
          " 次，有用量但缺价格 " + totals.unpriced_calls + " 次。服务重启后统计清零。";
        document.getElementById("callCount").textContent = totals.calls;
        document.getElementById("failedCount").textContent = totals.failed_calls;
        document.getElementById("pricedCount").textContent = totals.priced_calls + " / " + totals.calls;
        document.getElementById("estimate").textContent = money(totals.known_estimate_usd);
        const rows = document.getElementById("usageRows");
        rows.replaceChildren();
        for (const row of by_model) {
          const tr = document.createElement("tr");
          const tokens = row.priced_calls + row.unpriced_calls ? row.prompt_tokens + " / " + row.completion_tokens : "—";
          const source = row.price_source === "catalog" ? "本地目录" : row.price_source === "upstream" ? "上游" : "未知";
          for (const value of [row.stage === "router" ? "路由" : "回答", row.model, row.calls, row.failed_calls,
              tokens, row.priced_calls + " / " + row.calls, row.missing_usage_calls ?? "—",
              row.unpriced_calls ?? "—", source, money(row.known_estimate_usd)]) {
            const td = document.createElement("td");
            td.textContent = value;
            tr.appendChild(td);
          }
          rows.appendChild(tr);
        }
        content.hidden = false;
      } catch {
        if (version === usageRequest) status.textContent = "无法读取用量，请检查连接和访问权限后重试。";
      }
    }

    let editVersion = 0;
    let renderedEditVersion = 0;

    function draftSelection() {
      const mode = document.querySelector('input[name="mode"]:checked').value;
      return { mode, routerModelId: mode === "manual" ? routerModelSelect.value : null };
    }

    function matchesConfig(draft, config) {
      return config && draft.mode === config.router_model_mode && draft.routerModelId === config.router_model_id;
    }

    function showUnsaved() {
      setMessage("当前选择尚未保存，请点击保存配置。", "");
    }

    function onConfigEdit() {
      ++editVersion;
      if (matchesConfig(draftSelection(), state.config)) setMessage("", "");
      else showUnsaved();
    }

    let saveRequest = 0;
    async function saveConfig() {
      const { mode, routerModelId } = draftSelection();
      const submittedEditVersion = editVersion;
      if (mode === "manual" && (!routerModelId || !state.models.some((model) => model.id === routerModelId))) {
        setMessage("未保存：请选择一个可用的路由模型，或切换到自动选择。", "error");
        return;
      }
      const version = ++saveRequest;
      let response;
      try {
        response = await fetch("/admin/config", {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({ router_model_id: routerModelId })
        });
      } catch {
        if (version !== saveRequest) return;
        setMessage("保存结果未确认：与服务器的连接中断，请手动重试保存。", "error");
        return;
      }
      if (version !== saveRequest) return;
      if (response.status === 401) {
        apiKeyField.hidden = false;
        setMessage("保存失败：ROUTER_API_KEY 不正确。", "error");
        return;
      }
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        if (version !== saveRequest) return;
        setMessage("保存失败：" + (body.error?.message || response.status), "error");
        return;
      }
      let nextConfig;
      try {
        nextConfig = await response.json();
      } catch {
        if (version !== saveRequest) return;
        setMessage("保存结果未确认：响应内容无法解析，请手动重试保存。", "error");
        return;
      }
      if (version !== saveRequest) return;
      const draft = draftSelection();
      const preserveDraft = editVersion !== submittedEditVersion && editVersion !== renderedEditVersion &&
        !matchesConfig(draft, nextConfig);
      ++configRequest;
      state.config = nextConfig;
      state.models = state.config.models || [];
      render(preserveDraft ? draft : null);
      if (preserveDraft) showUnsaved();
      else setMessage("已保存。新的 auto 请求会立即使用该配置。", "ok");
    }

    function render(draft = null) {
      const config = state.config;
      const manual = config.router_model_mode === "manual";
      const draftManual = draft ? draft.mode === "manual" : manual;
      document.querySelector('input[value="manual"]').checked = draftManual;
      document.querySelector('input[value="automatic"]').checked = !draftManual;
      if (!draft) renderedEditVersion = editVersion;
      routerModelSelect.innerHTML = "";
      for (const model of state.models) {
        const option = document.createElement("option");
        option.value = model.id;
        option.textContent = model.id + (model.price ? " · $" + model.price.input_usd_per_1m_tokens + "/" + model.price.output_usd_per_1m_tokens : " · price unknown");
        routerModelSelect.appendChild(option);
      }
      routerModelSelect.value = draft?.mode === "manual" ? draft.routerModelId :
        config.router_model_id || config.automatic_router_model_id || state.models[0]?.id || "";
      document.getElementById("effectiveModel").textContent = config.effective_router_model_id || "-";
      document.getElementById("automaticModel").textContent = config.automatic_router_model_id || "-";
      document.getElementById("modelCount").textContent = String(state.models.length);
      modePill.textContent = manual ? "manual" : "automatic";
      modePill.className = "pill " + (manual ? "warn" : "ok");
      if (config.router_model_id && !config.configured_router_model_available) {
        setMessage("当前手动路由模型已不在上游模型列表中，请重新选择。", "error");
      }
      renderModels();
    }

    function renderModels() {
      const box = document.getElementById("models");
      box.innerHTML = "";
      for (const model of state.models) {
        const row = document.createElement("div");
        row.className = "model-row";
        const id = document.createElement("div");
        id.className = "model-id";
        id.textContent = model.id;
        const price = document.createElement("div");
        price.className = "price";
        price.textContent = model.price ? "$" + model.price.input_usd_per_1m_tokens + " in / $" + model.price.output_usd_per_1m_tokens + " out" : "price unknown";
        row.append(id, price);
        box.appendChild(row);
      }
    }

    function setMessage(text, type) {
      message.textContent = text;
      message.className = "message " + type;
    }

    loadConfig();
  </script>
</body>
</html>`;
}
