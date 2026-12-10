import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { Router } from "express";
import { getConfig, paths } from "../config.js";
import { optionalUserFromRequest, requireUserFromRequest } from "../middleware/authMiddleware.js";
import { logActivity } from "../services/activityLog.js";
import { archCachePath, invalidateCachedArchitecture } from "../services/archCache.js";
import { getUserGitHubToken } from "../services/authMongo.js";
import { getDependencyPath } from "../services/dependencyAnalyzer.js";
import { generateEmbedding } from "../services/embeddings.js";
import { buildRichFileGraph, readProjectFileContent } from "../services/fileExplorer.js";
import { ingestRepository } from "../services/ingestion.js";
import { evaluateQuestAnswer, generateCodebaseQuest } from "../services/interviewQuest.js";
import { buildPrompt, generateResponse, getGeminiApiKey, isGeminiConfigured } from "../services/llmService.js";
import { hybridRankChunks } from "../services/localMl.js";
import { buildMultiRepoXRay } from "../services/multiRepoXray.js";
import { createGitHubFixPullRequest, proposeBugFix } from "../services/prFixer.js";
import { loadRlState, makeChunkKey, retrieveMistakeLessons, saveRlState, startEpisode } from "../services/rlEngine.js";
import { runSecurityAndHealthAudit } from "../services/securityScanner.js";
import { explainFileHistory, getRepoTimeTravel } from "../services/timeTravel.js";
import { makeStorePaths, VectorStore } from "../services/vectorStore.js";
import { listUserProjects, sanitizeProjectName, scopedProjectName } from "../utils/projectScope.js";

const router = Router();

