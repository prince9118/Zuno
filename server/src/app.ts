import express, { type ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { HttpError } from "./errors";
import type { Hub } from "./realtime/hub";
import authRoutes from "./routes/auth";
import conversationRoutes from "./routes/conversations";
import uploadRoutes from "./routes/uploads";
import pushRoutes from "./routes/push";
import searchRoutes from "./routes/search";
import userRoutes from "./routes/users";

export function createApp(hub: Hub) {
  const app = express();
  app.locals.hub = hub;
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.use("/api/auth", authRoutes);
  app.use("/api/users", userRoutes);
  app.use("/api/conversations", conversationRoutes);
  app.use("/api/push", pushRoutes);
  app.use("/api/search", searchRoutes);
  app.use("/api/uploads", uploadRoutes);
  app.use(errorHandler);
  return app;
}

// Express 5 forwards errors thrown in async handlers to here.
const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: "Invalid request", details: err.flatten().fieldErrors });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message });
  }
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
};
