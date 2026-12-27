import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { HttpError } from "../lib/http.js";
import { captureRequestScope } from "./request-trace.js";
import { sessionCookie } from "../modules/auth/auth.cookie.js";

interface TokenPayload extends jwt.JwtPayload {
  sub: string;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  captureRequestScope();
  const header = req.headers.authorization;

  const token = header ? (header.startsWith("Bearer ") ? header.slice(7) : undefined) : sessionCookie(req);
  if (!token) {
    return next(new HttpError(401, "Authentication required"));
  }

  try {
    const payload = jwt.verify(token, env.jwtSecret, { algorithms: ["HS256"] }) as TokenPayload;

    if (typeof payload.sub !== "string" || !payload.sub) {
      return next(new HttpError(401, "Invalid or expired token"));
    }

    req.auth = { userId: payload.sub };
    next();
  } catch {
    next(new HttpError(401, "Invalid or expired token"));
  }
}
