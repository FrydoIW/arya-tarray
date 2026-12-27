import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./config/env.js";
import { HttpError } from "./lib/http.js";
import { errorHandler } from "./middleware/error.js";
import { REQUEST_ID_HEADER, requestTrace } from "./middleware/request-trace.js";
import { requireAuth } from "./middleware/auth.js";
import { requireActiveUser } from "./middleware/authorization.js";
import { authRouter } from "./modules/auth/auth.routes.js";
import { apiRouter } from "./routes/api.routes.js";
import { sessionCookie } from "./modules/auth/auth.cookie.js";

export const app = express();

app.disable("x-powered-by");
app.set("trust proxy", env.trustedProxyHops > 0 ? env.trustedProxyHops : false);

app.use(requestTrace);
app.use(helmet({ strictTransportSecurity: env.secureSessionCookie ? undefined : false }));
app.use(
  cors({
    origin: env.frontendOrigin,
    credentials: true,
    exposedHeaders: [REQUEST_ID_HEADER, "Content-Disposition", "Retry-After"]
  })
);
app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const origin = req.get("Origin");
    if (origin !== env.frontendOrigin && (origin !== undefined || sessionCookie(req))) {
      return next(new HttpError(403, "Request origin is not allowed"));
    }
  }
  next();
});
app.use(express.json({ limit: "2mb" }));

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "arya-tarray-backend" });
});

app.use("/api/auth", authRouter);
app.use("/api", requireAuth, requireActiveUser, apiRouter);

app.use((_req, _res, next) => {
  next(new HttpError(404, "Route not found"));
});

app.use(errorHandler);
