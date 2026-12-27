import { app } from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./lib/prisma.js";
import { writeLog } from "./lib/logger.js";

const server = app.listen(env.port, env.bindHost, () => {
  writeLog({ level: "info", action: "server.started", message: `Listening at http://${env.bindHost}:${env.port}` });
});

async function shutdown(signal: string) {
  writeLog({ level: "info", action: "server.stopping", message: `${signal} received` });

  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