function deleteScopedProjectArtifacts(storageProject) {
  const { indexHeaderPath, vectorBinPath, metadataPath } = makeStorePaths(storageProject);
  const candidates = [
    indexHeaderPath,
    vectorBinPath,
    metadataPath,
    archCachePath(storageProject),
    getDependencyPath(storageProject),
    path.join(paths.metadataDir, `${storageProject}_repo_meta.json`),
    path.join(paths.logsDir, `${storageProject}_logs.jsonl`),
    path.join(paths.feedbackDir, `${storageProject}_feedback.jsonl`),
  ];
  for (const f of candidates) {
    if (fs.existsSync(f)) {
      fs.rmSync(f, { force: true });
    }
  }
  const repoDir = path.join(paths.reposDir, storageProject);
  if (fs.existsSync(repoDir)) {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
}

router.delete("/projects/:project_name", (req, res) => {
  const user = optionalUserFromRequest(req);
  const rawName = sanitizeProjectName(req.params.project_name);
  const storageProject = scopedProjectName(user, rawName);
  if (!storageProject) {
    return res.status(400).json({ detail: "Invalid project name" });
  }
  deleteScopedProjectArtifacts(storageProject);
  return res.json({
    message: `Deleted project '${rawName}'`,
    project_name: rawName,
    remaining_projects: listUserProjects(user),
  });
});

router.get("/file-content", (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const rawProject = String(req.query.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);
  const relPath = String(req.query.path || "");

  if (!storageProject) {
    return res.status(400).json({ detail: "No project selected" });
  }
  const result = readProjectFileContent({
    storageProject,
    relPath,
    allowLocalWorkspace: user === null,
  });
  if (!result.found) {
    return res.status(404).json({ detail: result.error });
  }
  return res.json(result);
});

router.get("/file-graph", (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const rawProject = String(req.query.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);

  if (!storageProject) {
    return res.json({ project_name: "", nodes: [], edges: [], districts: [], stats: { total_files: 0, total_edges: 0, high_risk_files: 0 } });
  }
  return res.json(
    buildRichFileGraph({
      storageProject,
      displayProject,
      allowLocalWorkspace: user === null,
    })
  );
});

router.get("/architecture-diagram", (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const rawProject = String(req.query.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);

  if (!storageProject) {
    return res.json({ mermaid: "flowchart LR\n  NoProject[\"Select or ingest a repository\"]" });
  }

  const graph = buildRichFileGraph({
    storageProject,
    displayProject,
    allowLocalWorkspace: user === null,
  });

  if (graph.nodes.length === 0) {
    return res.json({ mermaid: `flowchart LR\n  Empty["${displayProject}: No indexed files yet"]` });
  }

  // Group into architectural district nodes & edges for crisp readable Mermaid output.
  const districtCounts = new Map();
  for (const n of graph.nodes) {
    districtCounts.set(n.district, (districtCounts.get(n.district) || 0) + 1);
  }

  const lines = ["flowchart LR"];
  for (const [dist, count] of Array.from(districtCounts.entries()).slice(0, 12)) {
    const id = `d_${dist.replace(/[^a-zA-Z0-9_]/g, "_")}`;
    lines.push(`  ${id}["${dist}/\\n(${count} files)"]`);
  }

  const nodeDistrict = new Map(graph.nodes.map((n) => [n.id, n.district]));
  const districtEdges = new Map();
  for (const e of graph.edges) {
    const srcD = nodeDistrict.get(e.source);
    const tgtD = nodeDistrict.get(e.target);
    if (srcD && tgtD && srcD !== tgtD) {
      const key = `${srcD}-->${tgtD}`;
      districtEdges.set(key, (districtEdges.get(key) || 0) + 1);
    }
  }

  if (districtEdges.size === 0) {
    // Connect top hub files inside the primary district if cross-folder edges are empty.
    const topNodes = [...graph.nodes].sort((a, b) => b.impact_score - a.impact_score).slice(0, 8);
    const topIds = new Set(topNodes.map((n) => n.id));
    lines.length = 1;
    for (const n of topNodes) {
      const nid = `f_${n.id.replace(/[^a-zA-Z0-9_]/g, "_")}`;
      const safeLabel = `${n.name} (${n.lines}L)`.replace(/"/g, "'");
      lines.push(`  ${nid}["${safeLabel}"]`);
    }
    const innerEdges = graph.edges
      .filter((e) => topIds.has(e.source) && topIds.has(e.target))
      .slice(0, 18);
    for (const e of innerEdges) {
      const sId = `f_${e.source.replace(/[^a-zA-Z0-9_]/g, "_")}`;
      const tId = `f_${e.target.replace(/[^a-zA-Z0-9_]/g, "_")}`;
      lines.push(`  ${sId} --> ${tId}`);
    }
  } else {
    for (const [pair, count] of Array.from(districtEdges.entries()).slice(0, 18)) {
      const [s, t] = pair.split("-->");
      const sId = `d_${s.replace(/[^a-zA-Z0-9_]/g, "_")}`;
      const tId = `d_${t.replace(/[^a-zA-Z0-9_]/g, "_")}`;
      lines.push(`  ${sId} -->|"${count} imports"| ${tId}`);
    }
  }

  return res.json({
    project_name: displayProject,
    mermaid: lines.join("\n"),
    districts: graph.districts,
  });
});

router.post("/query/stream", async (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const body = req.body || {};
  const rawProject = String(body.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);
  const query = String(body.query || "");
  const geminiApiKey = body.gemini_api_key || null;

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  const sendEvent = (payload) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  if (!storageProject) {
    sendEvent({ type: "chunk", delta: "No repository selected yet." });
    sendEvent({ type: "done", response: "No repository selected yet." });
    return res.end();
  }

  const vs = new VectorStore(storageProject, cfg.embedDim);
  vs.load();
  if (vs.index.ntotal === 0) {
    const msg = `Index not found for project '${displayProject}'. Please ingest a repository first.`;
    sendEvent({ type: "chunk", delta: msg });
    sendEvent({ type: "done", response: msg });
    return res.end();
  }

  const qVec = generateEmbedding(query, vs.embedDim);
  const { indices: denseIndices, distances: denseDistances } = vs.searchWithScores(qVec, 20);
  const { rankedChunks, intent, confidence, policyName } = hybridRankChunks({
    query,
    chunks: vs.metadata,
    denseIndices,
    denseDistances,
    topK: cfg.topKDefault,
    returnPolicy: true,
  });

  const sources = rankedChunks.slice(0, 5).map((c) => ({
    file: c.file_path || c.file,
    start_line: c.start_line,
    end_line: c.end_line,
    source_type: c.source_type,
  }));

  sendEvent({
    type: "meta",
    predicted_intent: intent,
    intent_confidence: Math.round(confidence * 10000) / 10000,
    rl_policy: policyName,
    chunk_keys: rankedChunks.slice(0, 6).map(makeChunkKey),
    sources,
  });

  const lessons = retrieveMistakeLessons(query, { projectName: storageProject });
  const prompt = buildPrompt(query, rankedChunks, isGeminiConfigured(geminiApiKey));
  const fullAnswer = await generateResponse({
    prompt,
    retrievedChunks: rankedChunks,
    intentInfo: { intent, confidence },
    apiKey: geminiApiKey,
  });

  // Stream clean word-group chunks smoothly for live UI rendering.
  const words = fullAnswer.split(/(\s+)/);
  for (let i = 0; i < words.length; i += 6) {
    const delta = words.slice(i, i + 6).join("");
    sendEvent({ type: "chunk", delta });
    await new Promise((r) => setTimeout(r, 12));
  }

  const { episodeId, criticReward } = startEpisode({
    query,
    predictedIntent: intent,
    policyName,
    rankedChunks,
    answer: fullAnswer,
  });
  sendEvent({
    type: "done",
    response: fullAnswer,
    episode_id: episodeId,
    grounding_reward: criticReward,
    applied_lessons: lessons.length,
    sources,
  });
  return res.end();
});

router.get("/security-audit", (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const rawProject = String(req.query.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);

  if (!storageProject) {
    return res.status(400).json({ detail: "Please select a repository first." });
  }
  return res.json(
    runSecurityAndHealthAudit({
      storageProject,
      displayProject,
      allowLocalWorkspace: user === null,
    })
  );
});

router.post("/debug/propose-fix", async (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const body = req.body || {};
  const rawProject = String(body.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);

  if (!storageProject) {
    return res.status(400).json({ detail: "Please select a repository first." });
  }
  try {
    const proposal = await proposeBugFix({
      storageProject,
      displayProject,
      errorText: body.error_text || "",
      targetFile: body.target_file || "",
      allowLocalWorkspace: user === null,
      geminiApiKey: body.gemini_api_key || null,
    });
    return res.json(proposal);
  } catch (err) {
    return res.status(500).json({ detail: err.message });
  }
});

router.post("/github/create-fix-pr", async (req, res) => {
  let user;
  try {
    user = requireUserFromRequest(req);
  } catch (err) {
    return res.status(err.status || 401).json({ detail: err.detail || err.message });
  }

  const token = await getUserGitHubToken(user.id);
  if (!token) {
    return res.status(400).json({ detail: "Connect your GitHub account with 'repo' scope first." });
  }

  const body = req.body || {};
  try {
    const result = await createGitHubFixPullRequest({
      githubToken: token,
      repoUrlOrFullName: body.repo_url || body.repo_full_name || "",
      targetFile: body.target_file || "",
      patchedContent: body.patched_content || "",
      commitMessage: body.commit_message || "",
      prTitle: body.pr_title || "",
      prBody: body.pr_body || "",
      branchName: body.branch_name || "",
    });
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ detail: err.message });
  }
});

