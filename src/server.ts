import type { ServerResponse } from "node:http";
import { loadConfig } from "./config.js";
import { createAppState, createHttpServer } from "./httpServer.js";
import { logEvent } from "./logger.js";
import { sanitizeErrorMessage } from "./errors.js";

function fail(error: unknown, context: "startup" | "server" = "startup") {
  const key = process.env.UPSTREAM_API_KEY;
  const trimmedKey = key?.trim();
  let message = error instanceof Error ? error.message : String(error);
  if (key && trimmedKey && key !== trimmedKey) message = message.replaceAll(key, "***");
  logEvent({ request_id: context, event: "server_failed", error: sanitizeErrorMessage(message, trimmedKey) });
  process.exitCode = 1;
}

async function main() {
  const config = loadConfig();
  const state = await createAppState(config);
  const server = createHttpServer(state);
  const active = new Set<ServerResponse>();
  let started = false;
  let closing = false;
  server.prependListener("request", (_req, res) => {
    if (closing) res.shouldKeepAlive = false;
    active.add(res);
    const finished = () => {
      res.off("finish", finished);
      res.off("close", finished);
      active.delete(res);
      // Streams may have already sent keep-alive headers before shutdown.
      if (closing) server.closeIdleConnections();
    };
    res.once("finish", finished);
    res.once("close", finished);
  });
  const shutdown = () => {
    if (closing) return;
    closing = true;
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    for (const res of active) res.shouldKeepAlive = false;
    const deadline = setTimeout(() => server.closeAllConnections(), 10_000);
    deadline.unref();
    server.close((error) => {
      clearTimeout(deadline);
      if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") {
        return fail(error, "server");
      }
      if (started) logEvent({ request_id: "shutdown", event: "server_stopped" });
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  server.on("error", (error) => {
    fail(error, started ? "server" : "startup");
    shutdown();
  });
  server.listen(config.port, () => {
    started = true;
    logEvent({
      request_id: "startup",
      event: "server_started",
      port: config.port,
      upstream_base_url: new URL(config.upstreamBaseUrl).origin,
      models: state.registry.allIds().length
    });
  });
}

main().catch(fail);
