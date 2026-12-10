import cors from "cors";
import express from "express";
import { getConfig } from "./config.js";
import authRoutes from "./routes/authRoutes.js";
import githubRoutes from "./routes/githubRoutes.js";
import projectRoutes from "./routes/projectRoutes.js";
import advancedRoutes from "./routes/advancedRoutes.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    if (req.secure || req.headers["x-forwarded-proto"] === "https") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });

  app.use(
    cors({
      origin: true,
      credentials: true,
    })
  );
  app.use(express.json({ limit: "10mb" }));

  app.get("/", (_req, res) => {
    const cfg = getConfig();
    res.json({
      status: "DevSense Node.js backend running",
      runtime: "nodejs",
      llm_provider: cfg.llmProvider,
      default_project: cfg.defaultProjectName,
    });
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", runtime: "nodejs" });
  });

  app.use(authRoutes);
  app.use(githubRoutes);
  app.use(projectRoutes);
  app.use(advancedRoutes);

  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    const detail = err.detail || err.message || "Internal server error";
    res.status(status).json({ detail });
  });

  return app;
}