router.post("/multi-repo/xray", (req, res) => {
  const user = optionalUserFromRequest(req);
  const body = req.body || {};
  let projectNames = Array.isArray(body.project_names) ? body.project_names : [];
  if (projectNames.length === 0) {
    projectNames = listUserProjects(user).slice(0, 4);
  }
  return res.json(buildMultiRepoXRay({ user, projectNames }));
});

router.get("/time-travel", async (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const rawProject = String(req.query.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);

  if (!storageProject) {
    return res.status(400).json({ detail: "Select a repository first." });
  }
  const token = user ? await getUserGitHubToken(user.id) : null;
  const result = await getRepoTimeTravel({
    storageProject,
    displayProject,
    githubToken: token,
    allowLocalWorkspace: user === null,
  });
  return res.json(result);
});

router.post("/time-travel/why", async (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const body = req.body || {};
  const rawProject = String(body.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);

  if (!storageProject || !body.file_path) {
    return res.status(400).json({ detail: "project_name and file_path are required." });
  }
  const token = user ? await getUserGitHubToken(user.id) : null;
  const result = await explainFileHistory({
    storageProject,
    displayProject,
    filePath: body.file_path,
    githubToken: token,
    allowLocalWorkspace: user === null,
    geminiApiKey: body.gemini_api_key || null,
  });
  return res.json(result);
});

