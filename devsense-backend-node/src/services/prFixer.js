import { parseGitHubOwnerRepo } from "./ingestion.js";
import { readProjectFileContent } from "./fileExplorer.js";
import { buildPrompt, generateResponse, getGeminiApiKey, isGeminiConfigured } from "./llmService.js";
import { loadRepoMetadata } from "../utils/repoMeta.js";
import { VectorStore } from "./vectorStore.js";
import { generateEmbedding } from "./embeddings.js";
import { getConfig } from "../config.js";

export function extractFileReferences(errorText) {
  const refs = [];
  const pyMatches = String(errorText || "").matchAll(/File\s+"([^"]+)",\s+line\s+(\d+)/g);
  for (const m of pyMatches) {
    refs.push({ file_path: m[1], line: Number.parseInt(m[2], 10) });
  }
  const jsMatches = String(errorText || "").matchAll(/(?:at\s+.*?\(?|Error\s+in\s+)([A-Za-z0-9_./\\-]+\.(?:js|jsx|ts|tsx|mjs|py)):(\d+)/g);
  for (const m of jsMatches) {
    refs.push({ file_path: m[1], line: Number.parseInt(m[2], 10) });
  }
  return refs;
}

function buildSimpleUnifiedDiff(filePath, beforeLines, afterLines) {
  const diff = [`--- a/${filePath}`, `+++ b/${filePath}`];
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  let hunkCount = 0;
  for (let i = 0; i < maxLen; i++) {
    const a = beforeLines[i];
    const b = afterLines[i];
    if (a !== b) {
      const start = Math.max(0, i - 2);
      const end = Math.min(maxLen, i + 4);
      diff.push(`@@ -${start + 1},${Math.max(1, end - start)} +${start + 1},${Math.max(1, end - start)} @@`);
      for (let j = start; j < end; j++) {
        if (beforeLines[j] !== afterLines[j]) {
          if (beforeLines[j] !== undefined) diff.push(`-${beforeLines[j]}`);
          if (afterLines[j] !== undefined) diff.push(`+${afterLines[j]}`);
        } else if (beforeLines[j] !== undefined) {
          diff.push(` ${beforeLines[j]}`);
        }
      }
      i = end;
      hunkCount += 1;
      if (hunkCount >= 5) break;
    }
  }
  return diff.join("\n");
}

function extractJsonBlock(text) {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```json\s*([\s\S]*?)```/i) || raw.match(/```\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(candidate.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  return null;
}

export async function proposeBugFix({
  storageProject,
  displayProject,
  errorText,
  targetFile = "",
  allowLocalWorkspace = false,
  geminiApiKey = null,
}) {
  const cfg = getConfig();
  const refs = extractFileReferences(errorText);
  let chosenPath = targetFile || refs[0]?.file_path || "";

  // Search vector store if no explicit stack trace file path matched.
  let retrievedChunks = [];
  const vs = new VectorStore(storageProject, cfg.embedDim);
  vs.load();
  if (vs.index.ntotal > 0) {
    const vec = generateEmbedding(errorText, vs.embedDim);
    retrievedChunks = vs.search(vec, 4);
    if (!chosenPath && retrievedChunks.length > 0) {
      chosenPath = retrievedChunks[0].file_path || retrievedChunks[0].file || "";
    }
  }

  let fileInfo = chosenPath
    ? readProjectFileContent({ storageProject, relPath: chosenPath, allowLocalWorkspace })
    : { found: false };

  // Fallback: match basename if stack trace contained absolute path.
  if (!fileInfo.found && chosenPath) {
    const baseName = chosenPath.split(/[\\/]/).pop();
    const matchChunk = vs.metadata.find((m) =>
      String(m.file_path || m.file || "").endsWith(baseName)
    );
    if (matchChunk) {
      fileInfo = readProjectFileContent({
        storageProject,
        relPath: matchChunk.file_path || matchChunk.file,
        allowLocalWorkspace,
      });
    }
  }

  const finalPath = fileInfo.found ? fileInfo.path : chosenPath || "unknown";
  const originalContent = fileInfo.found
    ? fileInfo.content
    : (retrievedChunks[0]?.content || "");

  let parsed = null;
  if (isGeminiConfigured(geminiApiKey) && originalContent) {
    const prompt =
      `You are DevSense Fix-PR Agent analyzing bug/error in repository '${displayProject}'.\n` +
      `Error / Bug Report:\n${errorText}\n\n` +
      `Target File: ${finalPath}\n` +
      `File Content:\n${originalContent.slice(0, 9000)}\n\n` +
      "Return ONLY valid JSON with keys: " +
      `{"diagnosis": "...", "explanation": "...", "find_block": "exact substring from target file to replace", "replace_block": "fixed replacement code", "commit_message": "...", "pr_title": "...", "pr_body": "..."}`;

    try {
      const resp = await generateResponse({
        prompt: buildPrompt(prompt, retrievedChunks, true),
        retrievedChunks: [],
        apiKey: getGeminiApiKey(geminiApiKey),
      });
      parsed = extractJsonBlock(resp);
    } catch {
      parsed = null;
    }
  }

  let patchedContent = originalContent;
  let diagnosis = parsed?.diagnosis || `Analyzed stack/context around \`${finalPath}\` for: ${String(errorText).slice(0, 140)}`;
  let explanation = parsed?.explanation || "Generated defensive guard / fix recommendation grounded in repository source lines.";

  if (parsed?.find_block && parsed?.replace_block && originalContent.includes(parsed.find_block)) {
    patchedContent = originalContent.replace(parsed.find_block, parsed.replace_block);
  } else if (originalContent) {
    const lines = originalContent.split(/\r?\n/);
    const errLineIdx = Math.max(0, Math.min(lines.length - 1, (refs[0]?.line || 1) - 1));
    const targetLine = lines[errLineIdx] || "";
    const commentPrefix = finalPath.endsWith(".py") ? "#" : "//";
    lines.splice(
      errLineIdx,
      0,
      `${commentPrefix} DevSense Fix Guard: validate inputs & handle edge case before executing next line`
    );
    patchedContent = lines.join("\n");
    if (!parsed) {
      explanation = `Annotated line ${errLineIdx + 1} (\`${targetLine.trim().slice(0, 80)}\`). Review & refine the proposed patch before creating the PR.`;
    }
  }

  const unifiedDiff = buildSimpleUnifiedDiff(
    finalPath,
    originalContent.split(/\r?\n/),
    patchedContent.split(/\r?\n/)
  );

  const repoMeta = loadRepoMetadata(storageProject);
  return {
    project_name: displayProject,
    repo_url: repoMeta.repo_url || "",
    target_file: finalPath,
    references: refs,
    diagnosis,
    explanation,
    original_content: originalContent,
    patched_content: patchedContent,
    unified_diff: unifiedDiff,
    commit_message: parsed?.commit_message || `fix(${finalPath.split("/").pop()}): resolve reported runtime issue`,
    pr_title: parsed?.pr_title || `DevSense Auto-Fix: Resolve issue in ${finalPath}`,
    pr_body:
      parsed?.pr_body ||
      `## Automated Fix Proposed by DevSense AI\n\n**Diagnosis:** ${diagnosis}\n\n**Explanation:** ${explanation}\n\n**Error Context:**\n\`\`\`\n${String(errorText).slice(0, 500)}\n\`\`\``,
  };
}

