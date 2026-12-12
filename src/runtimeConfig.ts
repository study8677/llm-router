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
      throw error;
    }
  }

  get(): RuntimeRouterConfig {
    return { ...this.config };
  }

  update(next: RuntimeRouterConfig): Promise<RuntimeRouterConfig> {
    const value = normalizeRuntimeConfig(next);
    // Serialize writes to the shared temporary file. A failed request must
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
    const tempPath = `${this.path}.${process.pid}.tmp`;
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
  if (!value || typeof value !== "object") {
    return {};
  }

  const routerModelId = (value as { routerModelId?: unknown; router_model_id?: unknown }).routerModelId ?? (value as { router_model_id?: unknown }).router_model_id;
  if (typeof routerModelId !== "string") {
    return {};
  }

  const trimmed = routerModelId.trim();
  return trimmed ? { routerModelId: trimmed } : {};
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}