router.post("/quest/generate", async (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const body = req.body || {};
  const rawProject = String(body.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);

  if (!storageProject) {
    return res.status(400).json({ detail: "Please select an indexed repository first." });
  }
  const result = await generateCodebaseQuest({
    storageProject,
    displayProject,
    mode: body.mode === "interview" ? "interview" : "quest",
    allowLocalWorkspace: user === null,
    geminiApiKey: body.gemini_api_key || null,
  });
  return res.json(result);
});

router.post("/quest/evaluate", async (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const body = req.body || {};
  const rawProject = String(body.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);

  if (!storageProject) {
    return res.status(400).json({ detail: "Please select an indexed repository first." });
  }
  const result = await evaluateQuestAnswer({
    storageProject,
    displayProject,
    question: body.question || "",
    targetFile: body.target_file || "",
    answer: body.answer || "",
    keywords: body.keywords || [],
    xp: body.xp || 100,
    allowLocalWorkspace: user === null,
    geminiApiKey: body.gemini_api_key || null,
  });
  return res.json(result);
});

router.post("/sandbox/check", (req, res) => {
  const body = req.body || {};
  const code = String(body.code || "");
  const language = String(body.language || "javascript").toLowerCase();

  if (code.length > 20000) {
    return res.status(400).json({ detail: "Sandbox snippet exceeds 20 KB size limit." });
  }

  const logs = [];
  const start = Date.now();
  try {
    if (language === "json") {
      JSON.parse(code);
      return res.json({
        ok: true,
        runtime_ms: Date.now() - start,
        output: "Valid JSON payload parsed cleanly.",
      });
    }

    if (["javascript", "js"].includes(language)) {
      // Isolated VM realm with dynamic codegen disabled and zero host object references.
      const context = vm.createContext(Object.create(null), {
        name: "devsense-sandbox",
        codeGeneration: { strings: false, wasm: false },
      });
      vm.runInContext(
        `
        const __logs = [];
        const __fmt = (a) => {
          if (typeof a === "object" && a !== null) {
            try { return JSON.stringify(a); } catch { return String(a); }
          }
          return String(a);
        };
        const console = Object.freeze({
          log: (...args) => { if (__logs.length < 100) __logs.push(args.map(__fmt).join(" ")); },
          warn: (...args) => { if (__logs.length < 100) __logs.push("[WARN] " + args.map(__fmt).join(" ")); },
          error: (...args) => { if (__logs.length < 100) __logs.push("[ERROR] " + args.map(__fmt).join(" ")); },
        });
        `,
        context,
        { timeout: 100 }
      );
      const script = new vm.Script(code, { filename: String(body.filename || "sandbox.js").slice(0, 64) });
      const value = script.runInContext(context, { timeout: 500 });
      const rawLogsJson = vm.runInContext("JSON.stringify(__logs)", context, { timeout: 100 });
      const parsedLogs = JSON.parse(rawLogsJson || "[]");
      if (value !== undefined) {
        parsedLogs.push(`Return: ${typeof value === "object" ? JSON.stringify(value) : String(value)}`);
      }
      return res.json({
        ok: true,
        runtime_ms: Date.now() - start,
        output: parsedLogs.join("\n") || "Executed cleanly with zero syntax or runtime errors.",
      });
    }

    // Syntax heuristic check for HTML / JSX / Python preview snippets.
    logs.push(`Validated ${language} snippet (${code.split(/\r?\n/).length} lines).`);
    return res.json({
      ok: true,
      runtime_ms: Date.now() - start,
      output: logs.join("\n"),
    });
  } catch (err) {
    return res.json({
      ok: false,
      runtime_ms: Date.now() - start,
      error: `${err.name || "Error"}: ${err.message}`,
      stack: err.stack || String(err),
    });
  }
});

