import { ModelRegistry } from "./modelRegistry.js";

export type Stage = "router" | "answer";
type Tokens = { prompt_tokens: number; completion_tokens: number };

function tokensFrom(response: unknown): Tokens | undefined {
  const usage = (response as { usage?: Partial<Tokens> } | null)?.usage;
  if (!usage) return;
  const { prompt_tokens, completion_tokens } = usage;
  if (typeof prompt_tokens !== "number" || !Number.isSafeInteger(prompt_tokens) || prompt_tokens < 0 ||
      typeof completion_tokens !== "number" || !Number.isSafeInteger(completion_tokens) || completion_tokens < 0) return;
  return { prompt_tokens, completion_tokens };
}

// Keep at most one bounded SSE line. Observe only metadata. Never re-encode
// the original bytes or add stream_options to the client's upstream request.
export class StreamUsage {
  private readonly decoder = new TextDecoder();
  private pending = "";
  private skipping = false;
  tokens?: Tokens;
  done = false;
  failed = false;

  push(chunk: Uint8Array) {
    const text = this.decoder.decode(chunk, { stream: true });
    // SSE accepts CRLF, CR and LF. A CRLF split across chunks may produce
    // an empty line, which this metadata-only observer ignores.
    const lineEnding = /\r\n|[\r\n]/g;
    let start = 0;
    while (start < text.length && !this.done) {
      const delimiter = lineEnding.exec(text);
      const end = delimiter?.index ?? -1;
      const part = text.slice(start, end < 0 ? text.length : end);
      if (this.pending.length + part.length > 65536) this.skipping = true;
      if (!this.skipping) this.pending += part;
      if (end < 0) break;
      if (!this.skipping) this.line(this.pending);
      this.pending = "";
      this.skipping = false;
      start = lineEnding.lastIndex;
    }
  }

  finish() {
    if (!this.skipping && !this.done) this.line(this.pending + this.decoder.decode());
    this.pending = "";
  }

  private line(line: string) {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      this.done = true;
      return;
    }
    try {
      const value = JSON.parse(data);
      if (value?.error) this.failed = true;
      // Usage is cumulative, even if the relay repeats it in multiple chunks.
      this.tokens = tokensFrom(value) ?? this.tokens;
    } catch {
      // Unrecognized SSE events are passed through verbatim.
    }
  }
}

function counters() {
  return {
    calls: 0, failed_calls: 0, missing_usage_calls: 0, unpriced_calls: 0, priced_calls: 0,
    prompt_tokens: 0, completion_tokens: 0, known_estimate_usd: null as number | null
  };
}

type Breakdown = ReturnType<typeof counters> & {
  stage: Stage;
  model: string;
  price_source: "catalog" | "upstream" | null;
};

// Bounded by two stages per registered model, with no prompts, messages or identifiers.
export class UsageMeter {
  private readonly since = new Date().toISOString();
  private readonly totals = counters();
  private readonly rows = new Map<string, Breakdown>();

  constructor(private readonly registry: ModelRegistry) {}

  async json(stage: Stage, model: string, call: () => Promise<unknown>): Promise<unknown> {
    try {
      const response = await call();
      this.record(stage, model, tokensFrom(response));
      return response;
    } catch (error) {
      this.record(stage, model, undefined, true);
      throw error;
    }
  }

  record(stage: Stage, model: string, tokens?: Tokens, failed = false) {
    const entry = this.registry.get(model);
    if (!entry) return;
    const price = entry.price;
    const key = stage + ":" + model;
    const row = this.rows.get(key) ?? { stage, model, price_source: price?.source ?? null, ...counters() };
    this.rows.set(key, row);
    for (const bucket of [row, this.totals]) {
      bucket.calls++;
      if (failed) {
        bucket.failed_calls++;
        continue;
      }
      if (!tokens) {
        bucket.missing_usage_calls++;
        continue;
      }
      bucket.prompt_tokens += tokens.prompt_tokens;
      bucket.completion_tokens += tokens.completion_tokens;
      if (!price || price.inputUsdPer1MTokens < 0 || price.outputUsdPer1MTokens < 0) {
        bucket.unpriced_calls++;
        continue;
      }
      const estimate = (tokens.prompt_tokens * price.inputUsdPer1MTokens +
        tokens.completion_tokens * price.outputUsdPer1MTokens) / 1_000_000;
      if (!Number.isFinite(estimate)) {
        bucket.unpriced_calls++;
        continue;
      }
      bucket.priced_calls++;
      bucket.known_estimate_usd = (bucket.known_estimate_usd ?? 0) + estimate;
    }
  }

  snapshot() {
    return {
      since: this.since,
      totals: { ...this.totals },
      by_model: [...this.rows.values()].map((row) => ({ ...row }))
    };
  }
}
