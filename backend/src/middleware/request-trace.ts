import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { writeLog, type LogEntry } from "../lib/logger.js";

export const REQUEST_ID_HEADER = "X-Request-Id";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type RequestTrace = {
  id: string;
  req: Request;
  scope: string;
  sequence: number;
};

const requestContext = new AsyncLocalStorage<RequestTrace>();

function writeRequestLog(trace: RequestTrace, entry: LogEntry) {
  const route = typeof trace.req.route?.path === "string" ? trace.req.route.path : "";
  writeLog({
    ...entry,
    requestId: trace.id,
    method: trace.req.method,
    route: (trace.req.baseUrl || trace.scope) + route || undefined,
    sequence: ++trace.sequence
  });
}

export function captureRequestScope() {
  const trace = requestContext.getStore();
  if (trace?.req.baseUrl) trace.scope = trace.req.baseUrl;
}

export function logRequestEvent(entry: LogEntry) {
  const trace = requestContext.getStore();
  if (!trace) return;
  captureRequestScope();
  writeRequestLog(trace, entry);
}

export function logStep(action: string, message: string) {
  logRequestEvent({ level: "info", action, message });
}

export const requestTrace: RequestHandler = (req, res, next) => {
  const requestId = req.get(REQUEST_ID_HEADER);
  const trace = { id: requestId && UUID_V4.test(requestId) ? requestId : randomUUID(), req, scope: "", sequence: 0 };
  const start = process.hrtime.bigint();
  const quiet = req.method === "OPTIONS" || req.path === "/health";
  res.setHeader(REQUEST_ID_HEADER, trace.id);
  if (!quiet) writeRequestLog(trace, { level: "info", action: "request.started", message: "Request received" });
  res.once("finish", () => {
    if (quiet && res.statusCode < 400) return;
    writeRequestLog(trace, {
      level: "info", action: "request.finished", message: "Response sent",
      status: res.statusCode, duration: Number(process.hrtime.bigint() - start),
      outcome: res.statusCode < 400 ? "success" : "failure"
    });
  });
  res.once("close", () => {
    if (res.writableFinished || quiet) return;
    writeRequestLog(trace, {
      level: "info", action: "request.disconnected", message: "Connection closed before response finished",
      duration: Number(process.hrtime.bigint() - start), outcome: "unknown"
    });
  });
  requestContext.run(trace, next);
};
