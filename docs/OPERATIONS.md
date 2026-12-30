# Operations

## Run locally

```bash
npm install
npm run build
npm start
```

## Run with Docker

```bash
cp .env.example .env
docker compose up --build
```

The runtime runs as the unprivileged `node` user. Compose persists relative router settings under `/var/lib/llm-router/state` in the `router-data` volume. A failed save leaves the previous model active. Usage counters remain process-local.

## Health check

```bash
curl http://127.0.0.1:8787/health
```

The response includes the number of upstream models loaded at startup.

## Usage and cost estimates

The Admin page and `GET /admin/usage` share the same process-local counters. The endpoint uses the configured router API key. Without a key, use a trusted local network only.

When the per-model usage table is wider than the screen, press Tab to focus its scroll region and use the left and right arrow keys to see more columns.

```bash
curl http://127.0.0.1:8787/admin/usage \
  -H "Authorization: Bearer $ROUTER_API_KEY"
```

`since` identifies the start of this process. `totals` aggregates upstream calls. `by_model` separates the requested upstream model and its role (`router` or `answer`). One auto request normally includes two calls. A failed answer followed by a new routing decision and a successful answer creates four calls.

The Admin usage table shows missing usage and missing prices separately for each model and stage. Each finished call falls into one category:

| Field | Meaning |
| --- | --- |
| `failed_calls` | Transport failed, the client disconnected, or an SSE stream reported an error or lacked the final `[DONE]`. |
| `missing_usage_calls` | A completed call lacked valid nonnegative integer prompt and completion counts. |
| `unpriced_calls` | Usage was reported but a valid estimate could not be calculated. |
| `priced_calls` | Both token counts and usable rates were available. |

`known_estimate_usd` sums **only** the priced calls, using the existing registry rates per million input and output tokens. It is `null` until at least one call is priced. Check `priced_calls / calls` before comparing totals. `price_source` identifies an upstream or catalog rate. The estimate excludes provider-specific billing adjustments such as caching, tiering, discounts and failed-call charges.

Explicit `input_cost_per_million` and `output_cost_per_million` values take priority and keep their declared units. Generic relay rates still use the existing unit heuristic. Malformed or negative rates are ignored. Verify relay units before comparing spend.

For SSE, the router reads the last valid usage block without modifying the request or response. A client can opt into `stream_options.include_usage` if its relay supports that option. Lines longer than 65,536 characters are forwarded but ignored for metering. Aggregates contain no prompts, generated text or keys. They reset on restart and cover only one server process.

## Logs

Logs are JSON lines written to stdout.

Important events:

- `server_started`
- `request_completed`
- `request_failed`
- `stream_incomplete`
- `request_failed_after_headers`
- `auto_route_decision`
- `auto_route_applied`
- `auto_answer_failed`
- `auto_stream_answer_failed`

## Production notes

- Set `ROUTER_API_KEY` if the router is reachable by anything other than local trusted clients.
- Keep the service behind a private network or reverse proxy.
- Do not expose the service publicly without TLS and authentication.
- Monitor upstream errors, especially `429`, timeout, and `5xx`.
- Rotate upstream keys if logs or config files are accidentally shared.
