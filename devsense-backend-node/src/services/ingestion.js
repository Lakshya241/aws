import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import AdmZip from "adm-zip";
import { getConfig, paths } from "../config.js";
import { displayNameFromScoped } from "../utils/projectScope.js";
import { buildDependencyGraph } from "./dependencyAnalyzer.js";
import { generateEmbeddingsBatch } from "./embeddings.js";
import {
  crawlLocalWebpageUrl,
  extractDirectoryCorpus,
  isSafeHttpUrl,
  SKIP_DIRS,
} from "./extractor.js";
import { trainLocalMlAndIndex } from "./localMl.js";
import { saveRepoMetadata } from "../utils/repoMeta.js";
import { VectorStore } from "./vectorStore.js";

const execFileAsync = promisify(execFile);

export class IngestionValidationError extends Error {}
export class IngestionTimeoutError extends Error {}

function emitProgress(progressCb, step, progress, message) {
  if (typeof progressCb === "function") {
    try {
      progressCb(step, progress, message);
    } catch {
      // Ignore callback listener errors.
    }
  }
}

export function buildGitEnv(targetUrl, githubToken = null) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const clean = String(githubToken || "").trim();
  const lower = String(targetUrl || "").toLowerCase();
  if (clean && (lower.startsWith("https://github.com/") || lower.startsWith("http://github.com/"))) {
    const basic = Buffer.from(`x-access-token:${clean}`, "utf8").toString("base64");
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "http.https://github.com/.extraheader";
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  }
  return env;
}

export function scrubSecret(text, secret = null) {
  if (secret && text) {
    return String(text).split(secret).join("***");
  }
  return String(text || "");
}

function clearDirectory(target) {
  if (!fs.existsSync(target)) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch {
      // Brief backoff on Windows handle release handled outside hot path.
    }
  }
}

export function parseGitHubOwnerRepo(targetUrl) {
  const clean = String(targetUrl || "").trim();
  let repoPath = "";
  if (clean.startsWith("git@github.com:")) {
    repoPath = clean.slice("git@github.com:".length);
  } else {
    try {
      const parsed = new URL(clean);
      if (!["github.com", "www.github.com"].includes(parsed.hostname.toLowerCase())) {
        return null;
      }
      repoPath = parsed.pathname;
    } catch {
      return null;
    }
  }

  const parts = repoPath.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  let repo = parts[1];
  if (repo.endsWith(".git")) repo = repo.slice(0, -4);
  if (!owner || !repo) return null;
  return { owner, repo };
}

