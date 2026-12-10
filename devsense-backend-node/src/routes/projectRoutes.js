import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import { getConfig, paths } from "../config.js";
import { optionalUserFromRequest } from "../middleware/authMiddleware.js";
import { logActivity, readActivityLogs } from "../services/activityLog.js";
import {
  generateArchitectureText,
  invalidateCachedArchitecture,
  readCachedArchitecture,
  writeCachedArchitecture,
} from "../services/archCache.js";
import { getUserGitHubToken } from "../services/authMongo.js";
import {
  buildDependencyGraph,
  calculateImpactScore,
  loadDependencyMap,
} from "../services/dependencyAnalyzer.js";
import { getEmbeddingBackendInfo } from "../services/embeddings.js";
import {
  ingestRepository,
  IngestionTimeoutError,
  IngestionValidationError,
} from "../services/ingestion.js";
import { getLocalLlmStatus, isGeminiConfigured } from "../services/llmService.js";
import {
  getTrainingReport,
  isIntentModelTrained,
  onlineUpdateIntentClassifier,
  trainLocalMlAndIndex,
} from "../services/localMl.js";
import { queryCodebase } from "../services/queryEngine.js";
import { getRlStats, recordRlFeedback } from "../services/rlEngine.js";
import { VectorStore } from "../services/vectorStore.js";
import {
  listUserProjects,
  resolveProjectRoots,
  sanitizeProjectName,
  scopedProjectName,
} from "../utils/projectScope.js";

const router = Router();
const ingestJobs = new Map();

function setIngestJob(jobId, fields) {
  const prev = ingestJobs.get(jobId) || { job_id: jobId };
  const next = { ...prev, ...fields };
  ingestJobs.set(jobId, next);
  return next;
}

router.post("/ingest/start", async (req, res) => {
  const cfg = getConfig();
  const repoUrl = String(req.body?.repo_url ?? "local");
  const rawProjectName = String(req.body?.project_name ?? cfg.defaultProjectName);
  const displayProject = sanitizeProjectName(rawProjectName);
  const user = optionalUserFromRequest(req);
  const storageProject = scopedProjectName(user, displayProject);
  const githubToken = user ? await getUserGitHubToken(user.id) : null;
  const jobId = crypto.randomUUID();

  invalidateCachedArchitecture(storageProject);
  setIngestJob(jobId, {
    owner_id: user ? user.id : "",
    project_name: displayProject,
    status: "running",
    step: "queued",
    progress: 10,
    message: `Starting ingestion for ${displayProject}...`,
    chunk_count: 0,
    file_count: 0,
    error: null,
  });

  setImmediate(async () => {
    const progressCb = (step, pct, msg) => {
      setIngestJob(jobId, { step, progress: pct, message: msg });
    };

    try {
      logActivity(storageProject, "ingestion_started", {
        repo_url: repoUrl,
        project_name: displayProject,
      });
      const result = await ingestRepository({
        repoUrl,
        projectName: storageProject,
        githubToken,
        allowLocalWorkspace: user === null,
        progressCb,
      });

      setIngestJob(jobId, {
        step: "architecture",
        progress: 88,
        message: "Pre-building Architecture Overview...",
      });
      try {
        const vs = new VectorStore(storageProject, cfg.embedDim);
        vs.load();
        if (vs.index.ntotal > 0) {
          const overview = await generateArchitectureText({
            displayProject,
            vectorStore: vs,
          });
          writeCachedArchitecture(storageProject, overview);
        }
      } catch (archErr) {
        console.warn(`Warning: Non-fatal pre-build architecture failed: ${archErr.message}`);
      }

      logActivity(storageProject, "ingestion_completed", {
        ...result,
        project_name: displayProject,
      });
      setIngestJob(jobId, {
        status: "completed",
        step: "completed",
        progress: 100,
        message: `Indexed ${result.chunk_count || 0} chunks across ${result.file_count || 0} files!`,
        chunk_count: result.chunk_count || 0,
        file_count: result.file_count || 0,
        project_name: displayProject,
      });
    } catch (err) {
      const errMsg = err.message || String(err);
      logActivity(storageProject, "ingestion_failed", { error: errMsg });
      setIngestJob(jobId, {
        status: "failed",
        step: "failed",
        progress: 100,
        message: errMsg,
        error: errMsg,
      });
    }
  });

  return res.json({
    job_id: jobId,
    status: "running",
    progress: 10,
    project_name: displayProject,
    message: `Starting ingestion for ${displayProject}...`,
  });
});

