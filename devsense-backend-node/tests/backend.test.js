import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import AdmZip from "adm-zip";

process.env.DEVSENSE_SKIP_DOTENV = "1";
process.env.JWT_SECRET = "test-node-jwt-secret-key";
process.env.ALLOW_LOCAL_AUTH_FALLBACK = "true";

import { createApp } from "../src/app.js";
import { setDataDir } from "../src/config.js";
import { decryptSecret, encryptSecret, isMongoNetworkError } from "../src/services/authMongo.js";
import { buildDependencyGraph, calculateImpactScore } from "../src/services/dependencyAnalyzer.js";
import { isSafeHttpUrl } from "../src/services/extractor.js";
import { buildGitEnv, downloadGitHubZipball, ingestRepository, scrubSecret } from "../src/services/ingestion.js";
import { runSecurityAndHealthAudit } from "../src/services/securityScanner.js";

describe("DevSense Node.js Backend Full Suite", () => {
  let tmpRoot;
  let server;
  let baseUrl;

  before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "devsense-node-test-"));
    setDataDir(path.join(tmpRoot, "data"));
    delete process.env.MONGO_URI;
    delete process.env.MONGODB_URI;
    delete process.env.MONGO_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.GITHUB_CLIENT_ID = "node-test-client-id";
    process.env.GITHUB_CLIENT_SECRET = "node-test-client-secret";
    process.env.FRONTEND_URL = "http://localhost:5173";

    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("encrypts and decrypts GitHub tokens using Fernet-compatible format", () => {
    const raw = "gho_super_secret_token_987654";
    const enc = encryptSecret(raw);
    assert.ok(enc.startsWith("gAAAA"));
    assert.equal(decryptSecret(enc), raw);
    assert.equal(decryptSecret("invalid-token"), "");
  });

  it("registers, logs in, verifies JWT, and isolates per-user projects", async () => {
    const statusRes = await fetch(`${baseUrl}/auth/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.mode, "local_dev_fallback");

    const regA = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Alice Dev",
        email: "alice@example.com",
        password: "password123",
      }),
    });
    assert.equal(regA.status, 200);
    const regAJson = await regA.json();
    assert.ok(regAJson.token);
    assert.equal(regAJson.user.email, "alice@example.com");

    const regB = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Bob Dev",
        email: "bob@example.com",
        password: "password123",
      }),
    });
    const regBJson = await regB.json();

    const meRes = await fetch(`${baseUrl}/auth/me`, {
      headers: { Authorization: `Bearer ${regAJson.token}` },
    });
    assert.equal(meRes.status, 200);
    const meJson = await meRes.json();
    assert.equal(meJson.user.name, "Alice Dev");

    // Authenticated users start empty without inheriting global/default devsense projects.
    const mlA = await fetch(`${baseUrl}/ml-status`, {
      headers: { Authorization: `Bearer ${regAJson.token}` },
    });
    assert.deepEqual((await mlA.json()).indexed_projects, []);

    const badIngest = await fetch(`${baseUrl}/ingest`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regBJson.token}`,
      },
      body: JSON.stringify({ repo_url: "local", project_name: "devsense-local" }),
    });
    assert.equal(badIngest.status, 400);
  });

  it("handles GitHub OAuth authorize URL, git env scrubbing, and PAT verification", async () => {
    const loginUrlRes = await fetch(`${baseUrl}/auth/github/login?mode=signin`);
    assert.equal(loginUrlRes.status, 200);
    const { authorize_url: authorizeUrl } = await loginUrlRes.json();
    const parsed = new URL(authorizeUrl);
    assert.equal(parsed.origin, "https://github.com");
    assert.equal(parsed.searchParams.get("client_id"), "node-test-client-id");
    assert.ok(parsed.searchParams.get("state"));

    const token = "ghp_node_secret_token_123";
    const gitEnv = buildGitEnv("https://github.com/octo/private-repo.git", token);
    assert.equal(gitEnv.GIT_TERMINAL_PROMPT, "0");
    assert.equal(gitEnv.GIT_CONFIG_COUNT, "1");
    assert.equal(scrubSecret(`error with ${token}`, token), "error with ***");
  });

  it("extracts GitHub zipball in memory, builds dependency graph, and scores impact", async () => {
    const zip = new AdmZip();
    zip.addFile("octo-demo-sha/src/modA.js", Buffer.from("import { b } from './modB.js';\nexport const a = b + 1;\n"));
    zip.addFile("octo-demo-sha/src/modB.js", Buffer.from("export const b = 42;\n"));
    zip.addFile("octo-demo-sha/node_modules/pkg/index.js", Buffer.from("module.exports = 1;\n"));
    const zipBuf = zip.toBuffer();

    let capturedAuth = "";
    const ok = await downloadGitHubZipball({
      owner: "octo",
      repo: "demo",
      projectPath: path.join(tmpRoot, "zip_out"),
      githubToken: "ghp_zip_secret",
      fetchImpl: async (_url, init) => {
        capturedAuth = init.headers.Authorization;
        return new Response(zipBuf, { status: 200 });
      },
    });

    assert.equal(ok, true);
    assert.equal(capturedAuth, "Bearer ghp_zip_secret");
    assert.equal(fs.existsSync(path.join(tmpRoot, "zip_out", "src", "modA.js")), true);
    assert.equal(fs.existsSync(path.join(tmpRoot, "zip_out", "node_modules")), false);

    const modA = path.join(tmpRoot, "zip_out", "src", "modA.js");
    const modB = path.join(tmpRoot, "zip_out", "src", "modB.js");
    const graph = buildDependencyGraph([modA, modB], "dep-proj");
    assert.ok(graph.edges.some((e) => e.source === modA && e.target === modB));

    const impact = calculateImpactScore(modB, graph);
    assert.ok(impact.direct.includes(modA));
    assert.equal(impact.risk, "low");
  });

  it("runs async background ingestion, caches architecture, and answers queries + RL feedback", async () => {
    // Seed a local sample repo folder for fast offline async ingest test.
    const sampleRepo = path.join(tmpRoot, "sample_repo");
    fs.mkdirSync(path.join(sampleRepo, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(sampleRepo, "package.json"),
      JSON.stringify({ name: "sample-node-app", dependencies: { express: "^4.21.2" } }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(sampleRepo, "src", "index.js"),
      "import express from 'express';\nconst app = express();\napp.get('/ping', (_req, res) => res.json({ ok: true }));\n",
      "utf8"
    );

    const startRes = await fetch(`${baseUrl}/ingest/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo_url: sampleRepo, project_name: "sample-proj" }),
    });
    assert.equal(startRes.status, 200);
    const { job_id: jobId } = await startRes.json();

    let finalJob = null;
    for (let i = 0; i < 40; i++) {
      const poll = await fetch(`${baseUrl}/ingest/status/${jobId}`);
      const body = await poll.json();
      if (body.status === "completed" || body.status === "failed") {
        finalJob = body;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }

    assert.ok(finalJob);
    assert.equal(finalJob.status, "completed");
    assert.equal(finalJob.progress, 100);
    assert.ok(finalJob.chunk_count > 0);

    const cachedArch = await fetch(`${baseUrl}/generate-architecture?project_name=sample-proj`);
    const archJson1 = await cachedArch.json();
    assert.equal(archJson1.cached, true);
    assert.ok(archJson1.architecture_overview.length > 0);

    const refreshedArch = await fetch(`${baseUrl}/generate-architecture?project_name=sample-proj&refresh=true`);
    const archJson2 = await refreshedArch.json();
    assert.equal(archJson2.cached, false);

    const queryRes = await fetch(`${baseUrl}/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_name: "sample-proj",
        session_id: "test-sess",
        query: "What endpoints exist in index.js?",
      }),
    });
    assert.equal(queryRes.status, 200);
    const qJson = await queryRes.json();
    assert.ok(qJson.response.length > 0);
    assert.ok(qJson.episode_id);

    const rlRes = await fetch(`${baseUrl}/rl-feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        episode_id: qJson.episode_id,
        query: "What endpoints exist in index.js?",
        reward: 1.0,
        project_name: "sample-proj",
      }),
    });
    assert.equal(rlRes.status, 200);
    const rlJson = await rlRes.json();
    assert.equal(rlJson.status, "rl_updated");

    const settingsRes = await fetch(`${baseUrl}/settings`);
    const settingsJson = await settingsRes.json();
    assert.equal(settingsJson.runtime, "nodejs");

    const logsRes = await fetch(`${baseUrl}/logs?project_name=sample-proj`);
    const logsJson = await logsRes.json();
    assert.ok(logsJson.logs.length >= 2);
  });

  it("proxies /api requests and serves SPA routes via devsense-frontend/server.js", async () => {
    const { createFrontendServer } = await import("../../devsense-frontend/server.js");
    const frontendApp = createFrontendServer({ nodeBackendUrl: baseUrl });

    let feServer;
    let feUrl;
    await new Promise((resolve) => {
      feServer = frontendApp.listen(0, "127.0.0.1", () => {
        const addr = feServer.address();
        feUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    try {
      const healthRes = await fetch(`${feUrl}/__frontend-server/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = await healthRes.json();
      assert.equal(healthJson.frontend_server, "express-nodejs");
      assert.equal(healthJson.backend_runtime, "nodejs");

      const proxySettings = await fetch(`${feUrl}/api/settings`);
      assert.equal(proxySettings.status, 200);
      const proxySettingsJson = await proxySettings.json();
      assert.equal(proxySettingsJson.runtime, "nodejs");

      const proxyPost = await fetch(`${feUrl}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Proxy User",
          email: "proxyuser@example.com",
          password: "password123",
        }),
      });
      assert.equal(proxyPost.status, 200);
      const proxyPostJson = await proxyPost.json();
      assert.ok(proxyPostJson.token);

      const spaRes = await fetch(`${feUrl}/app`);
      assert.equal(spaRes.status, 200);
      const html = await spaRes.text();
      assert.ok(html.toLowerCase().includes("<!doctype html>"));
    } finally {
      await new Promise((resolve) => feServer.close(resolve));
    }
  });

  it("supports 3D file graph, code reader, Mermaid diagram, SSE stream, security audit, PR diff, X-Ray, time travel, quests, sandbox, webhooks & RL sync", async () => {
    // 1. 3D Code City graph & file content viewer
    const graphRes = await fetch(`${baseUrl}/file-graph?project_name=sample-proj`);
    assert.equal(graphRes.status, 200);
    const graphJson = await graphRes.json();
    assert.ok(graphJson.nodes.some((n) => n.id.includes("index.js")));

    const fileRes = await fetch(`${baseUrl}/file-content?project_name=sample-proj&path=${encodeURIComponent("src/index.js")}`);
    assert.equal(fileRes.status, 200);
    const fileJson = await fileRes.json();
    assert.ok(fileJson.content.includes("/ping"));

    // 2. Mermaid architecture diagram + SSE streaming chat
    const diagRes = await fetch(`${baseUrl}/architecture-diagram?project_name=sample-proj`);
    assert.equal(diagRes.status, 200);
    const diagJson = await diagRes.json();
    assert.ok(diagJson.mermaid.startsWith("flowchart"));

    const streamRes = await fetch(`${baseUrl}/query/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_name: "sample-proj", query: "Explain index.js" }),
    });
    assert.equal(streamRes.status, 200);
    const streamBody = await streamRes.text();
    assert.ok(streamBody.includes('"type":"done"'));

    // 3. Security Radar + Propose Bug Fix Diff
    const auditRes = await fetch(`${baseUrl}/security-audit?project_name=sample-proj`);
    assert.equal(auditRes.status, 200);
    const auditJson = await auditRes.json();
    assert.ok(auditJson.score >= 15);
    assert.ok(auditJson.grade);

    const fixRes = await fetch(`${baseUrl}/debug/propose-fix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_name: "sample-proj",
        error_text: 'Error in src/index.js:3',
      }),
    });
    assert.equal(fixRes.status, 200);
    const fixJson = await fixRes.json();
    assert.equal(fixJson.target_file, "src/index.js");
    assert.ok(fixJson.unified_diff.includes("---"));

    // 4. Multi-Repo X-Ray & Time-Travel
    const xrayRes = await fetch(`${baseUrl}/multi-repo/xray`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_names: ["sample-proj"] }),
    });
    assert.equal(xrayRes.status, 200);
    const xrayJson = await xrayRes.json();
    assert.equal(xrayJson.services.length, 1);

    const ttRes = await fetch(`${baseUrl}/time-travel?project_name=sample-proj`);
    assert.equal(ttRes.status, 200);
    const ttJson = await ttRes.json();
    assert.ok(ttJson.timeline.length >= 1);

    const whyRes = await fetch(`${baseUrl}/time-travel/why`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_name: "sample-proj", file_path: "src/index.js" }),
    });
    assert.equal(whyRes.status, 200);
    assert.ok((await whyRes.json()).explanation.length > 0);

    // 5. Quest & Evaluation + Sandbox runner
    const questRes = await fetch(`${baseUrl}/quest/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_name: "sample-proj", mode: "quest" }),
    });
    assert.equal(questRes.status, 200);
    const questJson = await questRes.json();
    assert.equal(questJson.challenges.length, 3);

    const evalRes = await fetch(`${baseUrl}/quest/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_name: "sample-proj",
        question: questJson.challenges[0].prompt,
        target_file: questJson.challenges[0].target_file,
        answer: "index.js defines express GET /ping route and handles server startup",
        keywords: questJson.challenges[0].keywords,
      }),
    });
    assert.equal(evalRes.status, 200);
    assert.ok((await evalRes.json()).score >= 50);

    const sbOk = await fetch(`${baseUrl}/sandbox/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "console.log(2 + 3);", language: "javascript" }),
    });
    assert.equal((await sbOk.json()).output.trim(), "5");

    const sbErr = await fetch(`${baseUrl}/sandbox/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "const x = ;", language: "javascript" }),
    });
    assert.equal((await sbErr.json()).ok, false);

    // 6. Webhook + Team RL export/import + Companion + Delete Project
    const whRes = await fetch(`${baseUrl}/webhooks/github`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_name: "sample-proj" }),
    });
    assert.equal((await whRes.json()).status, "accepted");

    const expRes = await fetch(`${baseUrl}/rl/export`);
    const expJson = await expRes.json();
    const impRes = await fetch(`${baseUrl}/rl/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(expJson),
    });
    assert.equal((await impRes.json()).status, "imported");

    const compRes = await fetch(`${baseUrl}/companion/config?project_name=sample-proj`);
    assert.ok((await compRes.json()).webhook_url.includes("/webhooks/github"));

    const delRes = await fetch(`${baseUrl}/projects/sample-proj`, { method: "DELETE" });
    assert.equal(delRes.status, 200);
    assert.ok(!(await delRes.json()).remaining_projects.includes("sample-proj"));
  });

  it("handles MongoDB querySrv ETIMEOUT cleanly and falls back to offline local auth", async () => {
    const srvErr = new Error("querySrv ETIMEOUT _mongodb._tcp.cluster0.h7ioohz.mongodb.net");
    srvErr.code = "ETIMEOUT";
    srvErr.syscall = "querySrv";
    assert.equal(isMongoNetworkError(srvErr), true);

    const prevUri = process.env.MONGO_URI;
    process.env.MONGO_URI = "mongodb+srv://user:pass@nonexistent-cluster-timeout.invalid/devsense";
    try {
      const regRes = await fetch(`${baseUrl}/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Offline SRV User",
          email: "offlinesrv@example.com",
          password: "password123",
        }),
      });
      assert.equal(regRes.status, 200);
      const regJson = await regRes.json();
      assert.equal(regJson.auth_backend, "local_dev_fallback_offline");
      assert.ok(regJson.token);
    } finally {
      if (prevUri === undefined) delete process.env.MONGO_URI;
      else process.env.MONGO_URI = prevUri;
    }
  });

  it("enforces security headers, SSRF checks, webhook signatures, VM isolation & accurate scanner rules", async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(healthRes.headers.get("x-frame-options"), "DENY");
    assert.equal(healthRes.headers.get("x-powered-by"), null);

    // Sandbox prototype escape & codegen must be blocked cleanly.
    const sbEscape = await fetch(`${baseUrl}/sandbox/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: "this.constructor.constructor('return process')().exit(1);",
        language: "javascript",
      }),
    });
    const sbEscapeJson = await sbEscape.json();
    assert.equal(sbEscapeJson.ok, false);

    const sbConsoleEscape = await fetch(`${baseUrl}/sandbox/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: "console.log.constructor('return process')().version;",
        language: "javascript",
      }),
    });
    const sbConsoleJson = await sbConsoleEscape.json();
    assert.equal(sbConsoleJson.ok, false);

    // Webhook secret must reject missing signature.
    const prevSecret = process.env.GITHUB_WEBHOOK_SECRET;
    process.env.GITHUB_WEBHOOK_SECRET = "super-secret-webhook";
    try {
      const missingSig = await fetch(`${baseUrl}/webhooks/github`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_name: "sample-proj" }),
      });
      assert.equal(missingSig.status, 401);
    } finally {
      if (prevSecret === undefined) delete process.env.GITHUB_WEBHOOK_SECRET;
      else process.env.GITHUB_WEBHOOK_SECRET = prevSecret;
    }

    // SSRF & Git option injection protection in cloud mode.
    assert.equal(isSafeHttpUrl("http://169.254.169.254/latest/meta-data/", { allowLocalhost: false }), false);
    assert.equal(isSafeHttpUrl("http://127.0.0.1:5000", { allowLocalhost: false }), false);
    assert.equal(isSafeHttpUrl("https://github.com/Lakshya241/aws", { allowLocalhost: false }), true);
    await assert.rejects(
      () =>
        ingestRepository({
          repoUrl: "http://169.254.169.254/latest/meta-data/",
          projectName: "ssrf-test",
          allowLocalWorkspace: false,
        }),
      /blocked|metadata|cannot be crawled/i
    );
    await assert.rejects(
      () =>
        ingestRepository({
          repoUrl: "--upload-pack=id https://github.com/a/b",
          projectName: "git-inj-test",
          allowLocalWorkspace: false,
        }),
      /Unsupported|unsafe/i
    );

    // Scanner catches direct eval() while ignoring PyTorch model.eval().
    const scanRepo = path.join(tmpRoot, "data", "repos", "scan-check-proj");
    fs.mkdirSync(scanRepo, { recursive: true });
    fs.writeFileSync(path.join(scanRepo, "safe_torch.py"), "model.eval()\n", "utf8");
    fs.writeFileSync(path.join(scanRepo, "unsafe.js"), "eval(userInput);\n", "utf8");
    const audit = runSecurityAndHealthAudit({
      storageProject: "scan-check-proj",
      displayProject: "scan-check-proj",
    });
    const evalFindings = audit.findings.filter((f) => f.rule_id === "eval_exec");
    assert.equal(evalFindings.length, 1);
    assert.equal(evalFindings[0].file, "unsafe.js");
  });
});
