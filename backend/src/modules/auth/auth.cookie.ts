import type { CookieOptions, Request, Response } from "express";
import { env } from "../../config/env.js";

const prefix = env.secureSessionCookie ? "__Host-" : "";
const name = `${prefix}arya_session`;
const options: CookieOptions = { httpOnly: true, secure: env.secureSessionCookie, sameSite: "strict", path: "/" };

export function sessionCookie(req: Request) {
  const matches = req.headers.cookie?.split(";").map(part => part.trim()).filter(part => part.startsWith(`${name}=`));
  return matches?.length === 1 ? matches[0].slice(name.length + 1) : undefined;
}

export function setSessionCookie(res: Response, token: string, maxAge?: number) {
  res.cookie(name, token, { ...options, maxAge });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(name, options);
}
