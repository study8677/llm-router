import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, IncomingMessage, Server, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppState, createHttpServer } from "../src/httpServer.js";
import { AppConfig, ChatCompletionRequest, OpenAIModel } from "../src/types.js";

const MOCK_MODELS: OpenAIModel[] = [
  {
    id: "mock-router-nano",
    object: "model",
    owned_by: "mock-offline-demo",
    input_cost_per_million: 0.05,
    output_cost_per_million: 0.2,
    capabilities: { tool_calls: true, vision: false }
  },
  {
    id: "mock-longtext-flash",
    object: "model",
    owned_by: "mock-offline-demo",
    input_cost_per_million: 0.15,
    output_cost_per_million: 0.6,
    capabilities: { tool_calls: true, vision: true }
  },
  {
    id: "mock-coder-codex",
    object: "model",
    owned_by: "mock-offline-demo",
    input_cost_per_million: 0.5,
    output_cost_per_million: 2.0,
    capabilities: { tool_calls: true, vision: false }
  },
  {
    id: "mock-frontier-opus",
    object: "model",
    owned_by: "mock-offline-demo",
    input_cost_per_million: 5.0,
    output_cost_per_million: 25.0,
    capabilities: { tool_calls: true, vision: true }
  },
  {
    id: "mock-unpriced-preview",
    object: "model",
    owned_by: "mock-offline-demo"
  }
];

function createMockUpstreamServer(): Server {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ object: "list", data: MOCK_MODELS }));
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ChatCompletionRequest;

      if (isRoutingCall(body)) {
        const decision = chooseMockDecision(body);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            id: "mock_route_" + Date.now(),
            object: "chat.completion",
            model: body.model,
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: JSON.stringify(decision)
                }
              }
            ],
            usage: { prompt_tokens: 180, completion_tokens: 32 }
          })
        );
        return;
      }

      const answerText = `[MOCK OFFLINE DEMO] Simulated reply from '${body.model}' via loopback mock upstream (zero external model calls).`;
      if (body.stream === true) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache"
        });
        const words = answerText.split(" ");
        for (const word of words) {
          res.write(
            `data: ${JSON.stringify({
              id: "mock_stream_1",
              object: "chat.completion.chunk",
              model: body.model,
              choices: [{ index: 0, delta: { content: `${word} ` } }]
            })}\n\n`
          );
        }
        res.write(
          `data: ${JSON.stringify({
            id: "mock_stream_1",
            object: "chat.completion.chunk",
            model: body.model,
            choices: [],
            usage: { prompt_tokens: 64, completion_tokens: 24 }
          })}\n\n`
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          id: "mock_chat_1",
          object: "chat.completion",
          model: body.model,
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: answerText
              }
            }
          ],
          usage: { prompt_tokens: 64, completion_tokens: 24 }
        })
      );
      return;
    }

    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: { message: "Mock upstream route not found" } }));
  });
}

function isRoutingCall(body: ChatCompletionRequest): boolean {
  const format = body.response_format as { type?: unknown } | undefined;
  const firstMessage = Array.isArray(body.messages) ? (body.messages[0] as { content?: unknown } | undefined) : undefined;
  return format?.type === "json_object" && typeof firstMessage?.content === "string" && firstMessage.content.includes("internal LLM routing policy engine");
}

function chooseMockDecision(body: ChatCompletionRequest) {
  const userMessage = Array.isArray(body.messages) ? (body.messages[1] as { content?: unknown } | undefined) : undefined;
  const payload = typeof userMessage?.content === "string" ? (JSON.parse(userMessage.content) as {
    virtual_model?: string;
    candidate_models?: string[];
    request?: { messages?: Array<{ content?: unknown }> };
  }) : {};

  const candidates = payload.candidate_models ?? MOCK_MODELS.map((m) => m.id);
  const virtualModel = payload.virtual_model ?? "auto";
  const promptText = JSON.stringify(payload.request?.messages ?? []).toLowerCase();

  let targetModel = "mock-router-nano";
  let taskType = "simple_chat";
  let difficulty = "simple";
  let reasoningEffort = "none";

  if (virtualModel === "auto-coding") {
    if (promptText.includes("architecture") || promptText.includes("migration") || promptText.includes("security")) {
      targetModel = "mock-frontier-opus";
      taskType = "coding_planning";
      difficulty = "hard";
      reasoningEffort = "xhigh";
    } else {
      targetModel = "mock-coder-codex";
      taskType = "simple_coding";
      difficulty = "simple";
      reasoningEffort = "low";
    }
  } else if (virtualModel === "auto-longtext") {
    targetModel = promptText.includes("contradiction") || promptText.includes("contract")
      ? "mock-frontier-opus"
      : "mock-longtext-flash";
    taskType = targetModel === "mock-frontier-opus" ? "longtext_complex" : "longtext_simple";
    difficulty = targetModel === "mock-frontier-opus" ? "hard" : "standard";
    reasoningEffort = targetModel === "mock-frontier-opus" ? "high" : "low";
  } else if (promptText.includes("architecture") || promptText.includes("race condition")) {
    targetModel = "mock-frontier-opus";
    taskType = "complex_reasoning";
    difficulty = "hard";
    reasoningEffort = "high";
  }

  if (!candidates.includes(targetModel)) {
    targetModel = candidates[0] ?? "mock-router-nano";
  }

  return {
    target_model: targetModel,
    task_type: taskType,
    difficulty,
    reasoning_effort: reasoningEffort,
    confidence: 0.95,
    reason: "[MOCK] deterministic offline demo routing policy"
  };
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}

