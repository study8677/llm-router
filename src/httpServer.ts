import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { AppConfig, ChatCompletionRequest, OpenAIModel, VIRTUAL_MODELS } from "./types.js";
import { StreamUsage } from "./usage.js";
import { RouterEngine } from "./routerEngine.js";
import { ModelRegistry } from "./modelRegistry.js";
import { FetchUpstreamClient, UpstreamClient, UpstreamError, UpstreamStreamResponse } from "./upstream.js";
import { openAIError, RouterError, sanitizeErrorMessage } from "./errors.js";
import { logEvent } from "./logger.js";
import { RuntimeConfigStore } from "./runtimeConfig.js";
import { adminPageHtml } from "./adminPage.js";

export interface AppState {
  config: AppConfig;
  upstream: UpstreamClient;
  registry: ModelRegistry;
  runtimeConfig: RuntimeConfigStore;
  engine: RouterEngine;
}

export async function createAppState(config: AppConfig, upstream: UpstreamClient = new FetchUpstreamClient(config)): Promise<AppState> {
  const runtimeConfig = new RuntimeConfigStore(config.runtimeConfigPath);
  await runtimeConfig.load();
  const models = await upstream.listModels();
  const registry = new ModelRegistry(models);
  return {
    config,
    upstream,
    registry,
    runtimeConfig,
    engine: new RouterEngine(config, upstream, registry, runtimeConfig)
  };
}

export function createHttpServer(state: AppState) {
  return createServer(async (req, res) => {
    const requestId = randomUUID();
    const started = Date.now();
    const logAborted = () => logEvent({
      request_id: requestId,
      event: "request_aborted",
      duration_ms: Date.now() - started,
      status: 499,
      error: "client_closed_request"
    });
    if (!canStartResponse(res)) return logAborted();
    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    res.setHeader("x-llm-router-request-id", requestId);

    try {
      if (!req.url?.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) {
        throw new RouterError(400, "invalid_request_error", "Invalid request URL");
      }
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/admin" || url.pathname === "/config")) {
        sendHtml(res, 200, adminPageHtml());
        return;
      }

      if (!authorize(req, state.config)) {
        sendJson(res, 401, openAIError(401, "authentication_error", "Invalid router API key", "authentication_error").body);
        return;
      }

      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { status: "ok", models: state.registry.allIds().length });
        return;
      }

      if (req.method === "GET" && url.pathname === "/admin/usage") {
        res.setHeader("cache-control", "no-store");
        sendJson(res, 200, state.engine.usage.snapshot());
        return;
      }

      if (req.method === "GET" && (url.pathname === "/admin/config" || url.pathname === "/config/runtime")) {
        sendJson(res, 200, adminConfigResponse(state));
        return;
      }

      if ((req.method === "POST" || req.method === "PUT") && (url.pathname === "/admin/config" || url.pathname === "/config/runtime")) {
        const body = await readJson(req);
        const routerModelId = parseRouterModelId(body);
        if (routerModelId && !state.registry.hasModel(routerModelId)) {
          throw new RouterError(400, "invalid_router_model", `Router model '${routerModelId}' was not found in upstream model list`);
        }
        await state.runtimeConfig.update(routerModelId ? { routerModelId } : {});
        logEvent({
          request_id: requestId,
          event: "admin_config_updated",
          router_model: routerModelId ?? "automatic"
        });
        if (!canStartResponse(res)) return logAborted();
        sendJson(res, 200, adminConfigResponse(state));
        return;
      }

      if (req.method === "GET" && url.pathname === "/v1/models") {
        sendJson(res, 200, modelsResponse(state.registry.all().map((entry) => entry.model)));
        return;
      }

      if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
        res.once("close", onClose);
        const body = (await readJson(req)) as ChatCompletionRequest;
        if (!canStartResponse(res)) return logAborted();
        const originalModel = typeof body.model === "string" ? body.model : undefined;
        if (body.stream === true) {
          const result = await state.engine.handleChatCompletionStream(body, requestId, abortController.signal);
          const usage = new StreamUsage();
          let complete = false;
          try {
            if (!canStartResponse(res)) {
              await result.stream.body.cancel().catch(() => {});
              return logAborted();
            }
            setModelHeaders(res, originalModel, result.targetModel);
            await sendEventStream(res, result.stream, abortController.signal, usage);
            usage.finish();
            complete = usage.done && !usage.failed && !abortController.signal.aborted && res.writableEnded;
          } finally {
            state.engine.usage.record("answer", result.targetModel, usage.tokens, !complete);
          }
          logEvent({
            request_id: requestId,
            event: complete ? "request_completed" : "stream_incomplete",
            original_model: originalModel,
            target_model: result.targetModel,
            attempts: result.attempts,
            duration_ms: Date.now() - started,
            stream: true
          });
          return;
        }

        const result = await state.engine.handleChatCompletion(body, requestId, abortController.signal);
        if (!canStartResponse(res)) return logAborted();
        setModelHeaders(res, originalModel, result.targetModel);
        sendJson(res, 200, result.response);
        logEvent({
          request_id: requestId,
          event: "request_completed",
          original_model: originalModel,
          target_model: result.targetModel,
          attempts: result.attempts,
          duration_ms: Date.now() - started
        });
        return;
      }

      sendJson(res, 404, openAIError(404, "not_found", "Route not found").body);
    } catch (error) {
      const normalized = normalizeError(error, state.config.upstreamApiKey);
      if (!canStartResponse(res)) {
        if (!res.headersSent) return logAborted();
        logEvent({
          request_id: requestId,
          event: "request_failed_after_headers",
          duration_ms: Date.now() - started,
          status: normalized.status,
          error: normalized.body.error.code
        });
        if (!res.writableEnded && !res.destroyed) {
          res.destroy();
        }
        return;
      }
      if (normalized.status === 413 && !req.complete) res.shouldKeepAlive = false;
      sendJson(res, normalized.status, normalized.body);
      logEvent({
        request_id: requestId,
        event: "request_failed",
        duration_ms: Date.now() - started,
        status: normalized.status,
        error: normalized.body.error.code
      });
    } finally {
      res.off("close", onClose);
    }
  });
}