router.get("/ingest/status/:job_id", (req, res) => {
  const user = optionalUserFromRequest(req);
  const job = ingestJobs.get(req.params.job_id);
  if (!job) {
    return res.status(404).json({ detail: "Ingestion job not found" });
  }
  if (job.owner_id && (!user || user.id !== job.owner_id)) {
    return res.status(403).json({ detail: "Not authorized to inspect this job" });
  }

  return res.json({
    job_id: job.job_id,
    project_name: job.project_name || "",
    status: job.status || "running",
    step: job.step || "running",
    progress: job.progress || 0,
    message: job.message || "",
    chunk_count: job.chunk_count || 0,
    file_count: job.file_count || 0,
    error: job.error || null,
  });
});

router.post("/ingest", async (req, res) => {
  const cfg = getConfig();
  const repoUrl = String(req.body?.repo_url ?? "local");
  const rawProjectName = String(req.body?.project_name ?? cfg.defaultProjectName);
  const displayProject = sanitizeProjectName(rawProjectName);
  const user = optionalUserFromRequest(req);
  const storageProject = scopedProjectName(user, displayProject);
  const githubToken = user ? await getUserGitHubToken(user.id) : null;

  try {
    invalidateCachedArchitecture(storageProject);
    logActivity(storageProject, "ingestion_started", {
      repo_url: repoUrl,
      project_name: displayProject,
    });
    const result = await ingestRepository({
      repoUrl,
      projectName: storageProject,
      githubToken,
      allowLocalWorkspace: user === null,
    });
    logActivity(storageProject, "ingestion_completed", {
      ...result,
      project_name: displayProject,
    });
    return res.json({
      message: "Repository ingested successfully",
      ...result,
      project_name: displayProject,
    });
  } catch (err) {
    logActivity(storageProject, "ingestion_failed", { error: err.message });
    if (err instanceof IngestionValidationError) {
      return res.status(400).json({ detail: err.message });
    }
    if (err instanceof IngestionTimeoutError) {
      return res.status(504).json({
        detail: "Repository clone timed out. The repository might be too large.",
      });
    }
    let errorMsg = err.message || "Ingestion failed";
    if (errorMsg.toLowerCase().includes("git") && !errorMsg.toLowerCase().includes("authentication")) {
      errorMsg = `${errorMsg}. Make sure the repository URL is correct and accessible.`;
    }
    return res.status(500).json({ detail: errorMsg });
  }
});

async function trainLocalHandler(req, res) {
  const cfg = getConfig();
  const body = req.body || {};
  const projectName = String(body.project_name || cfg.defaultProjectName);
  const webpageUrls = Array.isArray(body.webpage_urls) ? body.webpage_urls : [];

  try {
    logActivity(projectName, "local_ml_training_started", {
      webpage_urls: webpageUrls,
      include_hf_dataset: Boolean(body.include_hf_dataset ?? true),
    });
    const report = await trainLocalMlAndIndex({ projectName, webpageUrls });
    logActivity(projectName, "local_ml_training_completed", report);
    return res.json({
      message: "Expanded dataset built, ML model trained, and webpages indexed",
      ...report,
    });
  } catch (err) {
    logActivity(projectName, "local_ml_training_failed", { error: err.message });
    return res.status(500).json({ detail: err.message });
  }
}

router.post("/ingest-local", trainLocalHandler);
router.post("/train-local-ml", trainLocalHandler);
router.post("/build-dataset", trainLocalHandler);

