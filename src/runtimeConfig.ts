import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { RuntimeConfigProvider, RuntimeRouterConfig } from "./types.js";

export class RuntimeConfigStore implements RuntimeConfigProvider {
  private config: RuntimeRouterConfig = {};
  private readonly path: string;
  private pending = Promise.resolve();

  constructor(path: string) {
    this.path = resolve(process.cwd(), path);
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.path, "utf8");
      this.config = normalizeRuntimeConfig(JSON.parse(raw));
    } catch (error) {
      if (isNotFound(error)) {
        this.config = {};
        return;
      }
      if (error instanceof SyntaxError) {
        // JSON.parse diagnostics can include the contents of the config file.
        throw new Error("Invalid runtime configuration JSON");
      }
      throw error;
    }
  }

  get(): RuntimeRouterConfig {
    return { ...this.config };
  }

  async update(next: RuntimeRouterConfig): Promise<RuntimeRouterConfig> {
    const value = normalizeRuntimeConfig(next);
    // Commit updates in request order. A failed request must
    // neither change the effective model nor poison subsequent saves.
    const write = this.pending.then(async () => {
      await this.save(value);
      this.config = value;
      return this.get();
    });
    this.pending = write.then(() => {}, () => {});
    return write;
  }

  private async save(value: RuntimeRouterConfig): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tempPath = `${this.path}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
      await rename(tempPath, this.path);
    } catch (error) {
      await unlink(tempPath).catch(() => {});
      throw error;
    }
  }
}

function normalizeRuntimeConfig(value: unknown): RuntimeRouterConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Runtime configuration must be a JSON object");
  }

  const routerModelId = (value as { routerModelId?: unknown; router_model_id?: unknown }).routerModelId ?? (value as { router_model_id?: unknown }).router_model_id;
  if (routerModelId == null) return {};
  if (typeof routerModelId !== "string") throw new Error("Runtime router model must be a string or null");

  const trimmed = routerModelId.trim();
  return trimmed ? { routerModelId: trimmed } : {};
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}
