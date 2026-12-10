import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { paths } from "../config.js";
import { resolveProjectRoots } from "../utils/projectScope.js";
import { loadRepoMetadata } from "../utils/repoMeta.js";
import { buildRichFileGraph, readProjectFileContent } from "./fileExplorer.js";
import { parseGitHubOwnerRepo } from "./ingestion.js";
import { generateResponse, getGeminiApiKey, isGeminiConfigured } from "./llmService.js";

const execFileAsync = promisify(execFile);

async function fetchGitHubCommits({ owner, repo, githubToken, filePath = "" }) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "DevSense-AI-App",
  };
  if (githubToken) {
    headers.Authorization = `Bearer ${githubToken}`;
  }
  const params = new URLSearchParams({ per_page: "15" });
  if (filePath) params.set("path", filePath);
  const resp = await fetch(`https://api.github.com/repos/${owner}/${repo}/commits?${params.toString()}`, {
    headers,
    signal: AbortSignal.timeout(12000),
  });
  if (!resp.ok) return null;
  const list = await resp.json();
  if (!Array.isArray(list)) return null;

  return list.map((item, idx) => ({
    sha: String(item.sha || "").slice(0, 7),
    full_sha: item.sha || "",
    message: String(item.commit?.message || "").split(/\r?\n/)[0],
    author: item.commit?.author?.name || item.author?.login || "Developer",
    date: item.commit?.author?.date || new Date().toISOString(),
    html_url: item.html_url || "",
    estimated_files: Math.max(1, list.length - idx + 2),
  }));
}

async function readLocalGitLog(rootDir, filePath = "") {
  try {
    const args = ["-C", rootDir, "log", "-n", "15", "--pretty=format:%h|%an|%ad|%s", "--date=iso-strict"];
    if (filePath) args.push("--", filePath);
    const { stdout } = await execFileAsync("git", args, { timeout: 6000 });
    const lines = String(stdout || "").trim().split(/\r?\n/).filter(Boolean);
    return lines.map((line, idx) => {
      const [sha, author, date, ...msgParts] = line.split("|");
      return {
        sha: sha || "local",
        full_sha: sha || "local",
        message: msgParts.join("|") || "Commit update",
        author: author || "Local Author",
        date: date || new Date().toISOString(),
        estimated_files: Math.max(1, lines.length - idx + 2),
      };
    });
  } catch {
    return null;
  }
}

export async function getRepoTimeTravel({
  storageProject,
  displayProject,
  githubToken = null,
  allowLocalWorkspace = false,
}) {
  const repoMeta = loadRepoMetadata(storageProject);
  const graph = buildRichFileGraph({ storageProject, displayProject, allowLocalWorkspace });
  const ghPair = repoMeta.repo_url ? parseGitHubOwnerRepo(repoMeta.repo_url) : null;

  let commits = null;
  let source = "filesystem_snapshots";

  if (ghPair) {
    commits = await fetchGitHubCommits({
      owner: ghPair.owner,
      repo: ghPair.repo,
      githubToken,
    }).catch(() => null);
    if (commits && commits.length > 0) source = "github_commits";
  }

  if (!commits || commits.length === 0) {
    const roots = resolveProjectRoots(storageProject, allowLocalWorkspace);
    const gitRoot = roots.find((r) => fs.existsSync(path.join(r, ".git"))) || (allowLocalWorkspace ? paths.workspaceDir : null);
    if (gitRoot && fs.existsSync(path.join(gitRoot, ".git"))) {
      commits = await readLocalGitLog(gitRoot);
      if (commits && commits.length > 0) source = "local_git_log";
    }
  }

  // Synthesize chronological timeline from indexed file growth if repo was downloaded as zip snapshot.
  if (!commits || commits.length === 0) {
    const total = Math.max(1, graph.nodes.length);
    const orderedNodes = [...graph.nodes];
    const stepCount = Math.min(8, Math.max(3, Math.ceil(total / 5)));
    const now = Date.now();
    commits = [];
    for (let i = 0; i < stepCount; i++) {
      const sliceRatio = (i + 1) / stepCount;
      const activeCount = Math.max(1, Math.round(total * sliceRatio));
      const sliceFiles = orderedNodes.slice(0, activeCount);
      const topFile = sliceFiles[sliceFiles.length - 1];
      commits.unshift({
        sha: `snap-${String(i + 1).padStart(2, "0")}`,
        full_sha: `snapshot-${i + 1}`,
        message:
          i === 0
            ? `Initial scaffold (${activeCount} files)`
            : `Expanded ${topFile?.district || "core"} & ${topFile?.name || "modules"} (${activeCount} files)`,
        author: repoMeta.owner || "Repository Snapshot",
        date: new Date(now - (stepCount - 1 - i) * 36 * 3600 * 1000).toISOString(),
        estimated_files: activeCount,
      });
    }
  }

  const totalFiles = graph.nodes.length;
  const chronological = [...commits].reverse();
  const timeline = chronological.map((c, idx) => {
    const ratio = (idx + 1) / Math.max(1, chronological.length);
    const visibleCount = Math.max(1, Math.round(totalFiles * Math.min(1, 0.25 + 0.75 * ratio)));
    const visibleFiles = graph.nodes.slice(0, visibleCount).map((n) => n.id);
    return {
      ...c,
      step_index: idx,
      visible_file_count: visibleFiles.length,
      visible_files: visibleFiles,
    };
  });

  return {
    project_name: displayProject,
    source,
    repo_url: repoMeta.repo_url || "",
    total_files: totalFiles,
    total_edges: graph.edges.length,
    timeline,
  };
}

