import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getConfig, paths } from "../config.js";
import { loadRepoMetadata } from "./repoMeta.js";

export function sanitizeProjectName(name) {
  const cleaned = String(name || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return cleaned || getConfig().defaultProjectName;
}

export function userScopePrefix(user) {
  const digest = crypto
    .createHash("sha256")
    .update(String(user.id), "utf8")
    .digest("hex")
    .slice(0, 16);
  return `u_${digest}__`;
}

export function scopedProjectName(user, projectName) {
  const raw = String(projectName || "").trim();
  if (!user) {
    return sanitizeProjectName(raw || getConfig().defaultProjectName);
  }
  if (!raw) {
    return "";
  }
  const clean = sanitizeProjectName(raw);
  const prefix = userScopePrefix(user);
  return clean.startsWith(prefix) ? clean : `${prefix}${clean}`;
}

export function displayNameFromScoped(targetProject) {
  const raw = String(targetProject || "");
  if (raw.startsWith("u_") && raw.includes("__")) {
    return raw.slice(raw.indexOf("__") + 2);
  }
  return raw;
}

export function listUserProjects(user) {
  if (!fs.existsSync(paths.indexesDir)) {
    return [];
  }
  const files = fs.readdirSync(paths.indexesDir, { withFileTypes: true });
  const stems = new Set();

  for (const entry of files) {
    if (!entry.isFile()) continue;
    if (entry.name.endsWith(".index.json")) {
      stems.add(entry.name.slice(0, -".index.json".length));
    } else if (entry.name.endsWith(".index")) {
      stems.add(entry.name.slice(0, -".index".length));
    }
  }

  if (!user) {
    return Array.from(stems)
      .filter((stem) => !stem.startsWith("u_"))
      .sort();
  }

  const prefix = userScopePrefix(user);
  return Array.from(stems)
    .filter((stem) => stem.startsWith(prefix))
    .map((stem) => stem.slice(prefix.length))
    .sort();
}

export function resolveProjectRoots(projectName, allowLocalWorkspace = true) {
  if (!projectName) {
    return [];
  }
  const repoPath = path.join(paths.reposDir, projectName);
  if (fs.existsSync(repoPath)) {
    return [repoPath];
  }

  if (allowLocalWorkspace) {
    const meta = loadRepoMetadata(projectName);
    if (meta?.local_path && fs.existsSync(meta.local_path)) {
      return [meta.local_path];
    }
  }

  const { defaultProjectName } = getConfig();
  if (
    allowLocalWorkspace &&
    !projectName.startsWith("u_") &&
    (projectName === defaultProjectName || projectName === "default" || projectName === "local")
  ) {
    const candidates = [
      path.join(paths.workspaceDir, "devsense-frontend"),
      path.join(paths.workspaceDir, "devsense-backend-node"),
      path.join(paths.workspaceDir, "devsense-backend"),
    ];
    return candidates.filter((p) => fs.existsSync(p));
  }

  return [];
}
