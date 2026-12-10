import fs from "node:fs";
import path from "node:path";
import { paths } from "../config.js";

export function getDependencyPath(projectName = null) {
  if (projectName) {
    const safe = String(projectName)
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, "-");
    if (safe) {
      return path.join(paths.metadataDir, `${safe}_dependencies.json`);
    }
  }
  return path.join(paths.metadataDir, "dependencies.json");
}

export function extractPythonDependencies(filePath) {
  const deps = new Set();
  try {
    const content = fs.readFileSync(filePath, "utf8");
    const importMatches = content.matchAll(/^\s*import\s+([^\n#]+)/gm);
    for (const m of importMatches) {
      for (const part of m[1].split(",")) {
        const mod = part.trim().split(/\s+as\s+/)[0].trim();
        if (mod) deps.add(mod);
      }
    }
    const fromMatches = content.matchAll(/^\s*from\s+([a-zA-Z0-9_.]+)\s+import\b/gm);
    for (const m of fromMatches) {
      const mod = m[1].replace(/^\.+/, "");
      if (mod) deps.add(mod);
    }
  } catch {
    // Skip unreadable file.
  }
  return Array.from(deps);
}

export function extractJsDependencies(filePath) {
  const deps = new Set();
  try {
    const content = fs.readFileSync(filePath, "utf8");
    for (const m of content.matchAll(/import\s+(?:[\s\S]*?from\s+)?['"]([^'"]+)['"]/g)) {
      if (m[1]) deps.add(m[1]);
    }
    for (const m of content.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (m[1]) deps.add(m[1]);
    }
  } catch {
    // Skip unreadable file.
  }
  return Array.from(deps);
}

export function buildDependencyGraph(fileList, projectName = null) {
  fs.mkdirSync(paths.metadataDir, { recursive: true });
  const graph = { nodes: [], edges: [] };
  const dependencyMap = {};

  for (const filePath of fileList || []) {
    const ext = path.extname(filePath).toLowerCase();
    let deps = [];
    if (ext === ".py") {
      deps = extractPythonDependencies(filePath);
    } else if ([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"].includes(ext)) {
      deps = extractJsDependencies(filePath);
    }
    dependencyMap[filePath] = deps;
    graph.nodes.push(filePath);
  }

  // Index normalized file stems/paths once so edge matching runs in linear time.
  const stemLookup = new Map();
  const addStem = (token, filePath) => {
    if (token.length < 3) return;
    if (!stemLookup.has(token)) stemLookup.set(token, new Set());
    stemLookup.get(token).add(filePath);
  };

  const codeExts = new Set([".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"]);
  for (const filePath of fileList || []) {
    const norm = filePath.replace(/\\/g, "/").toLowerCase();
    const ext = path.posix.extname(norm);
    const base = path.posix.basename(norm);
    const stem = path.posix.basename(norm, ext);
    if (codeExts.has(ext)) {
      addStem(stem, filePath);
    }
    addStem(base, filePath);
    addStem(norm, filePath);
  }

  const seenEdges = new Set();
  for (const [source, imports] of Object.entries(dependencyMap)) {
    for (const rawTarget of imports) {
      const cleanTarget = String(rawTarget || "")
        .trim()
        .replace(/^\.+\//, "")
        .replace(/\\/g, "/")
        .toLowerCase();
      const parts = cleanTarget
        .replace(/\./g, "/")
        .split("/")
        .filter((p) => p.length >= 3);
      const keys = [cleanTarget, parts.length > 0 ? parts[parts.length - 1] : ""];
      for (const key of keys) {
        const matchedSet = stemLookup.get(key);
        if (!matchedSet) continue;
        for (const matched of matchedSet) {
          const edgeKey = `${source}-->${matched}`;
          if (matched !== source && !seenEdges.has(edgeKey)) {
            seenEdges.add(edgeKey);
            graph.edges.push({ source, target: matched });
          }
        }
      }
    }
  }

  const targetPath = getDependencyPath(projectName);
  fs.writeFileSync(targetPath, JSON.stringify(graph), "utf8");

  if (!projectName || projectName === "default" || projectName === "devsense-local") {
    fs.writeFileSync(getDependencyPath(null), JSON.stringify(graph), "utf8");
  }

  return graph;
}

export function loadDependencyMap(projectName = null) {
  if (projectName) {
    const projPath = getDependencyPath(projectName);
    if (fs.existsSync(projPath)) {
      try {
        return JSON.parse(fs.readFileSync(projPath, "utf8"));
      } catch {
        return {};
      }
    }
    if (!["default", "devsense-local", "local"].includes(projectName)) {
      return {};
    }
  }
  const defaultPath = getDependencyPath(null);
  if (fs.existsSync(defaultPath)) {
    try {
      return JSON.parse(fs.readFileSync(defaultPath, "utf8"));
    } catch {
      return {};
    }
  }
  return {};
}

export function calculateImpactScore(targetFile, graph) {
  let depMap = {};
  if (graph && typeof graph === "object" && Array.isArray(graph.nodes) && Array.isArray(graph.edges)) {
    for (const node of graph.nodes) depMap[node] = [];
    for (const edge of graph.edges) {
      if (edge.source in depMap) {
        depMap[edge.source].push(edge.target);
      }
    }
  } else {
    depMap = graph || {};
  }

  const normTarget = String(targetFile || "").replace(/\\/g, "/");
  const directSet = new Set();
  for (const [filePath, imports] of Object.entries(depMap)) {
    for (const imp of imports || []) {
      const normImp = String(imp || "").replace(/\\/g, "/");
      if (normImp.includes(normTarget) || normImp.includes(path.posix.basename(normTarget))) {
        directSet.add(filePath);
        break;
      }
    }
  }

  const indirectSet = new Set();
  for (const dirFile of directSet) {
    const normDir = dirFile.replace(/\\/g, "/");
    for (const [otherFile, imports] of Object.entries(depMap)) {
      if (directSet.has(otherFile)) continue;
      for (const imp of imports || []) {
        const normImp = String(imp || "").replace(/\\/g, "/");
        if (normImp.includes(normDir) || normImp.includes(path.posix.basename(normDir))) {
          indirectSet.add(otherFile);
          break;
        }
      }
    }
  }

  const direct = Array.from(directSet);
  const indirect = Array.from(indirectSet);
  const score = direct.length + indirect.length;
  let risk = "none";
  if (score >= 6) risk = "high";
  else if (score >= 3) risk = "medium";
  else if (score > 0) risk = "low";

  return { direct, indirect, score, risk };
}
