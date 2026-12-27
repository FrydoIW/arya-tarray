import type { Request, Response } from "express";
import { loginSchema } from "./auth.schema.js";
import { getCurrentUser, login, LoginRateLimitError } from "./auth.service.js";
import { logStep } from "../../middleware/request-trace.js";
import { clearSessionCookie, setSessionCookie } from "./auth.cookie.js";

export async function loginController(req: Request, res: Response) {
  logStep("login.validation", "Checking login input");
  const input = loginSchema.parse(req.body);
  try {
    const { token, user, sessionLifetimeMs } = await login(input, req.ip || req.socket.remoteAddress || "unknown");
    setSessionCookie(res, token, input.remember ? sessionLifetimeMs : undefined);
    res.json({ user });
  } catch (error) {
    if (error instanceof LoginRateLimitError) res.setHeader("Retry-After", String(error.retryAfterSeconds));
    throw error;
  }
}

export function logoutController(_req: Request, res: Response) {
  clearSessionCookie(res);
  res.json({ ok: true });
}

export async function meController(req: Request, res: Response) {
  res.json(await getCurrentUser(req.auth!.userId));
}
