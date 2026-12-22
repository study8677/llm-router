<div align="center">

# LLM Router

**把普通 OpenAI-compatible 中转站，升级成会自动选模型的本地 AI Gateway。**

[English](README.md) | [简体中文](README_CN.md)

[![CI](https://github.com/study8677/llm-router/actions/workflows/ci.yml/badge.svg)](https://github.com/study8677/llm-router/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933)
![OpenAI compatible](https://img.shields.io/badge/OpenAI-compatible-111827)
![Streaming](https://img.shields.io/badge/streaming-SSE-2563eb)

`auto` / `auto-coding` / `auto-longtext`

[离线演示](#离线演示无需真实-api-key) · [快速开始](#3-分钟启动) · [虚拟模型](#虚拟模型) · [架构](#架构) · [路由策略](#路由策略) · [Docker](#docker) · [文档](#文档)

</div>

LLM Router 运行在你的客户端和上游中转站之间。客户端继续使用熟悉的 `/v1/chat/completions`，只需要把模型名写成 `auto`、`auto-coding` 或 `auto-longtext`，路由器会根据请求内容、模型价格、能力约束和失败重试策略，选择更合适的真实模型。

```text
Client / SDK  ->  LLM Router  ->  your existing OpenAI-compatible relay
model=auto        local policy      selected real model
```

适合已经有 `base_url` 和 API Key，但不想每次手动切模型的人：简单任务尽量便宜，复杂 coding、长文本推理、架构规划和安全 review 不为了省钱牺牲质量。

## 你会得到什么

- **一个统一入口**：客户端只配一次 `base_url=http://127.0.0.1:8787/v1`。
- **三个虚拟模型**：`auto`、`auto-coding`、`auto-longtext` 覆盖日常、工程和长文本场景。
- **OpenAI 兼容**：支持 Chat Completions、SSE streaming、tools/function calling 和多模态透传。
- **成本感知路由**：路由模型只负责决策，回答仍由被选中的真实模型完成。
- **可观测 fallback**：响应 header、进程内 `/admin/usage` 统计和结构化日志记录原始模型、目标模型、路由过程和重试。

## 离线演示（无需真实 API Key）

想在不配置 `.env`、不产生任何外部模型调用的前提下，直接体验真实路由器、Admin 页面、SSE 流式输出与用量统计？

```bash
npm ci
npm run demo
```

该命令会在本地随机回环端口（`127.0.0.1`）同时启动**真实 `llm-router` 服务**与一个**进程内 Mock 上游**（响应均明确标注 `[MOCK OFFLINE DEMO]`，不会读取 `.env`）。你可以直接打开终端打印的 `/admin` 地址或复制 `curl` 示例体验；按 `Ctrl+C` 即可优雅关闭并自动清理临时配置目录。

如需运行自动化离线端到端自检并自动退出：

```bash
npm run demo -- --check
```

## 3 分钟启动

```bash
git clone https://github.com/study8677/llm-router.git
cd llm-router
npm install
cp .env.example .env
```

编辑 `.env`，填入你已有的上游中转站：

```bash
UPSTREAM_BASE_URL=https://your-relay.example.com
UPSTREAM_API_KEY=sk-your-upstream-key
```

启动服务：

```bash
npm run build
npm start
```

打开本地配置页：

```text
http://127.0.0.1:8787/admin
```

这里可以查看上游模型、当前生效的路由模型，并把 `auto` 使用的路由模型从“自动选择最便宜已知价格模型”改成“手动指定某个模型”。配置会保存到 `.llm-router.local.json`（磁盘写入失败时会保留内存中原先的生效配置）。

客户端改成：

```bash
base_url=http://127.0.0.1:8787/v1
api_key=任意值
model=auto
```

如果设置了 `ROUTER_API_KEY`，客户端和 `/admin` 接口需要通过 `Authorization: Bearer <ROUTER_API_KEY>` 或 `x-router-api-key` 携带该本地 Key。

## 虚拟模型

### `auto`

通用入口，适合问答、翻译、改写、推理、简单分析和大多数日常请求。简单任务优先低成本模型，困难推理会升到更强模型。

### `auto-coding`

工程入口，适合代码生成、debug、架构设计、repo 级规划、PR review 和安全分析。简单代码任务可以走 coding specialist，复杂工程任务会倾向最强模型。

### `auto-longtext`

长文本入口，适合总结、抽取、合同/文档分析、长上下文推理。简单抽取优先低成本长上下文模型，复杂分析会选择更强推理模型。

你也可以继续传真实模型 ID。真实模型会直接转发，不经过路由模型。

## 架构

```mermaid
flowchart LR
  Client["Client / SDK"] --> Router["LLM Router"]
  Router --> RouteModel["Router model<br/>auto cheapest or manual"]
  RouteModel --> Decision["Routing JSON"]
  Decision --> Router
  Router --> AnswerModel["Selected answer model"]
  AnswerModel --> Client
```

路由是两阶段完成的：

1. 路由模型读取原始请求、候选模型、价格、能力提示和当前虚拟模式，输出结构化路由决策。默认使用最便宜且价格已知的模型（格式错误、负数或缺失单价的模型不会参与自动路由竞价，也不会按免费计费），也可以在本地 Admin 页手动指定。
2. 回答模型独立处理原始请求。即使路由模型和回答模型是同一个 ID，也会再调用一次，不复用路由内容。

遇到 timeout、network error、`429`、`5xx` 时，自动路由会按配置重新路由并重试。流式响应只有在上游还没吐出 chunk 前才能 fallback；客户端主动断开或流中途中断只会按失败记录一次，不会重复计费。

更多细节见 [Architecture](docs/ARCHITECTURE.md) 和 [Routing Behavior](docs/ROUTING_BEHAVIOR.md)。

## API

健康检查：

```bash
curl http://localhost:8787/health
```

模型列表：

```bash
curl http://localhost:8787/v1/models
```

自动路由：

```bash
curl http://localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "Explain binary search in one paragraph."}]
  }'
```

流式自动路由：

```bash
curl -N http://localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{
    "model": "auto-coding",
    "stream": true,
    "messages": [{"role": "user", "content": "Write a TypeScript debounce function."}]
  }'
```

响应 header 会暴露关键路由信息：

```text
x-llm-router-request-id
x-llm-router-original-model
x-llm-router-target-model
```

## 能力矩阵

| 类型 | 当前支持 |
| --- | --- |
| OpenAI-compatible API | `POST /v1/chat/completions`、`GET /v1/models`、`GET /health` |
| Chat Completions | 普通响应、SSE streaming、auto fallback |
| 请求透传 | tools / function calling、多模态 Chat Completions |
| 计划中 | `/v1/embeddings`、`/v1/responses`、Anthropic Messages API |

## 路由策略

默认策略偏向“简单任务省成本，复杂任务保质量”：

- 简单聊天、改写、翻译、短问答：优先 `gpt-5.4-mini` 或其他低成本可用模型。
- 简单代码、小段代码生成、语法帮助、直接 bug 修复：倾向 `gpt-5.3-codex`。
- 困难 coding、架构规划、repo 级迁移、复杂 debug、PR/安全 review：倾向最强前沿模型，例如 `gpt-5.5`，并使用 `xhigh`。
- 简单长文本抽取或总结：选择低成本且长上下文可用的模型。
- 复杂长文本推理、高风险分析：选择最强前沿模型，并使用 `high` 或 `xhigh`。

模型池、价格、能力标签和重试行为都可以通过配置调整。配置入口见 [Configuration](docs/CONFIGURATION.md)。

## 查看路由与回答各花了多少

打开 `/admin` 的「本次运行的调用与费用」，或读取 [`GET /admin/usage`](docs/OPERATIONS.md#usage-and-cost-estimates)。自动路由和最终回答分开统计，每次回退都会再记一笔上游调用。可以看到哪个模型调用多、哪个环节频繁失败，以及多少次调用有足够数据估算费用。

- 估算小计只覆盖同时具备有效 token 用量和已知单价的调用。缺失单价或未完成的流不会按 `$0` 计费，未知费用显示为 `—`，账单以供应商为准。
- 显式 `input_cost_per_million` / `output_cost_per_million` 会保留原单位（例如 `0.0005` 不会被误判成按 token 计价）。
- SSE 只读取上游已有用量。若供应商支持，可在客户端传入 `"stream_options": {"include_usage": true}`。
- 统计只保存在当前进程的内存里，重启清零。对外提供服务时请配置 `ROUTER_API_KEY`。

## 本地 Admin

访问 `http://127.0.0.1:8787/admin` 可以配置 auto 路由第一跳使用的“路由模型”：

- **自动选择**：默认模式，从上游模型列表中选择价格已知且最便宜的模型做路由。
- **手动指定**：固定使用你选择的某个上游模型做路由，适合你希望路由判断也更聪明的场景。如果该模型不再出现在列表中，请先选择一个可用模型，或明确切换到自动选择，再保存。
- 如果刷新时连接中断，页面会保留模型列表和当前选择。点击**刷新**可重新读取已保存的配置。
- 如果设置了 `ROUTER_API_KEY`，页面外壳仍可在本地打开，但 `/health`、`/admin/config`、`/admin/usage` 与 `/v1/*` 都需要携带该本地 Key 才能读取或保存配置。

## 多模态和工具调用

LLM Router 会尽量保持最终请求和原始客户端请求一致：

- `tools`、`tool_choice`、`parallel_tool_calls`、旧版 `functions`、`function_call` 会透传给最终模型。
- 工具调用和多模态请求会在内部路由 payload 里带上 `required_capabilities`。
- 多模态最终请求会原样转发。
- 内部路由请求会把 base64 图片、超长 base64 字符串和超长 URL 替换成元数据，避免路由模型上下文被图片 payload 撑爆。

## Docker

```bash
cp .env.example .env
docker compose up --build
```

容器以非 root 用户 `node` 运行（应用目录只读），相对配置路径会写入 `router-data` 卷挂载的 `/var/lib/llm-router/state`，因此 Admin 配置在容器重启后仍可持久保留。更多部署建议见 [Operations](docs/OPERATIONS.md)。

## 文档

- [Configuration](docs/CONFIGURATION.md)：环境变量、模型池、fallback 和认证配置。
- [Routing Behavior](docs/ROUTING_BEHAVIOR.md)：路由输入、决策、失败重试和边界行为。
- [Client Examples](docs/CLIENTS.md)：常见客户端接入方式。
- [Architecture](docs/ARCHITECTURE.md)：两阶段路由和内部数据流。
- [Operations](docs/OPERATIONS.md)：部署、日志、监控和运行建议。
- [FAQ](docs/FAQ.md)：常见问题。
- [Roadmap](docs/ROADMAP.md)：后续计划，包括更接近 ccswitch 的 CLI 体验。
- [Contributing](CONTRIBUTING.md)：贡献指南。
- [Security](SECURITY.md)：安全策略。

## 开发

```bash
npm install
npm run check
npm run demo -- --check
```

真实上游路由评估（会读取本地 `.env` 并调用真实上游，**非离线演示**）：

```bash
npm run test:live-routing
```

## 安全

默认建议把 LLM Router 作为本机或内网服务使用：

- 不要提交 `.env`。
- 如果服务不是只监听本机可信客户端，请设置 `ROUTER_API_KEY`。
- 不要把本服务无认证暴露到公网。
- 安全问题请使用 GitHub private vulnerability reporting。

## License

[MIT](LICENSE)