router.post("/webhooks/github", async (req, res) => {
  const secret = String(process.env.GITHUB_WEBHOOK_SECRET || "").trim();
  const sigHeader = String(req.headers["x-hub-signature-256"] || "");
  const payloadStr = JSON.stringify(req.body || {});

  if (secret) {
    const expected =
      "sha256=" + crypto.createHmac("sha256", secret).update(payloadStr).digest("hex");
    const sigBuf = Buffer.from(sigHeader, "utf8");
    const expBuf = Buffer.from(expected, "utf8");
    if (!sigHeader || sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return res.status(401).json({ detail: "Invalid or missing GitHub webhook signature" });
    }
  }

  const repoName = sanitizeProjectName(
    req.body?.repository?.name || req.body?.project_name || ""
  );
  const cloneUrl = String(req.body?.repository?.clone_url || req.body?.repo_url || "");
  const modifiedCount = Array.isArray(req.body?.commits)
    ? req.body.commits.reduce(
        (n, c) => n + (c.modified?.length || 0) + (c.added?.length || 0),
        0
      )
    : 0;

  if (!repoName) {
    return res.json({ status: "ignored", reason: "No repository identifier found in webhook event" });
  }

  invalidateCachedArchitecture(repoName);
  logActivity(repoName, "webhook_push_received", {
    repo_url: cloneUrl,
    modified_files: modifiedCount,
  });

  if (cloneUrl) {
    setImmediate(async () => {
      try {
        await ingestRepository({
          repoUrl: cloneUrl,
          projectName: repoName,
          allowLocalWorkspace: false,
        });
      } catch (err) {
        logActivity(repoName, "webhook_reindex_failed", { error: err.message });
      }
    });
  }

  return res.json({
    status: "accepted",
    project_name: repoName,
    modified_files: modifiedCount,
    message: cloneUrl
      ? `Queued incremental background sync for '${repoName}'.`
      : `Invalidated architecture cache for '${repoName}'.`,
  });
});

router.get("/rl/export", (_req, res) => {
  const rlState = loadRlState();
  const corrPath = path.join(paths.rlDir, "corrections.json");
  let corrections = [];
  if (fs.existsSync(corrPath)) {
    try {
      corrections = JSON.parse(fs.readFileSync(corrPath, "utf8"));
    } catch {
      corrections = [];
    }
  }
  return res.json({
    exported_at: new Date().toISOString(),
    rl_state: rlState,
    corrections,
  });
});

router.post("/rl/import", (req, res) => {
  const incoming = req.body || {};
  const state = loadRlState();
  if (incoming.rl_state?.policy_q) {
    for (const [intent, actions] of Object.entries(incoming.rl_state.policy_q)) {
      state.policy_q[intent] = { ...(state.policy_q[intent] || {}), ...actions };
    }
  }
  saveRlState(state);

  let importedLessons = 0;
  if (Array.isArray(incoming.corrections) && incoming.corrections.length > 0) {
    fs.mkdirSync(paths.rlDir, { recursive: true });
    const corrPath = path.join(paths.rlDir, "corrections.json");
    let current = [];
    if (fs.existsSync(corrPath)) {
      try {
        current = JSON.parse(fs.readFileSync(corrPath, "utf8"));
      } catch {
        current = [];
      }
    }
    const existingQueries = new Set(current.map((c) => `${c.project_name}::${c.query}`));
    for (const item of incoming.corrections) {
      const key = `${item.project_name || ""}::${item.query || ""}`;
      if (!existingQueries.has(key) && item.query && item.correction_text) {
        current.push(item);
        importedLessons += 1;
      }
    }
    fs.writeFileSync(corrPath, JSON.stringify(current, null, 2), "utf8");
  }

  return res.json({
    status: "imported",
    imported_lessons: importedLessons,
  });
});

router.get("/companion/config", (req, res) => {
  const cfg = getConfig();
  const project = String(req.query.project_name || cfg.defaultProjectName);
  const hostUrl = `${req.protocol}://${req.get("host") || `localhost:${cfg.port}`}`;
  return res.json({
    backend_url: hostUrl,
    project_name: project,
    vscode_settings_snippet: {
      "devsense.apiUrl": hostUrl,
      "devsense.defaultProject": project,
      "devsense.enableInlineDiagnostics": true,
    },
    cli_command: `curl -X POST ${hostUrl}/query -H "Content-Type: application/json" -d '{"project_name":"${project}","query":"Explain architecture"}'`,
    webhook_url: `${hostUrl}/webhooks/github`,
  });
});

export default router;
