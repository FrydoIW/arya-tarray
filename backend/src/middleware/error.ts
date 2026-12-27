import type { ErrorRequestHandler } from "express";
import multer from "multer";
import { ZodError } from "zod";
import { HttpError, SanitizedInternalError } from "../lib/http.js";
import { logRequestEvent, REQUEST_ID_HEADER } from "./request-trace.js";

function safeErrorDiagnostic(error: unknown) {
  if (!(error instanceof Error)) return { type: typeof error };
  const code = "code" in error && typeof error.code === "string" && /^[A-Z0-9_-]{1,40}$/.test(error.code)
    ? error.code
    : undefined;
  // Omit the first stack line because database clients may embed rendered query
  // arguments (including PII) in the error message. Frames retain useful location data.
  const stackTrace = process.env.NODE_ENV !== "production"
    ? error.stack?.split("\n").slice(1).filter(line => line.trimStart().startsWith("at ")).slice(0, 8).join("\n")
    : undefined;
  return { type: error.name || "Error", code, stack_trace: stackTrace };
}

function errorResponse(error: unknown) {
  if (error instanceof HttpError) {
    return { status: error.status, message: error.message };
  }
  if (error instanceof ZodError) {
    return { status: 400, message: "Validation failed", issues: error.flatten() };
  }
  if (error instanceof multer.MulterError) {
    return { status: error.code === "LIMIT_FILE_SIZE" ? 413 : 400, message: error.message };
  }
  if (error instanceof Error && "type" in error) {
    if (error.type === "entity.parse.failed") return { status: 400, message: "Invalid JSON body" };
    if (error.type === "entity.too.large") return { status: 413, message: "Request body is too large" };
  }
  return { status: 500, message: "Unexpected server error" };
}

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  const globId = String(res.getHeader(REQUEST_ID_HEADER));
  const errorTime = new Date().toISOString();
  const { status, ...response } = errorResponse(error);
  const cause = error instanceof SanitizedInternalError ? error.originalError : error;
  const unexpected = status >= 500;
  const message = error instanceof SanitizedInternalError ? `Operation failed in ${error.context}`
    : unexpected ? "Unexpected server error" : "Request rejected";
  logRequestEvent({
    level: unexpected ? "error" : status === 401 || status === 403 || status === 429 ? "warn" : "info",
    action: unexpected ? "request.failed" : "request.rejected",
    message, timestamp: errorTime, status, outcome: "failure",
    error: unexpected ? safeErrorDiagnostic(cause) : { type: error instanceof Error ? error.name : typeof error }
  });
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.status(status).json({ ...response, globId, errorTime });
};