router.get("/ml-status", (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const indexedProjects = listUserProjects(user);
  const reqProject = String(req.query.project_name || "").trim();
  const rawDisplay = user ? reqProject : reqProject || cfg.defaultProjectName;
  const activeProject =
    !user || indexedProjects.includes(rawDisplay) ? rawDisplay : "";
  const storageProject = activeProject ? scopedProjectName(user, activeProject) : "";

  let activeChunks = 0;
  let activeFiles = 0;
  if (storageProject) {
    try {
      const vs = new VectorStore(storageProject, cfg.embedDim);
      vs.load();
      activeChunks = Number(vs.index.ntotal || 0);
      activeFiles = new Set(vs.metadata.map((c) => c.file_path || c.file).filter(Boolean)).size;
    } catch {
      // Ignore corrupt index metrics.
    }
  }

  return res.json({
    runtime: "nodejs",
    llm_provider: cfg.llmProvider,
    gemini_configured: isGeminiConfigured(),
    gemini_model: cfg.geminiModel,
    local_llm: getLocalLlmStatus(),
    embeddings: getEmbeddingBackendInfo(),
    ml_model_trained: isIntentModelTrained(),
    training_report: user === null ? getTrainingReport() : null,
    active_project: activeProject,
    active_project_chunks: activeChunks,
    active_project_files: activeFiles,
    rl_stats: getRlStats(),
    indexed_projects: indexedProjects,
  });
});

router.post("/query", async (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const body = req.body || {};
  const rawProject = String(body.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);

  if (!storageProject) {
    return res.json({
      response: "No repository selected yet. Connect GitHub or ingest one of your repositories first.",
    });
  }

  const query = String(body.query || "");
  const sessionId = String(body.session_id || "default-session");
  const geminiApiKey = body.gemini_api_key || null;

  logActivity(storageProject, "query_submitted", { query: query.slice(0, 100) });
  const result = await queryCodebase({
    projectName: storageProject,
    sessionId,
    query,
    returnMetadata: true,
    geminiApiKey,
  });

  logActivity(storageProject, "query_completed", {
    query: query.slice(0, 100),
    intent: result.predicted_intent,
    rl_policy: result.rl_policy,
    grounding_reward: result.grounding_reward,
  });
  return res.json(result);
});

router.post("/rl-feedback", (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const body = req.body || {};
  const storageProject =
    scopedProjectName(user, body.project_name) || cfg.defaultProjectName;

  try {
    const result = recordRlFeedback({
      query: body.query || "",
      reward: body.reward,
      episodeId: body.episode_id || null,
      predictedIntent: body.predicted_intent || null,
      correctIntent: body.correct_intent || null,
      policy: body.policy || null,
      chunkKeys: body.chunk_keys || null,
      modelAnswer: body.model_answer || "",
      correctionText: body.correction_text || "",
      projectName: storageProject,
      onOnlineUpdate: onlineUpdateIntentClassifier,
    });
    logActivity(storageProject, "rl_feedback_recorded", {
      reward: body.reward,
      correction_stored: result.correction_stored,
      online_classifier_updated: result.online_classifier_updated,
    });
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ detail: err.message });
  }
});

router.get("/rl-stats", (_req, res) => {
  return res.json(getRlStats());
});

router.post("/impact-analysis", async (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const body = req.body || {};
  const rawProject = String(body.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);

  let graph = storageProject ? loadDependencyMap(storageProject) : {};
  if ((!graph || Object.keys(graph).length === 0) && storageProject) {
    const vs = new VectorStore(storageProject, cfg.embedDim);
    vs.load();
    if (vs.metadata.length > 0) {
      const files = Array.from(
        new Set(vs.metadata.map((c) => c.file_path || c.file).filter(Boolean))
      ).sort();
      graph = buildDependencyGraph(files, storageProject);
    } else if (user === null && ["default", cfg.defaultProjectName].includes(displayProject)) {
      await trainLocalMlAndIndex({ projectName: cfg.defaultProjectName });
      graph = loadDependencyMap(storageProject);
    }
  }

  const { direct, indirect, score, risk } = calculateImpactScore(body.file_path || "", graph || {});
  return res.json({
    project_name: displayProject,
    target_file: body.file_path || "",
    direct_dependencies: direct,
    indirect_dependencies: indirect,
    impact_score: score,
    risk_level: risk,
  });
});

