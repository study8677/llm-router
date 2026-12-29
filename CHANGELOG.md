# Changelog

All notable changes to LLM Router will be documented in this file.

The project follows a lightweight changelog style until the first stable release.

## Unreleased

- `POST /v1/chat/completions` now rejects `null` and other non-object JSON bodies with HTTP 400 instead of returning HTTP 500 on `null`.
- `POST /admin/config` now rejects JSON arrays with HTTP 400 and preserves the selected router model.
- Admin page replaces the previous saved confirmation with an unconfirmed-save message when a save request loses its connection, leaving the selection and manual retry intact.
- Added per-model usage, routing overhead, failure counts and partial cost estimates in Admin and `GET /admin/usage`.
- Kept SSE payloads intact and removed free-form routing explanations from logs.
- Applied upstream deadlines through response bodies and first stream bytes, with cancellation on disconnect.
- Corrected the compiled entry point for `npm start`.

## 0.1.1

- Added local Admin page at `/admin`.
- Added runtime router-model selection for `auto`, `auto-coding`, and `auto-longtext`.
- Added local `.llm-router.local.json` runtime config persistence.
- Added protected `/admin/config` API for reading and saving router settings.
- Added tests for manual router-model selection, Admin API auth, and unavailable saved models.

## 0.1.0

- Added OpenAI-compatible `POST /v1/chat/completions`.
- Added `GET /v1/models` and `GET /health`.
- Added virtual models: `auto`, `auto-coding`, `auto-longtext`.
- Added cheapest known-price router model selection.
- Added structured router JSON decisions.
- Added non-streaming and streaming Chat Completions forwarding.
- Added auto fallback on timeout, network error, `429`, and `5xx`.
- Added tool calling passthrough.
- Added multimodal routing payload redaction for base64-heavy inputs.
- Added structured JSON logs and routing headers.
