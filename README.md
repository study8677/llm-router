<div align="center">

# LLM Router

**Turn any OpenAI-compatible relay into an intelligent local AI gateway with automatic model routing.**

[English](README.md) | [简体中文](README_CN.md)

[![CI](https://github.com/study8677/llm-router/actions/workflows/ci.yml/badge.svg)](https://github.com/study8677/llm-router/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933)
![OpenAI compatible](https://img.shields.io/badge/OpenAI-compatible-111827)
![Streaming](https://img.shields.io/badge/streaming-SSE-2563eb)

`auto` / `auto-coding` / `auto-longtext`

[Offline Demo](#offline-demo-no-api-key-needed) · [Quick Start](#3-minute-quick-start) · [Virtual Models](#virtual-models) · [Architecture](#architecture) · [Docker](#docker) · [Docs](#documentation)

</div>

LLM Router sits between your client/SDK and an existing OpenAI-compatible upstream relay. Your client keeps calling `/v1/chat/completions` as usual—just set the model to `auto`, `auto-coding`, or `auto-longtext`. The router inspects request intent, model pricing, capability hints, and fallback policy to pick the right real model.

```text
Client / SDK  ->  LLM Router  ->  your existing OpenAI-compatible relay
model=auto        local policy      selected real model
```

Built for developers who already have a `base_url` and API key and want simple tasks to stay cheap while hard coding, long-context reasoning, architecture planning, and security reviews get frontier quality.

## What You Get

- **One stable endpoint**: Point any client to `base_url=http://127.0.0.1:8787/v1`.
- **Three virtual models**: `auto`, `auto-coding`, and `auto-longtext` for general, engineering, and long-text workloads.
- **OpenAI-compatible**: Supports Chat Completions, verbatim SSE streaming, tools/function calling, and multimodal passthrough.
- **Cost-aware routing**: The router model only outputs a JSON routing decision; the final answer is always a separate upstream call.
- **Observable fallback**: Response headers, process-local `/admin/usage` estimates, and structured JSON logs trace every route and retry.

## Offline Demo (No API Key Needed)

Want to try the real router, Admin UI, SSE streaming, and usage metering completely offline without `.env` or any external LLM calls?

```bash
npm ci
npm run demo
```

This starts the real `llm-router` server alongside an in-process loopback mock upstream on random `127.0.0.1` ports (`[MOCK OFFLINE DEMO]` responses only; ignores `.env`). Open the printed `/admin` URL in your browser or run the printed `curl` commands. Press `Ctrl+C` to stop and automatically clean up the temporary config directory.

To run an automated non-interactive end-to-end verification and exit cleanly:

```bash
npm run demo -- --check
```

## 3-Minute Quick Start

```bash
git clone https://github.com/study8677/llm-router.git
cd llm-router
npm install
cp .env.example .env
```

Edit `.env` with your upstream relay:

```bash
UPSTREAM_BASE_URL=https://your-relay.example.com
UPSTREAM_API_KEY=sk-your-upstream-key
```

Build and start:

```bash
npm run build
npm start
```

Open the local Admin page:

```text
http://127.0.0.1:8787/admin
```

From `/admin`, you can inspect upstream models, switch the `auto` router model between cheapest known-price automatic selection and a manual override, and view process-local call/cost breakdowns. Settings persist to `.llm-router.local.json` (failed disk writes keep the previous active model intact).

Point your client to:

```bash
base_url=http://127.0.0.1:8787/v1
api_key=any-placeholder
model=auto
```

If `ROUTER_API_KEY` is set, clients and `/admin` API requests must provide that local key (`Authorization: Bearer <ROUTER_API_KEY>` or `x-router-api-key`).

## Virtual Models

### `auto`

General-purpose entry point for Q&A, translation, rewriting, reasoning, and daily requests. Simple tasks prefer low-cost models; complex reasoning escalates to stronger models.

### `auto-coding`

Engineering entry point for code generation, debugging, architecture planning, repo-wide migrations, PR reviews, and security analysis. Simple coding uses a coding specialist when available; complex engineering escalates to the strongest frontier model.

### `auto-longtext`

Long-context entry point for summarization, extraction, contract/document analysis, and multi-document reasoning. Simple extraction uses a low-cost long-context model; complex analysis picks a stronger reasoning model.

Passing any real upstream model ID directly bypasses the router model and forwards straight to the upstream relay.

## Architecture

```mermaid
flowchart LR
  Client["Client / SDK"] --> Router["LLM Router"]
  Router --> RouteModel["Router model<br/>auto cheapest or manual"]
  RouteModel --> Decision["Routing JSON"]
  Decision --> Router
  Router --> AnswerModel["Selected answer model"]
  AnswerModel --> Client
```

Routing happens in two isolated stages:

1. The router model receives the sanitized routing payload, candidate models, pricing, capability hints, and virtual model intent, returning strict routing JSON. By default this uses the cheapest model with a valid known price (malformed, negative, or missing prices cannot win automatic selection and are never billed as free).
2. The target answer model independently processes the original request. Even if the router model and target model share the same ID, the answer call is always executed separately.

On timeout, network error, `429`, or `5xx`, auto routing retries with a different candidate up to `AUTO_MAX_ATTEMPTS`. Streaming responses only fall back before the first upstream bytes are sent; client disconnects cancel upstream requests and count incomplete streams once without double-billing.

See [Architecture](docs/ARCHITECTURE.md) and [Routing Behavior](docs/ROUTING_BEHAVIOR.md) for details.

## API

Health check:

```bash
curl http://localhost:8787/health
```

Model list:

```bash
curl http://localhost:8787/v1/models
```

Auto routing:

```bash
curl http://localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "Explain binary search in one paragraph."}]
  }'
```

Streaming auto routing:

```bash
curl -N http://localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{
    "model": "auto-coding",
    "stream": true,
    "messages": [{"role": "user", "content": "Write a TypeScript debounce function."}]
  }'
```

Response headers expose routing metadata:

```text
x-llm-router-request-id
x-llm-router-original-model
x-llm-router-target-model
```

## Capability Matrix

| Category | Current Support |
| --- | --- |
| OpenAI-compatible API | `POST /v1/chat/completions`, `GET /v1/models`, `GET /health` |
| Chat Completions | JSON responses, verbatim SSE streaming, auto fallback |
| Request passthrough | `tools` / `function_calling`, multimodal Chat Completions |
| Planned | `/v1/embeddings`, `/v1/responses`, Anthropic Messages API |

## Routing Policy

The default policy balances cost on simple tasks with quality on hard ones:

- Simple chat, rewriting, translation, short Q&A: prefers `gpt-5.4-mini` or other low-cost capable models.
- Simple coding, small snippets, syntax help, direct bug fixes: prefers `gpt-5.3-codex`.
- Hard coding, architecture planning, repo-wide migrations, complex debugging, PR/security reviews: prefers the strongest frontier model (such as `gpt-5.5`) with `xhigh` reasoning effort.
- Simple long-text extraction or summarization: selects a low-cost long-context model.
- Complex long-context reasoning or high-risk analysis: selects the strongest frontier model with `high` or `xhigh`.

See [Configuration](docs/CONFIGURATION.md) for environment variables and policy tuning.

## Usage & Cost Tracking

Open the "本次运行的调用与费用" panel on `/admin` or query [`GET /admin/usage`](docs/OPERATIONS.md#usage-and-cost-estimates). Router calls, answer calls, and fallback retries are tracked separately:

- `known_estimate_usd` sums **only** completed calls with both valid token counts and valid pricing. Unpriced or incomplete calls are never treated as `$0`.
- Explicit `input_cost_per_million` / `output_cost_per_million` upstream fields preserve their declared per-million units (including small rates like `0.0005`).
- For SSE, the router observes upstream usage blocks verbatim without injecting `stream_options`; clients may pass `"stream_options": {"include_usage": true}` if supported by their relay.
- Counters are process-local in memory and reset on restart. Configure `ROUTER_API_KEY` whenever exposing the service beyond trusted localhost clients.

## Local Admin

Visit `http://127.0.0.1:8787/admin` to inspect models, check health/usage, and choose the router model for `auto`, `auto-coding`, and `auto-longtext`:

- **Automatic**: uses the cheapest model with valid known pricing.
- **Manual**: pins a chosen upstream model as the router model. If that model is no longer listed, pick an available replacement or explicitly switch to Automatic before saving.
- If a refresh loses its connection, the model list and your selection stay visible. Click **刷新** to retry loading the saved configuration.
- **Authentication**: when `ROUTER_API_KEY` is configured, the HTML shell loads locally while `/health`, `/admin/config`, `/admin/usage`, and `/v1/*` enforce Bearer or `x-router-api-key` auth.

## Multimodal & Tool Calling

- `tools`, `tool_choice`, `parallel_tool_calls`, legacy `functions`, and `function_call` pass through to the selected model.
- Tool-calling and vision inputs populate `required_capabilities` in the internal routing payload.
- Final multimodal payloads are forwarded verbatim; during routing, base64 data URLs and oversized base64/URL strings are replaced with metadata so the router model context stays compact.

## Docker

```bash
cp .env.example .env
docker compose up --build
```

The container runs as the unprivileged `node` user with `/app` read-only and persists relative runtime config files inside `/var/lib/llm-router/state` (backed by the `router-data` volume), so Admin settings survive container restarts. See [Operations](docs/OPERATIONS.md) for deployment details.

## Documentation

- [Configuration](docs/CONFIGURATION.md): environment variables, Admin API, fallback, and auth.
- [Routing Behavior](docs/ROUTING_BEHAVIOR.md): routing inputs, decisions, retries, and edge cases.
- [Client Examples](docs/CLIENTS.md): SDK and tool integration examples.
- [Architecture](docs/ARCHITECTURE.md): two-stage routing and internal data flow.
- [Operations](docs/OPERATIONS.md): Docker persistence, usage metering, logs, and production notes.
- [FAQ](docs/FAQ.md): frequently asked questions.
- [Roadmap](docs/ROADMAP.md): upcoming milestones.
- [Contributing](CONTRIBUTING.md): contribution guidelines.
- [Security](SECURITY.md): security policy.

## Development

```bash
npm install
npm run check
npm run demo -- --check
```

Live upstream routing evaluation (requires a real `.env` and calls your configured upstream relay):

```bash
npm run test:live-routing
```

## Security

- Never commit `.env` or upstream API keys.
- Set `ROUTER_API_KEY` if the server is reachable from anything other than trusted local processes.
- JSON request bodies are limited to 32 MiB; larger requests are rejected with HTTP 413 before any upstream call.
- Do not expose the router directly to the public internet without TLS and authentication.
- Report vulnerabilities via GitHub private vulnerability reporting.

## License

[MIT](LICENSE)