async function runCheck(routerUrl: string): Promise<void> {
  const health = await fetch(`${routerUrl}/health`);
  assert.equal(health.status, 200);
  const healthJson = (await health.json()) as { status: string; models: number };
  assert.equal(healthJson.status, "ok");
  assert.equal(healthJson.models, MOCK_MODELS.length);

  const adminHtml = await fetch(`${routerUrl}/admin`);
  assert.equal(adminHtml.status, 200);
  assert.match(await adminHtml.text(), /LLM Router Admin/);

  const modelsResp = await fetch(`${routerUrl}/v1/models`);
  assert.equal(modelsResp.status, 200);
  const modelsJson = (await modelsResp.json()) as { data: Array<{ id: string }> };
  const ids = modelsJson.data.map((m) => m.id);
  for (const required of ["auto", "auto-coding", "auto-longtext", "mock-router-nano", "mock-unpriced-preview"]) {
    assert.ok(ids.includes(required), `missing model ${required}`);
  }

  const autoResp = await fetch(`${routerUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "auto",
      messages: [{ role: "user", content: "Say hello in one sentence." }]
    })
  });
  assert.equal(autoResp.status, 200);
  assert.equal(autoResp.headers.get("x-llm-router-original-model"), "auto");
  assert.equal(autoResp.headers.get("x-llm-router-target-model"), "mock-router-nano");
  const autoJson = (await autoResp.json()) as { choices: Array<{ message: { content: string } }> };
  assert.match(autoJson.choices[0].message.content, /\[MOCK OFFLINE DEMO\]/);

  const codingStreamResp = await fetch(`${routerUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "auto-coding",
      stream: true,
      messages: [{ role: "user", content: "Write a tiny TypeScript debounce helper." }]
    })
  });
  assert.equal(codingStreamResp.status, 200);
  assert.equal(codingStreamResp.headers.get("x-llm-router-target-model"), "mock-coder-codex");
  const sseText = await codingStreamResp.text();
  const streamedContent = sseText
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:") && !line.includes("[DONE]"))
    .map((line) => {
      const parsed = JSON.parse(line.slice(5).trim()) as { choices?: Array<{ delta?: { content?: string } }> };
      return parsed.choices?.[0]?.delta?.content ?? "";
    })
    .join("");
  assert.match(streamedContent, /\[MOCK OFFLINE DEMO\]/);
  assert.match(sseText, /data: \[DONE\]/);

  const longtextResp = await fetch(`${routerUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "auto-longtext",
      messages: [{ role: "user", content: "Summarize the meeting action items." }]
    })
  });
  assert.equal(longtextResp.status, 200);
  assert.equal(longtextResp.headers.get("x-llm-router-target-model"), "mock-longtext-flash");

  const unpricedResp = await fetch(`${routerUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "mock-unpriced-preview",
      messages: [{ role: "user", content: "Direct unpriced model call." }]
    })
  });
  assert.equal(unpricedResp.status, 200);
  assert.equal(unpricedResp.headers.get("x-llm-router-target-model"), "mock-unpriced-preview");

  const setManual = await fetch(`${routerUrl}/admin/config`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ router_model_id: "mock-coder-codex" })
  });
  assert.equal(setManual.status, 200);
  const manualJson = (await setManual.json()) as { router_model_mode: string; effective_router_model_id: string };
  assert.equal(manualJson.router_model_mode, "manual");
  assert.equal(manualJson.effective_router_model_id, "mock-coder-codex");

  const restoreAuto = await fetch(`${routerUrl}/admin/config`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ router_model_id: null })
  });
  assert.equal(restoreAuto.status, 200);
  const autoConfigJson = (await restoreAuto.json()) as { router_model_mode: string; effective_router_model_id: string };
  assert.equal(autoConfigJson.router_model_mode, "automatic");
  assert.equal(autoConfigJson.effective_router_model_id, "mock-router-nano");

  const usageResp = await fetch(`${routerUrl}/admin/usage`);
  assert.equal(usageResp.status, 200);
  const usageJson = (await usageResp.json()) as {
    totals: {
      calls: number;
      failed_calls: number;
      priced_calls: number;
      unpriced_calls: number;
      prompt_tokens: number;
      completion_tokens: number;
      known_estimate_usd: number | null;
    };
    by_model: Array<{
      stage: string;
      model: string;
      priced_calls: number;
      unpriced_calls: number;
      prompt_tokens: number;
      completion_tokens: number;
      known_estimate_usd: number | null;
    }>;
  };
  assert.equal(usageJson.totals.calls, 7);
  assert.equal(usageJson.totals.failed_calls, 0);
  assert.equal(usageJson.totals.priced_calls, 6);
  assert.equal(usageJson.totals.unpriced_calls, 1);
  assert.equal(usageJson.totals.prompt_tokens, 796);
  assert.equal(usageJson.totals.completion_tokens, 192);
  assert.ok(usageJson.totals.known_estimate_usd !== null);
  assert.ok(
    Math.abs(usageJson.totals.known_estimate_usd - 0.0001582) < 1e-9,
    `unexpected estimated cost ${usageJson.totals.known_estimate_usd}`
  );

  const unpriced = usageJson.by_model.filter((row) => row.model === "mock-unpriced-preview");
  assert.equal(unpriced.length, 1);
  assert.equal(unpriced[0].prompt_tokens, 64);
  assert.equal(unpriced[0].completion_tokens, 24);
  assert.equal(unpriced[0].priced_calls, 0);
  assert.equal(unpriced[0].unpriced_calls, 1);
  assert.equal(unpriced[0].known_estimate_usd, null);

  console.log("[DEMO CHECK PASSED]", JSON.stringify({
    mode: "offline-mock",
    external_calls: 0,
    models_loaded: healthJson.models,
    usage_totals: usageJson.totals
  }));
}