router.get("/generate-architecture", async (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const rawProject = String(req.query.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);
  const geminiApiKey = req.query.gemini_api_key ? String(req.query.gemini_api_key) : null;
  const refresh = String(req.query.refresh || "").toLowerCase() === "true";

  if (!storageProject) {
    return res.json({
      message: "No repository selected yet. Connect GitHub or ingest one of your repositories first.",
    });
  }

  let vs = new VectorStore(storageProject, cfg.embedDim);
  vs.load();

  if (
    vs.index.ntotal === 0 &&
    user === null &&
    [cfg.defaultProjectName, "default"].includes(displayProject)
  ) {
    await trainLocalMlAndIndex({ projectName: cfg.defaultProjectName });
    vs = new VectorStore(storageProject, cfg.embedDim);
    vs.load();
  }

  if (vs.index.ntotal === 0) {
    return res.json({
      message: `No repository indexed for '${displayProject}'. Please ingest one of your repositories first.`,
    });
  }

  if (!refresh && !geminiApiKey) {
    const cached = readCachedArchitecture(storageProject);
    if (cached) {
      return res.json({ architecture_overview: cached, cached: true });
    }
  }

  const overview = await generateArchitectureText({
    displayProject,
    vectorStore: vs,
    geminiApiKey,
  });
  writeCachedArchitecture(storageProject, overview);
  return res.json({ architecture_overview: overview, cached: false });
});

router.get("/dependencies", (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const rawProject = String(req.query.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);
  const roots = resolveProjectRoots(storageProject, user === null);

  if (roots.length === 0) {
    return res.json({
      total: 0,
      direct: 0,
      transitive: 0,
      packages: [],
      dev_packages: [],
      message: `Project '${displayProject || "none"}' not found. Please ingest a repository first.`,
    });
  }

  const packages = [];
  const devPackages = [];
  const seenManifests = new Set();
  const manifestRoots = [];
  const skipSub = new Set(["node_modules", ".git", "venv", ".venv", "dist", "build"]);

  for (const repoPath of roots) {
    manifestRoots.push(repoPath);
    try {
      for (const entry of fs.readdirSync(repoPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.isDirectory() && !entry.name.startsWith(".") && !skipSub.has(entry.name)) {
          manifestRoots.push(path.join(repoPath, entry.name));
        }
      }
    } catch {
      // Ignore unreadable directories.
    }
  }

  for (const dirPath of manifestRoots) {
    const pkgJson = path.resolve(dirPath, "package.json");
    if (fs.existsSync(pkgJson) && !seenManifests.has(pkgJson)) {
      seenManifests.add(pkgJson);
      try {
        const data = JSON.parse(fs.readFileSync(pkgJson, "utf8"));
        for (const [k, v] of Object.entries(data.dependencies || {})) {
          packages.push({ name: k, version: v, type: "production" });
        }
        for (const [k, v] of Object.entries(data.devDependencies || {})) {
          devPackages.push({ name: k, version: v, type: "development" });
        }
      } catch {
        // Ignore parse error.
      }
    }

    const reqTxt = path.resolve(dirPath, "requirements.txt");
    if (fs.existsSync(reqTxt) && !seenManifests.has(reqTxt)) {
      seenManifests.add(reqTxt);
      try {
        const lines = fs
          .readFileSync(reqTxt, "utf8")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith("#"));
        for (const line of lines) {
          packages.push({
            name: line.split("==")[0].split(">=")[0].split("<=")[0],
            version: "python",
            type: "production",
          });
        }
      } catch {
        // Ignore parse error.
      }
    }
  }

  const direct = packages.length;
  const total = packages.length + devPackages.length;
  return res.json({
    total,
    direct,
    transitive: total * 3,
    packages,
    dev_packages: devPackages,
  });
});

