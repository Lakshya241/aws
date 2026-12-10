import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createProxyMiddleware } from "http-proxy-middleware";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createFrontendServer({
  nodeBackendUrl = process.env.NODE_BACKEND_URL ||
    process.env.VITE_NODE_BACKEND_URL ||
    "http://localhost:5000",
  distDir = path.join(__dirname, "dist"),
} = {}) {
  const app = express();
  const cleanBackendUrl = String(nodeBackendUrl).replace(/\/+$/, "");

  app.get("/__frontend-server/config", (_req, res) => {
    res.json({
      frontend_server: "express-nodejs",
      api_prefix: "/api",
      node_backend_url: cleanBackendUrl,
      has_dist: fs.existsSync(path.join(distDir, "index.html")),
    });
  });

  app.get("/__frontend-server/health", async (_req, res) => {
    let backendStatus = "unreachable";
    let backendRuntime = null;
    try {
      const probe = await fetch(`${cleanBackendUrl}/health`, {
        signal: AbortSignal.timeout(2500),
      });
      if (probe.ok) {
        const data = await probe.json();
        backendStatus = data.status || "ok";
        backendRuntime = data.runtime || "nodejs";
      } else {
        backendStatus = `http_${probe.status}`;
      }
    } catch {
      backendStatus = "unreachable";
    }

    res.json({
      status: "ok",
      frontend_server: "express-nodejs",
      node_backend_url: cleanBackendUrl,
      backend_status: backendStatus,
      backend_runtime: backendRuntime,
      has_dist: fs.existsSync(path.join(distDir, "index.html")),
    });
  });

  // Reverse-proxy /api/* requests to devsense-backend-node (stripping the /api prefix).
  app.use(
    "/api",
    createProxyMiddleware({
      target: cleanBackendUrl,
      changeOrigin: true,
      pathRewrite: (pathStr) => pathStr.replace(/^\/api(?=\/|$)/, "") || "/",
      on: {
        error: (_err, _req, res) => {
          if (res && !res.headersSent) {
            res.status(502).json({
              detail: `Node.js backend server (${cleanBackendUrl}) is not reachable. Start devsense-backend-node first.`,
            });
          }
        },
      },
    })
  );

  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
  }

  // SPA fallback for React Router routes (/login, /register, /app, etc.).
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return next();
    }
    const indexPath = path.join(distDir, "index.html");
    if (fs.existsSync(indexPath)) {
      return res.sendFile(indexPath);
    }
    return res.status(200).send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>DevSense AI Frontend Server</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; padding: 48px; }
      .card { max-width: 620px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 16px; padding: 28px; }
      code { background: #eef2ff; padding: 2px 8px; border-radius: 6px; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>DevSense Frontend Node Server Ready</h1>
      <p>Reverse proxy active: <code>/api/*</code> &rarr; <code>${cleanBackendUrl}</code></p>
      <p>Run <code>npm run build</code> in <code>devsense-frontend</code> (or run <code>npm start</code>) to generate <code>dist/</code>.</p>
    </div>
  </body>
</html>`);
  });

  return app;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const frontendPort =
    Number.parseInt(process.env.FRONTEND_PORT || process.env.PORT || "5173", 10) || 5173;
  const nodeBackendUrl =
    process.env.NODE_BACKEND_URL ||
    process.env.VITE_NODE_BACKEND_URL ||
    "http://localhost:5000";

  const app = createFrontendServer({ nodeBackendUrl });
  app.listen(frontendPort, "0.0.0.0", () => {
    console.log(
      `[DevSense Frontend Server] Serving UI on http://localhost:${frontendPort} | ` +
        `proxying /api/* -> ${nodeBackendUrl}`
    );
  });
}
