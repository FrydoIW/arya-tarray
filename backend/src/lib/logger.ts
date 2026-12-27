import { env } from "../config/env.js";

type LogLevel = "info" | "warn" | "error";

export type LogEntry = {
  level: LogLevel;
  action: string;
  message: string;
  timestamp?: string;
  requestId?: string;
  sequence?: number;
  method?: string;
  route?: string;
  status?: number;
  duration?: number;
  outcome?: "success" | "failure" | "unknown";
  error?: { type: string; code?: string; stack_trace?: string };
};

export function writeLog({
  level, action, message, timestamp = new Date().toISOString(), requestId, sequence,
  method, route, status, duration, outcome, error
}: LogEntry) {
  if (env.logFormat === "json") {
    // A single stream preserves event order when the desktop process captures the output.
    console.log(JSON.stringify({
      "@timestamp": timestamp,
      service: { name: "arya-tarray-backend", environment: process.env.NODE_ENV ?? "development" },
      log: { level },
      event: { action, sequence, duration, outcome },
      http: requestId ? {
        request: { id: requestId, method },
        route,
        response: status === undefined ? undefined : { status_code: status }
      } : undefined,
      message,
      error
    }));
    return;
  }

  const fields = [
    timestamp,
    level.toUpperCase().padEnd(5),
    requestId ? `[glob=${requestId} #${sequence}]` : null,
    method, route, action,
    status === undefined ? null : `status=${status}`,
    duration === undefined ? null : `${(duration / 1e6).toFixed(1)}ms`,
    error?.type, error?.code
  ].filter(Boolean);
  console.log(`${fields.join(" ")} | ${message}${error?.stack_trace ? "\n" + error.stack_trace : ""}`);
}
