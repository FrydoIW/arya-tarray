import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { HttpError } from "../lib/http.js";
import { captureRequestScope } from "./request-trace.js";

interface TokenPayload extends jwt.JwtPayload {
  sub: string;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  captureRequestScope();
  const header = req.headers.authorization;

  if (!header?.startsWith("Bearer ")) {
    return next(new HttpError(401, "Authentication required"));
  }

  try {
    const token = header.slice(7);
    const payload = jwt.verify(token, env.jwtSecret) as TokenPayload;

    if (!payload.sub) {
      return next(new HttpError(401, "Invalid or expired token"));
    }

    req.auth = { userId: payload.sub };
    next();
  } catch {
    next(new HttpError(401, "Invalid or expired token"));
  }
}
