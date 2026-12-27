import { clearWorkspaceTabsSession } from "./workspace-tabs-session";
import { clearWorkspaceCache } from "./workspace-cache";
import { newGlobId, saveLoginErrorReport, showErrorReport, type ErrorReport } from "./error-reporting";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:4000/api";

const TOKEN_KEY = "arya_token";
const USER_KEY = "arya_user";
const REQUEST_ID_HEADER = "X-Request-Id";
let redirectingToLogin = false;

function storages() {
  if (typeof window === "undefined") return [];
  return [window.localStorage, window.sessionStorage];
}

export function getToken() {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_KEY) ?? window.sessionStorage.getItem(TOKEN_KEY);
}

export function setSession(token: string, user: unknown, remember = true) {
  if (typeof window === "undefined") return;
  clearWorkspaceCache();
  clearWorkspaceTabsSession();
  const target = remember ? window.localStorage : window.sessionStorage;
  const other = remember ? window.sessionStorage : window.localStorage;
  other.removeItem(TOKEN_KEY);
  other.removeItem(USER_KEY);
  target.setItem(TOKEN_KEY, token);
  target.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession() {
  clearWorkspaceCache();
  for (const storage of storages()) {
    storage.removeItem(TOKEN_KEY);
    storage.removeItem(USER_KEY);
  }
  clearWorkspaceTabsSession();
}

export function isAbortError(error: unknown) {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : error instanceof Error && error.name === "AbortError";
}

type ApiRequestOptions = {
  publicRequest?: boolean;
  silent?: boolean;
  silentStatus?: number;
};

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly globId: string,
    public readonly errorTime: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "ApiRequestError";
  }
}

async function request<T>(
  path: string,
  init: RequestInit,
  options: ApiRequestOptions,
  readResponse: (response: Response) => Promise<T>
): Promise<T> {
  const globId = newGlobId();
  const start = performance.now();
  const method = init.method ?? "GET";
  const requestPath = path.split("?", 1)[0];
  const consoleLabel = `[Arya] [glob=${globId}] ${method} ${requestPath}`;
  const token = options.publicRequest ? null : getToken();
  const headers = new Headers(init.headers);
  headers.set(REQUEST_ID_HEADER, globId);
  if (token) headers.set("Authorization", "Bearer " + token);
  if (!(init.body instanceof FormData) && init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response | undefined;
  try {
    if (process.env.NODE_ENV !== "production") console.debug(`${consoleLabel} | Sending request`);
    response = await fetch(API_BASE + path, { ...init, headers, cache: "no-store" });
    if (response.ok) {
      const result = await readResponse(response);
      if (process.env.NODE_ENV !== "production") {
        console.debug(`${consoleLabel} | HTTP ${response.status} in ${(performance.now() - start).toFixed(1)}ms`);
      }
      return result;
    }

    const payload = await response.json().catch(() => null);
    init.signal?.throwIfAborted();
    throw new ApiRequestError(
      typeof payload?.message === "string" ? payload.message : "Request failed (HTTP " + response.status + ").",
      response.status,
      response.headers.get(REQUEST_ID_HEADER) ?? (typeof payload?.globId === "string" ? payload.globId : globId),
      typeof payload?.errorTime === "string" ? payload.errorTime : new Date().toISOString()
    );
  } catch (cause) {
    const interrupted = init.signal?.aborted ? init.signal.reason : cause;
    if (isAbortError(interrupted)) throw interrupted;
    const timedOut = interrupted instanceof Error && interrupted.name === "TimeoutError";
    const message = timedOut ? "The server took too long to respond. Try again."
      : response ? "The server response could not be read. Try again."
        : "Could not connect to the server. Check the connection and try again.";
    const error = cause instanceof ApiRequestError ? cause : new ApiRequestError(
      message, response?.status ?? 0, response?.headers.get(REQUEST_ID_HEADER) ?? globId, new Date().toISOString(), { cause: interrupted }
    );
    const report: ErrorReport = { globId: error.globId, message: error.message, errorTime: error.errorTime };
    console.warn(`[Arya] [glob=${error.globId}] ${method} ${requestPath} | ${error.status ? `HTTP ${error.status}` : "No HTTP response"}`, {
      globId: error.globId,
      errorTime: error.errorTime,
      status: error.status,
      durationMs: Math.round(performance.now() - start),
      action: timedOut ? "request.timeout"
        : cause instanceof ApiRequestError ? "response.rejected"
          : response ? "response.unreadable" : "request.connection_failed"
    });

    if (typeof window === "undefined" || redirectingToLogin) throw error;
    if (error.status === 401 && !options.publicRequest && token === getToken() && window.location.pathname !== "/login") {
      redirectingToLogin = true;
      saveLoginErrorReport(report);
      clearSession();
      window.location.href = "/login";
    } else if (!options.silent && options.silentStatus !== error.status) {
      showErrorReport(report);
    }
    throw error;
  }
}

export function apiFetch<T>(path: string, init: RequestInit = {}, options: ApiRequestOptions = {}): Promise<T> {
  return request(path, init, options, (response) => response.json());
}

export function apiFetchBlob(path: string, init: RequestInit = {}, fallbackFileName = "report.pdf") {
  return request(path, init, {}, async (response) => {
    const disposition = response.headers.get("Content-Disposition") ?? "";
    const fileNameMatch = /filename="?([^";]+)"?/i.exec(disposition);
    return {
      blob: await response.blob(),
      fileName: fileNameMatch?.[1] ?? fallbackFileName
    };
  });
}
