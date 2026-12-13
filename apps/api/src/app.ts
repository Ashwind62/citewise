import { randomUUID } from "node:crypto";
import cookieParser from "cookie-parser";
import express, { type Express } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { loadSession } from "./auth/middleware";
import { authRouter } from "./auth/routes";
import { env } from "./config/env";
import { pingDatabase } from "./db/pool";
import { documentsRouter } from "./documents/routes";
import { chatRouter } from "./chat/routes";
import { errorHandler, notFoundHandler } from "./lib/errors";
import { logger } from "./lib/logger";
import { requireSameOrigin } from "./lib/security";

export function createApp(): Express {
  const app = express();

  app.disable("x-powered-by");
  // One proxy hop: the Next.js server in front of us (or the platform load balancer).
  app.set("trust proxy", 1);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = (req.headers["x-request-id"] as string | undefined) ?? randomUUID();
        res.setHeader("x-request-id", id);
        return id;
      },
      // Log method, path, status and timing only — never bodies (R2).
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          path: req.url.split("?")[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url === "/api/health" },
    }),
  );

  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use(requireSameOrigin);

  app.get("/api/health", async (_req, res) => {
    const db = await pingDatabase();
    res.status(db ? 200 : 503).json({ ok: db, db, aiMode: env.offlineDemo ? "offline" : "live", aiProvider: env.aiProvider });
  });

  app.use(loadSession);
  app.use("/api/auth", authRouter);
  app.use("/api/documents", documentsRouter);
  app.use("/api/conversations", chatRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