export async function createGitHubFixPullRequest({
  githubToken,
  repoUrlOrFullName,
  targetFile,
  patchedContent,
  commitMessage,
  prTitle,
  prBody,
  branchName = "",
}) {
  if (!githubToken) {
    throw new Error("GitHub account with repo write scope is required to create a Pull Request.");
  }

  let owner = "";
  let repo = "";
  const pair = parseGitHubOwnerRepo(repoUrlOrFullName);
  if (pair) {
    owner = pair.owner;
    repo = pair.repo;
  } else if (String(repoUrlOrFullName || "").includes("/")) {
    const parts = String(repoUrlOrFullName).trim().split("/");
    owner = parts[0];
    repo = parts[1].replace(/\.git$/, "");
  }
  if (!owner || !repo) {
    throw new Error("Please specify a valid GitHub repository URL or owner/repo.");
  }

  const headers = {
    Authorization: `Bearer ${githubToken}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "DevSense-AI-App",
    "Content-Type": "application/json",
  };

  // 1. Resolve repository default branch.
  const repoResp = await fetch(`https://api.github.com/repos/${owner}/${repo}`, { headers });
  if (!repoResp.ok) {
    throw new Error(`Could not access GitHub repository ${owner}/${repo} (HTTP ${repoResp.status})`);
  }
  const repoData = await repoResp.json();
  const baseBranch = repoData.default_branch || "main";

  // 2. Get base branch HEAD commit SHA.
  const refResp = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`,
    { headers }
  );
  if (!refResp.ok) {
    throw new Error(`Could not resolve base branch '${baseBranch}' (HTTP ${refResp.status})`);
  }
  const refData = await refResp.json();
  const headSha = refData.object?.sha;
  if (!headSha) throw new Error("Missing base branch commit SHA.");

  // 3. Create unique fix branch.
  const safeBranch =
    branchName.trim().replace(/[^a-zA-Z0-9._/-]/g, "-") ||
    `devsense/fix-${Date.now().toString(36)}`;
  const createBranchResp = await fetch(`https://api.github.com/repos/${owner}/${repo}/git/refs`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ref: `refs/heads/${safeBranch}`, sha: headSha }),
  });
  if (!createBranchResp.ok) {
    const errText = await createBranchResp.text();
    throw new Error(`Failed creating branch '${safeBranch}': ${errText}`);
  }

  // 4. Get current file blob SHA if file already exists, then commit patched file.
  const cleanFilePath = String(targetFile || "").replace(/^\/+/, "");
  let existingFileSha;
  const contentGet = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/contents/${cleanFilePath}?ref=${encodeURIComponent(safeBranch)}`,
    { headers }
  );
  if (contentGet.ok) {
    const existing = await contentGet.json();
    existingFileSha = existing.sha;
  }

  const putBody = {
    message: commitMessage || `fix: automated patch for ${cleanFilePath}`,
    content: Buffer.from(String(patchedContent || ""), "utf8").toString("base64"),
    branch: safeBranch,
  };
  if (existingFileSha) putBody.sha = existingFileSha;

  const putResp = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/contents/${cleanFilePath}`,
    {
      method: "PUT",
      headers,
      body: JSON.stringify(putBody),
    }
  );
  if (!putResp.ok) {
    const errText = await putResp.text();
    throw new Error(`Failed committing patch to ${cleanFilePath}: ${errText}`);
  }

  // 5. Open Pull Request.
  const prResp = await fetch(`https://api.github.com/repos/${owner}/${repo}/pulls`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      title: prTitle || `DevSense Auto-Fix: ${cleanFilePath}`,
      head: safeBranch,
      base: baseBranch,
      body: prBody || "Automated fix proposed by DevSense AI.",
    }),
  });
  if (!prResp.ok) {
    const errText = await prResp.text();
    throw new Error(`Branch committed, but Pull Request creation failed: ${errText}`);
  }

  const prData = await prResp.json();
  return {
    pr_number: prData.number,
    pr_url: prData.html_url,
    branch: safeBranch,
    base_branch: baseBranch,
    repo: `${owner}/${repo}`,
  };
}