export async function explainFileHistory({
  storageProject,
  displayProject,
  filePath,
  githubToken = null,
  allowLocalWorkspace = false,
  geminiApiKey = null,
}) {
  const repoMeta = loadRepoMetadata(storageProject);
  const fileInfo = readProjectFileContent({ storageProject, relPath: filePath, allowLocalWorkspace });
  const ghPair = repoMeta.repo_url ? parseGitHubOwnerRepo(repoMeta.repo_url) : null;

  let commits = null;
  if (ghPair) {
    commits = await fetchGitHubCommits({
      owner: ghPair.owner,
      repo: ghPair.repo,
      githubToken,
      filePath,
    }).catch(() => null);
  }
  if (!commits || commits.length === 0) {
    const roots = resolveProjectRoots(storageProject, allowLocalWorkspace);
    const gitRoot = roots.find((r) => fs.existsSync(path.join(r, ".git"))) || (allowLocalWorkspace ? paths.workspaceDir : null);
    if (gitRoot && fs.existsSync(path.join(gitRoot, ".git"))) {
      commits = await readLocalGitLog(gitRoot, filePath);
    }
  }

  const commitSummary = (commits || [])
    .slice(0, 6)
    .map((c) => `- [${c.sha}] ${c.date.slice(0, 10)} (${c.author}): ${c.message}`)
    .join("\n");

  const prompt =
    `Explain why file '${filePath}' exists in project '${displayProject}', what role it serves, and how its design affects dependent files.\n` +
    (commitSummary ? `\nRecent Commit History:\n${commitSummary}\n` : "\n(No git commit log attached; infer design intent strictly from the source code.)\n") +
    `\nImpact metrics: ${JSON.stringify(fileInfo.impact || {})}\n` +
    `\nSource snippet:\n${String(fileInfo.content || "").slice(0, 3500)}`;

  let explanation = "";
  if (isGeminiConfigured(geminiApiKey)) {
    explanation = await generateResponse({
      prompt,
      retrievedChunks: [],
      apiKey: getGeminiApiKey(geminiApiKey),
    });
  } else {
    const impact = fileInfo.impact || { direct: [], indirect: [], score: 0, risk: "none" };
    explanation =
      `### Design & History Summary for \`${filePath}\`\n` +
      `- **Language / Size**: ${fileInfo.language || "Source"} (${fileInfo.line_count || 0} lines)\n` +
      `- **Architectural Blast Radius**: ${impact.risk} risk (score ${impact.score}; ${impact.direct?.length || 0} direct callers)\n` +
      (commitSummary ? `\n**Recent Commits:**\n${commitSummary}\n` : "") +
      `\n**Purpose**: Implements core module responsibilities inside \`${path.posix.dirname(filePath)}\` and connects to ${(impact.direct || []).slice(0, 3).join(", ") || "project workflows"}.`;
  }

  return {
    project_name: displayProject,
    file_path: filePath,
    commits: commits || [],
    explanation,
  };
}