router.get("/file-tree", (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const rawProject = String(req.query.project_name || "").trim();
  const displayProject = user ? rawProject : rawProject || cfg.defaultProjectName;
  const storageProject = scopedProjectName(user, displayProject);
  const roots = resolveProjectRoots(storageProject, user === null);

  if (roots.length === 0) {
    return res.json({
      tree: [],
      message: `Project '${displayProject || "none"}' not found. Please ingest a repository first.`,
    });
  }

  const ignore = new Set([
    ".git",
    "__pycache__",
    "node_modules",
    ".venv",
    "venv",
    "dist",
    "build",
    ".next",
    "data",
  ]);

  const buildTree = (dirPath, baseRoot, depth = 0, maxDepth = 3) => {
    if (depth > maxDepth) return [];
    const items = [];
    try {
      const entries = fs
        .readdirSync(dirPath, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name.startsWith(".") && ![".gitignore", ".env.example"].includes(entry.name)) {
          continue;
        }
        if (ignore.has(entry.name)) continue;

        const fullPath = path.join(dirPath, entry.name);
        const rel = path.relative(baseRoot, fullPath);
        if (entry.isDirectory()) {
          items.push({
            name: `${entry.name}/`,
            type: "folder",
            depth,
            path: rel,
          });
          items.push(...buildTree(fullPath, baseRoot, depth + 1, maxDepth));
        } else {
          items.push({
            name: entry.name,
            type: "file",
            depth,
            path: rel,
          });
        }
      }
    } catch {
      // Ignore permission errors.
    }
    return items;
  };

  let tree = [];
  if (roots.length === 1) {
    tree = buildTree(roots[0], roots[0]);
  } else {
    for (const root of roots) {
      tree.push({
        name: `${path.basename(root)}/`,
        type: "folder",
        depth: 0,
        path: path.basename(root),
      });
      tree.push(...buildTree(root, paths.workspaceDir, 1, 3));
    }
  }

  return res.json({ tree });
});

router.post("/feedback", (req, res) => {
  const user = optionalUserFromRequest(req);
  const body = req.body || {};
  const storageProject = scopedProjectName(user, body.project_name) || "general";
  fs.mkdirSync(paths.feedbackDir, { recursive: true });
  const feedbackFile = path.join(paths.feedbackDir, `${storageProject}_feedback.jsonl`);
  const entry = {
    timestamp: new Date().toISOString(),
    project_name: body.project_name || "",
    rating: body.rating,
    feedback_text: body.feedback_text,
    category: body.category,
  };
  fs.appendFileSync(feedbackFile, JSON.stringify(entry) + "\n", "utf8");
  return res.json({
    message: "Feedback submitted successfully",
    feedback_id: entry.timestamp,
  });
});

router.get("/settings", (_req, res) => {
  const cfg = getConfig();
  return res.json({
    port: cfg.port,
    runtime: "nodejs",
    use_bedrock: cfg.useBedrock,
    llm_provider: cfg.llmProvider,
    gemini_configured: isGeminiConfigured(),
    gemini_model: cfg.geminiModel,
    local_llm_backend: cfg.localLlmBackend,
    local_model_name: cfg.localLlmBackend === "ollama" ? cfg.ollamaModel : cfg.localModelName,
    local_embed_model: cfg.localEmbedModel,
    ml_trained: isIntentModelTrained(),
    max_chunks: cfg.maxChunks,
    max_file_size_kb: cfg.maxFileSizeKb,
    backend_version: "2.2.0-node",
    status: "connected",
  });
});

router.get("/logs", (req, res) => {
  const cfg = getConfig();
  const user = optionalUserFromRequest(req);
  const projectName = String(req.query.project_name || cfg.defaultProjectName);
  const limit = Number.parseInt(String(req.query.limit || "100"), 10) || 100;
  const storageProject = scopedProjectName(user, projectName);
  if (!storageProject) {
    return res.json({ logs: [], message: "No project selected" });
  }
  return res.json(readActivityLogs(storageProject, limit));
});

export default router;
