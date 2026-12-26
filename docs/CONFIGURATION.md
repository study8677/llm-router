# Configuration

LLM Router reads configuration from environment variables. A local `.env` file in the project root is loaded automatically.

## Required

| Variable | Description |
| --- | --- |
| `UPSTREAM_BASE_URL` | HTTP or HTTPS base URL. Path prefixes are supported. Omit credentials, queries and fragments. Trailing slashes are removed. |
| `UPSTREAM_API_KEY` | API key for the upstream relay. |

## Optional

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8787` | Local HTTP port (integer from 1 to 65535). |
| `ROUTER_API_KEY` | empty | If set, clients must call the router with `Authorization: Bearer <ROUTER_API_KEY>`. |
| `UPSTREAM_TIMEOUT_MS` | `30000` | Deadline in milliseconds through the complete JSON response or the first stream bytes, then a fresh timeout for each pending stream read. |
| `AUTO_MAX_ATTEMPTS` | `2` | Maximum answer-model attempts for auto requests. |
| `LLM_ROUTER_CONFIG_PATH` | `.llm-router.local.json` | Local runtime config file used by the Admin page. |

## Example

```bash
PORT=8787
UPSTREAM_BASE_URL=https://your-relay.example.com
UPSTREAM_API_KEY=sk-your-upstream-key
ROUTER_API_KEY=local-router-key
UPSTREAM_TIMEOUT_MS=30000
AUTO_MAX_ATTEMPTS=2
LLM_ROUTER_CONFIG_PATH=.llm-router.local.json
```

## Local Admin page

Open the local Admin page after the server starts:

```text
http://127.0.0.1:8787/admin
```

The page lets you inspect upstream models and choose which model is used for the first routing call of `auto`, `auto-coding`, and `auto-longtext`.

- `automatic`: use the cheapest model with known pricing as the router model.
- `manual`: use the selected upstream model as the router model, even if its price is unknown.

Save confirmations and errors appear beside the configuration controls in a polite live region, without moving keyboard focus. Editing the selection after starting a save preserves the newer, unsaved selection when the response arrives; the current-status panel continues to show the confirmed configuration. Click Save again to apply the new selection, or Refresh to reload the saved configuration.

The router model still only returns routing JSON. The final answer is always a second independent call to the selected target model.

If `ROUTER_API_KEY` is set, the Admin page shell can still be opened locally, but config reads and writes require the same key. The page stores that key only in the browser's `localStorage`.

The config API is also available directly:

```bash
curl http://127.0.0.1:8787/admin/config \
  -H "Authorization: Bearer local-router-key"

curl -X POST http://127.0.0.1:8787/admin/config \
  -H "content-type: application/json" \
  -H "Authorization: Bearer local-router-key" \
  -d '{"router_model_id":"gpt-5.5"}'
```

Use `{"router_model_id": null}` to return to automatic router-model selection.

If the relay sends headers and then stalls, auto routing can choose another answer model before the first stream bytes. After output starts, the router closes a broken stream without replaying the request. Client disconnects cancel pending routing and answer calls.

## Client configuration

The router accepts JSON objects up to 10 MiB per request, including any inline media. Larger requests return HTTP 413 with code `payload_too_large`.

Use the router as the OpenAI-compatible endpoint:

```bash
base_url=http://127.0.0.1:8787/v1
api_key=local-router-key
model=auto
```

If `ROUTER_API_KEY` is empty, the client API key can be any placeholder value.
