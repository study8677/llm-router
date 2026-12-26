import { AppConfig, ChatCompletionRequest, OpenAIModel } from "./types.js";
import { normalizeUpstreamStatus, sanitizeErrorMessage } from "./errors.js";
import { isModel } from "./modelRegistry.js";

export class UpstreamError extends Error {
  status: number;
  code: string;
  type: string;
  retryable: boolean;
  body?: unknown;

  constructor(status: number, code: string, message: string, type: string, retryable: boolean, body?: unknown) {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
    this.code = code;
    this.type = type;
    this.retryable = retryable;
    this.body = body;
  }
}

export interface UpstreamClient {
  listModels(): Promise<OpenAIModel[]>;
  chatCompletions(body: ChatCompletionRequest, requestId: string, signal?: AbortSignal): Promise<unknown>;
  chatCompletionsStream(body: ChatCompletionRequest, requestId: string, signal?: AbortSignal): Promise<UpstreamStreamResponse>;
}

export interface UpstreamStreamResponse {
  headers: Headers;
  body: ReadableStream<Uint8Array>;
}

export class FetchUpstreamClient implements UpstreamClient {
  constructor(private readonly config: AppConfig) {}

  async listModels(): Promise<OpenAIModel[]> {
    const body = await this.request("/v1/models", { method: "GET" }, readJson);
    const data = (body as { data?: unknown } | null)?.data;
    if (Array.isArray(data)) {
      const models = data.filter(isModel);
      if (models.length || !data.length) return models;
    }
    throw new UpstreamError(502, "upstream_invalid_response", "Upstream /v1/models returned an invalid response", "api_error", false, body);
  }

  async chatCompletions(body: ChatCompletionRequest, requestId: string, signal?: AbortSignal): Promise<unknown> {
    return this.request(
      "/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-llm-router-request-id": requestId
        },
        body: JSON.stringify(body)
      },
      readJson,
      signal
    );
  }

  async chatCompletionsStream(body: ChatCompletionRequest, requestId: string, signal?: AbortSignal): Promise<UpstreamStreamResponse> {
    return this.request(
      "/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-llm-router-request-id": requestId
        },
        body: JSON.stringify(body)
      },
      (response, controller) => openStream(response, controller, this.config.upstreamTimeoutMs, signal),
      signal
    );
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    consume: (response: Response, controller: AbortController) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const controller = new AbortController();
    if (signal?.aborted) throw clientClosedError();
    const fetchSignal = signal && AbortSignal.any ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    const detach = forwardLegacyAbort(signal, controller);
    const timeout = setTimeout(() => controller.abort(), this.config.upstreamTimeoutMs);
    try {
      const response = await fetch(`${this.config.upstreamBaseUrl}${path}`, {
        ...init,
        signal: fetchSignal,
        headers: {
          authorization: `Bearer ${this.config.upstreamApiKey}`,
          ...(init.headers ?? {})
        }
      });

      if (!response.ok) {
        const body = await response.json().catch(() => undefined);
        const details = normalizeUpstreamStatus(response.status);
        throw new UpstreamError(
          response.status,
          details.code,
          sanitizeErrorMessage(extractErrorMessage(body)?.trim() || `Upstream request failed with HTTP ${response.status}`, this.config.upstreamApiKey),
          details.type,
          details.retryable,
          body
        );
      }

      // Keep the request deadline active until JSON or the first stream bytes arrive.
      return await consume(response, controller);
    } catch (error) {
      if (signal?.aborted) {
        throw clientClosedError();
      }
      if (controller.signal.aborted) {
        throw timeoutError(true);
      }
      if (error instanceof UpstreamError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      const details = normalizeUpstreamStatus(0);
      throw new UpstreamError(502, details.code, sanitizeErrorMessage(message, this.config.upstreamApiKey), details.type, details.retryable);
    } finally {
      clearTimeout(timeout);
      detach?.();
    }
  }
}

// Node 20.0–20.2 lack AbortSignal.any. Limit the listener to the lifetime of
// the request, then transfer cancellation to the reader for streaming bodies.
function forwardLegacyAbort(signal: AbortSignal | undefined, controller: AbortController) {
  if (!signal || typeof AbortSignal.any === "function") return;
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  return () => signal.removeEventListener("abort", abort);
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new UpstreamError(502, "upstream_invalid_response", "Upstream returned invalid JSON", "api_error", false);
    }
    throw error;
  }
}

export function clientClosedError() {
  return new UpstreamError(499, "client_closed_request", "Client closed request", "api_error", false);
}

function timeoutError(retryable: boolean) {
  return new UpstreamError(408, "timeout_error", "Upstream request timed out", "timeout_error", retryable);
}

async function openStream(
  response: Response,
  controller: AbortController,
  idleMs: number,
  signal?: AbortSignal
): Promise<UpstreamStreamResponse> {
  const reader = response.body?.getReader();
  const first = await reader?.read();
  if (!reader || !first || first.done) {
    throw new UpstreamError(502, "upstream_invalid_response", "Upstream returned an empty stream", "api_error", true);
  }
  const detach = forwardLegacyAbort(signal, controller);
  if (detach) void reader.closed.then(detach, detach);

  // Once bytes are available we must never switch models. Time only pending
  // reads, so a slow downstream consumer does not trip the upstream deadline.
  const body = new ReadableStream<Uint8Array>({
    start(output) {
      output.enqueue(first.value);
    },
    async pull(output) {
      const timer = setTimeout(() => controller.abort(), idleMs);
      try {
        const next = await reader.read();
        if (next.done) output.close();
        else output.enqueue(next.value);
      } catch (error) {
        if (signal?.aborted) {
          throw clientClosedError();
        }
        if (controller.signal.aborted) throw timeoutError(false);
        throw new UpstreamError(502, "network_error", "Upstream stream interrupted", "api_error", false);
      } finally {
        clearTimeout(timer);
      }
    },
    cancel(reason) {
      controller.abort();
      // Undici may already have errored the body when the caller disconnected.
      return reader.cancel(reason).catch(() => {});
    }
  }, { highWaterMark: 0 });
  return { headers: response.headers, body };
}

function extractErrorMessage(body: unknown): string | undefined {
  if (!body || typeof body !== "object") {
    return undefined;
  }
  const error = (body as { error?: unknown }).error;
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    return typeof message === "string" ? message : undefined;
  }
  const message = (body as { message?: unknown }).message;
  return typeof message === "string" ? message : undefined;
}