export async function downloadGitHubZipball({
  owner,
  repo,
  projectPath,
  githubToken = null,
  fetchImpl = fetch,
}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "DevSense-AI-App",
  };
  if (githubToken) {
    headers.Authorization = `Bearer ${String(githubToken).trim()}`;
  }

  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/zipball`;
  const resp = await fetchImpl(apiUrl, {
    headers,
    signal: AbortSignal.timeout(35000),
  });
  if ([401, 403, 404].includes(resp.status)) {
    return false;
  }
  if (!resp.ok) {
    throw new Error(`GitHub archive download failed (${resp.status})`);
  }

  const buf = Buffer.from(await resp.arrayBuffer());
  if (buf.length > 65 * 1024 * 1024) {
    return false;
  }

  fs.mkdirSync(projectPath, { recursive: true });
  const baseResolved = path.resolve(projectPath);
  const zip = new AdmZip(buf);

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const rawParts = entry.entryName.split(/[\\/]+/).filter(Boolean);
    const relParts = rawParts.length > 1 ? rawParts.slice(1) : rawParts;
    if (relParts.length === 0) continue;
    if (relParts.slice(0, -1).some((p) => SKIP_DIRS.has(p))) continue;
    const size = entry.header?.size ?? entry.getData().length;
    if (size > 1024 * 1024) continue;

    const dest = path.resolve(projectPath, ...relParts);
    if (!dest.startsWith(baseResolved + path.sep) && dest !== baseResolved) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.getData());
  }

  return true;
}

function ingestChunks(chunks, fileList, projectName, progressCb = null) {
  if (!chunks || chunks.length === 0) {
    return { message: "No valid files or webpage content found.", chunk_count: 0, file_count: 0 };
  }

  const cfg = getConfig();
  emitProgress(progressCb, "embedding", 65, `Generating embeddings for ${chunks.length} chunks...`);
  const texts = chunks.map((c) => `${c.file_path || ""} ${c.source_type || ""}\n${c.content || ""}`);
  const embeddings = generateEmbeddingsBatch(texts, cfg.embedDim);

  emitProgress(progressCb, "indexing", 80, "Saving vector index & building dependency graph...");
  const store = new VectorStore(projectName, cfg.embedDim);
  store.addEmbeddings(embeddings, chunks);
  store.save();

  if (fileList && fileList.length > 0) {
    buildDependencyGraph(fileList, projectName);
  }

  return {
    message: "Ingested successfully",
    chunk_count: chunks.length,
    file_count: fileList ? fileList.length : 0,
    project_name: displayNameFromScoped(projectName),
  };
}

export async function ingestRepository({
  repoUrl,
  projectName = getConfig().defaultProjectName,
  githubToken = null,
  allowLocalWorkspace = true,
  progressCb = null,
}) {
  const cfg = getConfig();
  const repoIngestMaxChunks = Math.min(cfg.maxChunks, 600);
  const target = String(repoUrl || "").trim();
  const targetLower = target.toLowerCase();

  // 1. Local workspace shortcut (anonymous/local mode only)
  if (["", "local", "local-project", "workspace", "devsense-local"].includes(targetLower)) {
    if (!allowLocalWorkspace) {
      throw new IngestionValidationError(
        "Please provide a repository URL (for example a GitHub URL) or webpage URL."
      );
    }
    const report = await trainLocalMlAndIndex({
      projectName: projectName || cfg.defaultProjectName,
    });
    return {
      message: "Local webpages and codebase ingested and ML model trained",
      ...report,
    };
  }

  // 2. HTTP / localhost webpage crawl (block private/loopback SSRF targets in cloud mode)
  if (
    targetLower.startsWith("http://") ||
    targetLower.startsWith("https://")
  ) {
    const looksLikeGitRepo = targetLower.includes("github.com") || targetLower.endsWith(".git");
    if (!looksLikeGitRepo) {
      if (!isSafeHttpUrl(target, { allowLocalhost: allowLocalWorkspace })) {
        throw new IngestionValidationError(
          "Private, loopback, or metadata URLs cannot be crawled in authenticated cloud mode."
        );
      }
      emitProgress(progressCb, "crawling", 25, `Crawling ${target}...`);
      const chunks = await crawlLocalWebpageUrl(target, 15, 8000, {
        allowLocalhost: allowLocalWorkspace,
      });
      return ingestChunks(chunks, [], projectName, progressCb);
    }
  }

  // 3. Local filesystem path (local mode only)
  if (allowLocalWorkspace) {
    let localPath = path.resolve(target);
    if (!fs.existsSync(localPath)) {
      const wsCandidate = path.resolve(paths.workspaceDir, target);
      if (fs.existsSync(wsCandidate)) localPath = wsCandidate;
    }
    if (fs.existsSync(localPath)) {
      emitProgress(progressCb, "extracting", 35, "Extracting local directory files...");
      const baseDir = fs.statSync(localPath).isDirectory() ? localPath : path.dirname(localPath);
      saveRepoMetadata(projectName, { repo_url: target, local_path: baseDir, owner: "", repo: "" });
      const corpus = extractDirectoryCorpus([localPath], {
        baseDir,
        maxChunks: repoIngestMaxChunks,
        maxFileSizeKb: cfg.maxFileSizeKb,
      });
      return ingestChunks(corpus.chunks, corpus.files, projectName, progressCb);
    }
  }

  if (target.startsWith("-") || !/^(https?:\/\/|git@|ssh:\/\/)/i.test(target)) {
    throw new IngestionValidationError("Unsupported or unsafe repository URL.");
  }
  if (
    (targetLower.startsWith("http://") || targetLower.startsWith("https://")) &&
    !isSafeHttpUrl(target, { allowLocalhost: allowLocalWorkspace })
  ) {
    throw new IngestionValidationError(
      "Private, loopback, or metadata Git URLs are blocked in cloud mode."
    );
  }

  // 4. Remote Git repository (fast GitHub archive first, shallow git clone fallback)
  const projectPath = path.join(paths.reposDir, projectName);
  clearDirectory(projectPath);
  fs.mkdirSync(path.dirname(projectPath), { recursive: true });

  emitProgress(progressCb, "downloading", 20, "Downloading repository snapshot...");
  let downloadedViaZip = false;
  const ghPair = parseGitHubOwnerRepo(target);
  saveRepoMetadata(projectName, {
    repo_url: target,
    owner: ghPair?.owner || "",
    repo: ghPair?.repo || "",
  });
  if (ghPair) {
    try {
      downloadedViaZip = await downloadGitHubZipball({
        owner: ghPair.owner,
        repo: ghPair.repo,
        projectPath,
        githubToken,
      });
    } catch {
      downloadedViaZip = false;
    }
    if (!downloadedViaZip) {
      clearDirectory(projectPath);
    }
  }

  if (!downloadedViaZip) {
    emitProgress(progressCb, "cloning", 28, "Cloning repository via Git (shallow single-branch)...");
    const gitEnv = buildGitEnv(target, githubToken);
    try {
      await execFileAsync(
        "git",
        ["clone", "--depth", "1", "--single-branch", "--", target, projectPath],
        {
          env: gitEnv,
          timeout: 180000,
          maxBuffer: 10 * 1024 * 1024,
        }
      );
      clearDirectory(path.join(projectPath, ".git"));
    } catch (err) {
      clearDirectory(projectPath);
      if (err.killed || String(err.signal || "").includes("TERM") || String(err.message || "").includes("timed out")) {
        throw new IngestionTimeoutError("Repository clone timed out (>3 minutes)");
      }
      const stderrClean = scrubSecret(err.stderr || err.message || "", githubToken);
      const lower = stderrClean.toLowerCase();
      if (lower.includes("authentication failed") || lower.includes("could not read username")) {
        throw new Error(
          "Repository requires GitHub authentication. Connect your GitHub account first to access private repos."
        );
      }
      throw new Error(`Git error: ${stderrClean}`);
    }
  }

  emitProgress(progressCb, "extracting", 48, "Extracting source files & component summaries...");
  const corpus = extractDirectoryCorpus([projectPath], {
    baseDir: projectPath,
    maxChunks: repoIngestMaxChunks,
    maxFileSizeKb: cfg.maxFileSizeKb,
  });
  return ingestChunks(corpus.chunks, corpus.files, projectName, progressCb);
}
