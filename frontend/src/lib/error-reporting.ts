export type ErrorReport = {
  globId: string;
  message: string;
  errorTime: string;
};

const loginReportKey = "arya_login_error_report";
const listeners = new Set<() => void>();
let activeReport: ErrorReport | null = null;

export function newGlobId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function subscribeToErrorReport(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getErrorReport() {
  return activeReport;
}

export function showErrorReport(report: ErrorReport) {
  if (activeReport) return;
  activeReport = report;
  for (const listener of listeners) listener();
}

export function dismissErrorReport() {
  activeReport = null;
  for (const listener of listeners) listener();
}

export function saveLoginErrorReport(report: ErrorReport) {
  window.sessionStorage.setItem(loginReportKey, JSON.stringify(report));
}

export function restoreLoginErrorReport() {
  if (window.location.pathname !== "/login") return;
  const value = window.sessionStorage.getItem(loginReportKey);
  if (!value) return;
  window.sessionStorage.removeItem(loginReportKey);
  try {
    const report = JSON.parse(value);
    if (typeof report?.globId === "string" && typeof report.message === "string" && typeof report.errorTime === "string") {
      showErrorReport(report);
    }
  } catch {
    // Ignore an unreadable entry from a previous page load.
  }
}