function canWrite(res: ServerResponse): boolean {
  return !res.writableEnded && !res.destroyed && !res.socket?.destroyed;
}

function canStartResponse(res: ServerResponse): boolean {
  return !res.headersSent && canWrite(res);
}

function setModelHeaders(res: ServerResponse, original: string | undefined, target: string): void {
  // A valid JSON model ID need not be representable as an HTTP header.
  if (original && /^[\x20-\x7e]+$/.test(original)) res.setHeader("x-llm-router-original-model", original);
  if (/^[\x20-\x7e]+$/.test(target)) res.setHeader("x-llm-router-target-model", target);
}

function digest(key: string): Buffer {
  return createHash("sha256").update(key).digest();
}

function authorize(req: IncomingMessage, config: AppConfig): boolean {
  if (!config.routerApiKey) {
    return true;
  }
  const { authorization, "x-router-api-key": keys } = req.headersDistinct;
  if ((authorization && authorization.length !== 1) || (keys && keys.length !== 1)) return false;
  const bearer = authorization?.[0].match(/^Bearer[ \t]+(\S+)$/i)?.[1];
  const expected = digest(config.routerApiKey);
  return (bearer !== undefined && timingSafeEqual(digest(bearer), expected)) ||
    (keys !== undefined && timingSafeEqual(digest(keys[0]), expected));
}

function modelsResponse(upstreamModels: OpenAIModel[]) {
  return {
    object: "list",
    data: [
      ...VIRTUAL_MODELS.map((id) => ({
        id,
        object: "model",
        owned_by: "llm-router"
      })),
      ...upstreamModels
    ]
  };
}

const MAX_BODY_BYTES = 10 * 1024 * 1024;

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  const tooLarge = () => new RouterError(413, "payload_too_large", "Request body exceeds 10 MiB");
  if (Number(req.headers["content-length"]) > MAX_BODY_BYTES) throw tooLarge();
  // Keep the socket writable long enough to send a 413 on chunked uploads.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) throw tooLarge();
    chunks.push(chunk);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RouterError(400, "invalid_request_error", "Request body must be valid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new RouterError(400, "invalid_request_error", "Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function sendHtml(res: ServerResponse, status: number, body: string): void {
  res.statusCode = status;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(body);
}

function adminConfigResponse(state: AppState) {
  const current = state.runtimeConfig.get();
  const automaticRouterModel = state.registry.cheapestPricedModel();
  const configuredRouterModel = current.routerModelId ? state.registry.get(current.routerModelId) : undefined;
  const effectiveRouterModel = current.routerModelId ? configuredRouterModel : automaticRouterModel;

  return {
    router_model_mode: current.routerModelId ? "manual" : "automatic",
    router_model_id: current.routerModelId ?? null,
    automatic_router_model_id: automaticRouterModel?.model.id ?? null,
    effective_router_model_id: effectiveRouterModel?.model.id ?? null,
    configured_router_model_available: current.routerModelId ? Boolean(configuredRouterModel) : true,
    models: state.registry.all().map((entry) => ({
      id: entry.model.id,
      price: entry.price
        ? {
            input_usd_per_1m_tokens: entry.price.inputUsdPer1MTokens,
            output_usd_per_1m_tokens: entry.price.outputUsdPer1MTokens,
            source: entry.price.source
          }
        : null,
      is_automatic_router_model: entry.model.id === automaticRouterModel?.model.id,
      is_effective_router_model: entry.model.id === effectiveRouterModel?.model.id
    }))
  };
}

function parseRouterModelId(body: Record<string, unknown>): string | undefined {
  const value = body.router_model_id ?? body.routerModelId;
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new RouterError(400, "invalid_request_error", "router_model_id must be a string or null");
  }

  const trimmed = value.trim();
  return trimmed || undefined;
}

async function sendEventStream(res: ServerResponse, stream: UpstreamStreamResponse, signal: AbortSignal, usage: StreamUsage): Promise<void> {
  if (signal.aborted) {
    await stream.body.cancel().catch(() => {});
    return;
  }
  const reader = stream.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  let upstreamDone = false;
  signal.addEventListener("abort", cancel, { once: true });
  try {
    res.statusCode = 200;
    const type = stream.headers.get("content-type");
    res.setHeader("content-type", type && /^text\/event-stream(?:;|$)/i.test(type) ? type : "text/event-stream; charset=utf-8");
    res.setHeader("cache-control", stream.headers.get("cache-control") ?? "no-cache");
    res.setHeader("x-accel-buffering", "no");

    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) {
        upstreamDone = true;
        break;
      }
      if (signal.aborted || !canWrite(res)) return;
      usage.push(value);
      if (!res.write(value)) {
        try {
          await once(res, "drain", { signal });
        } catch (error) {
          if (signal.aborted) break;
          throw error;
        }
      }
    }
    if (!signal.aborted && canWrite(res)) res.end();
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!upstreamDone && !signal.aborted) cancel();
    reader.releaseLock();
  }
}

function normalizeError(error: unknown, secret: string) {
  const message = sanitizeErrorMessage(error instanceof Error ? error.message : String(error), secret);
  if (error instanceof RouterError || error instanceof UpstreamError) {
    return openAIError(error.status, error.code, message, error.type);
  }
  return openAIError(500, "internal_error", message, "server_error");
}
