import { RequestLog } from "./types.js";
import { sanitizeErrorMessage } from "./errors.js";

export function logEvent(event: RequestLog): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...event }, (_, value) =>
    typeof value === "string" ? sanitizeErrorMessage(value) : value);
  process.stdout.write(`${line}\n`);
}