async function main() {
  const isCheck = process.argv.includes("--check");
  const tempDir = await mkdtemp(join(tmpdir(), "llm-router-demo-"));
  const upstreamServer = createMockUpstreamServer();
  upstreamServer.listen(0, "127.0.0.1");
  await once(upstreamServer, "listening");
  const upstreamPort = (upstreamServer.address() as AddressInfo).port;
  const upstreamBaseUrl = `http://127.0.0.1:${upstreamPort}`;

  const demoConfig: AppConfig = {
    port: 0,
    upstreamBaseUrl,
    upstreamApiKey: "mock-demo-upstream-key",
    routerApiKey: undefined,
    runtimeConfigPath: join(tempDir, "runtime-config.json"),
    upstreamTimeoutMs: 5_000,
    autoMaxAttempts: 2
  };

  let routerServer: Server | undefined;
  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (routerServer) {
      await closeServer(routerServer);
    }
    await closeServer(upstreamServer);
    await rm(tempDir, { recursive: true, force: true });
  };

  try {
    const state = await createAppState(demoConfig);
    routerServer = createHttpServer(state);
    routerServer.listen(0, "127.0.0.1");
    await once(routerServer, "listening");
    const routerPort = (routerServer.address() as AddressInfo).port;
    const routerUrl = `http://127.0.0.1:${routerPort}`;

    if (isCheck) {
      await runCheck(routerUrl);
      await cleanup();
      return;
    }

    console.log("================================================================");
    console.log("  LLM Router - Standalone Offline Demo (MOCK DATA ONLY)");
    console.log("  No .env loaded. Zero external API calls. Loopback only.");
    console.log("================================================================");
    console.log(`Router API Base URL : ${routerUrl}/v1`);
    console.log(`Admin & Usage UI    : ${routerUrl}/admin`);
    console.log(`Mock Upstream URL   : ${upstreamBaseUrl} (in-process loopback)`);
    console.log(`Temp Runtime Config : ${demoConfig.runtimeConfigPath} (auto-cleaned on exit)`);
    console.log("");
    console.log("Mock models:");
    for (const model of MOCK_MODELS) {
      const priceLabel = model.input_cost_per_million !== undefined
        ? `$${model.input_cost_per_million}/$${model.output_cost_per_million} per 1M tokens`
        : "price unknown (unpriced demo)";
      console.log(`  - ${model.id} (${priceLabel})`);
    }
    console.log("");
    console.log("Try a request:");
    console.log(`  curl ${routerUrl}/v1/chat/completions \\`);
    console.log(`    -H 'content-type: application/json' \\`);
    console.log(`    -d '{"model":"auto-coding","messages":[{"role":"user","content":"Write a debounce helper"}]}'`);
    console.log("");
    console.log("Press Ctrl+C to stop and clean up.");

    await new Promise<void>((resolve) => {
      const shutdown = () => {
        process.off("SIGINT", shutdown);
        process.off("SIGTERM", shutdown);
        resolve();
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    });
    await cleanup();
  } catch (error) {
    await cleanup();
    throw error;
  }
}

main().catch((error) => {
  console.error("[DEMO FAILED]", error);
  process.exit(1);
});
