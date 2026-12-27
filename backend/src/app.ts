import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { HttpError } from "./lib/http.js";
import { errorHandler } from "./middleware/error.js";
import { REQUEST_ID_HEADER, requestTrace } from "./middleware/request-trace.js";
import { requireAuth } from "./middleware/auth.js";
import { requireActiveUser } from "./middleware/authorization.js";
import { authRouter } from "./modules/auth/auth.routes.js";
import { apiRouter } from "./routes/api.routes.js";

export const app = express();

app.disable("x-powered-by");
app.set("trust proxy", env.trustedProxyHops > 0 ? env.trustedProxyHops : false);

app.use(requestTrace);
app.use(
  cors({
    origin: env.frontendOrigin,
    credentials: true,
    exposedHeaders: [REQUEST_ID_HEADER]
  })
);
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
