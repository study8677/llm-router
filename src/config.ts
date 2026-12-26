import { AppConfig } from "./types.js";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadDotEnvFile(): void {
  const path = resolve(process.cwd(), ".env");
  if (!existsSync(path)) {
    return;
  }

  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim().replace(/^export\s+/, "");
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separator = trimmed.indexOf("=");
    if (separator === -1) {
      continue;
    }

    const key = trimmed.slice(0, separator).trim();
    if (/^[\w.-]+$/.test(key) && process.env[key] === undefined) {
      process.env[key] = parseEnvValue(trimmed.slice(separator + 1).trim());
    }
  }
}

function parseEnvValue(value: string): string {
  const quoted = value.match(/^(["'])(.*?)\1\s*(?:#.*)?$/);
  if (quoted) return quoted[2];
  // Keep literal hashes in unquoted tokens such as passwords.
  return value.split(/(?:^|\s)#/, 1)[0].trimEnd();
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value.trim();
}

export function parsePositiveInteger(name: string, raw: string | undefined, defaultValue: number): number {
  if (raw === undefined || raw.trim() === "") {
    return defaultValue;
  }

  const value = raw.trim();
  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be a positive integer`);
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

export function parseUpstreamTimeoutMs(raw: string | undefined): number {
  const timeout = parsePositiveInteger("UPSTREAM_TIMEOUT_MS", raw, 30_000);
  const maxDelay = 2_147_483_647;
  if (timeout > maxDelay) {
    throw new Error(`UPSTREAM_TIMEOUT_MS must be at most ${maxDelay} ms for Node.js timers`);
  }
  return timeout;
}

function intEnv(name: string, defaultValue: number): number {
  return parsePositiveInteger(name, process.env[name], defaultValue);
}

function normalizeBaseUrl(raw: string): string {
  // Paths are appended to this base. Queries and fragments would swallow them.
  if (!/^https?:\/\/[^/\\?#@]+(?:\/|$)/i.test(raw) || /[\\?#\s\x00-\x1f\x7f]/.test(raw) || !URL.canParse(raw)) {
    throw new Error("UPSTREAM_BASE_URL must be an HTTP(S) URL without credentials, query or fragment");
  }
  return new URL(raw).href.replace(/\/+$/, "");
}

export function loadConfig(): AppConfig {
  loadDotEnvFile();

  const port = intEnv("PORT", 8787);
  if (port > 65535) {
    throw new Error("PORT must be at most 65535");
  }

  return {
    port,
    upstreamBaseUrl: normalizeBaseUrl(requiredEnv("UPSTREAM_BASE_URL")),
    upstreamApiKey: requiredEnv("UPSTREAM_API_KEY"),
    routerApiKey: process.env.ROUTER_API_KEY?.trim() || undefined,
    runtimeConfigPath: process.env.LLM_ROUTER_CONFIG_PATH?.trim() || ".llm-router.local.json",
    upstreamTimeoutMs: parseUpstreamTimeoutMs(process.env.UPSTREAM_TIMEOUT_MS),
    autoMaxAttempts: intEnv("AUTO_MAX_ATTEMPTS", 2)
  };
}
