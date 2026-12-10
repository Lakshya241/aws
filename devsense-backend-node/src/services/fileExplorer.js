import fs from "node:fs";
import path from "node:path";
import { getConfig } from "../config.js";
import { resolveProjectRoots } from "../utils/projectScope.js";
import { buildDependencyGraph, calculateImpactScore, loadDependencyMap } from "./dependencyAnalyzer.js";
import { detectLanguages } from "./architectureAnalyzer.js";
import { classifyFileCategory, detectSourceType, SKIP_DIRS, SKIP_FILES, SKIP_SUFFIXES } from "./extractor.js";
import { VectorStore } from "./vectorStore.js";

function collectAllProjectFiles(roots) {
  const results = [];
  const ignoreDirs = new Set([...SKIP_DIRS, ".git", "node_modules", "__pycache__", "dist", "build"]);

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const walk = (dir) => {
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (!ignoreDirs.has(entry.name) && !entry.name.startsWith(".")) {
            walk(path.join(dir, entry.name));
          }
        } else if (entry.isFile()) {
          const lower = entry.name.toLowerCase();
          if (SKIP_FILES.has(lower) || SKIP_SUFFIXES.some((s) => lower.endsWith(s))) {
            continue;
          }
          results.push({ fullPath: path.join(dir, entry.name), rootDir: root });
        }
      }
    };
    walk(root);
  }
  return results;
}

export function readProjectFileContent({
  storageProject,
  relPath,
  allowLocalWorkspace = false,
}) {
  const roots = resolveProjectRoots(storageProject, allowLocalWorkspace);
  if (roots.length === 0) {
    return { found: false, error: "Project files not found on disk. Please ingest a repository first." };
  }

  const normalizedReq = String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalizedReq || normalizedReq.includes("..")) {
    return { found: false, error: "Invalid file path." };
  }

  let matchedFull = null;
  let matchedRoot = null;
  for (const root of roots) {
    const baseResolved = path.resolve(root);
    const candidate = path.resolve(baseResolved, normalizedReq);
    if (
      (candidate.startsWith(baseResolved + path.sep) || candidate === baseResolved) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      matchedFull = candidate;
      matchedRoot = baseResolved;
      break;
    }
    // Also support prefixed workspace root names like "devsense-frontend/src/App.jsx".
    const rootName = path.basename(baseResolved);
    if (normalizedReq.startsWith(`${rootName}/`)) {
      const subCandidate = path.resolve(baseResolved, normalizedReq.slice(rootName.length + 1));
      if (
        subCandidate.startsWith(baseResolved + path.sep) &&
        fs.existsSync(subCandidate) &&
        fs.statSync(subCandidate).isFile()
      ) {
        matchedFull = subCandidate;
        matchedRoot = baseResolved;
        break;
      }
    }
  }

  if (!matchedFull) {
    return { found: false, error: `File '${normalizedReq}' not found in project.` };
  }

  const stat = fs.statSync(matchedFull);
  if (stat.size > 512 * 1024) {
    return { found: false, error: "File exceeds 512 KB preview limit." };
  }

  const content = fs.readFileSync(matchedFull, "utf8");
  const lines = content.split(/\r?\n/);
  const ext = path.extname(matchedFull).toLowerCase();
  const langs = detectLanguages([matchedFull]);
  const language = Object.keys(langs)[0] || ext.replace(".", "").toUpperCase() || "Text";

  const graph = loadDependencyMap(storageProject);
  const impact = calculateImpactScore(normalizedReq, graph || {});

  return {
    found: true,
    path: path.relative(matchedRoot, matchedFull).replace(/\\/g, "/"),
    full_path: matchedFull,
    language,
    line_count: lines.length,
    size_bytes: stat.size,
    content,
    impact,
  };
}

export function buildRichFileGraph({
  storageProject,
  displayProject,
  allowLocalWorkspace = false,
}) {
  const cfg = getConfig();
  const roots = resolveProjectRoots(storageProject, allowLocalWorkspace);

  // Gather files either from filesystem or vector metadata fallback.
  const collected = collectAllProjectFiles(roots).slice(0, 350);
  const fullToRel = new Map();
  const fileMetaByRel = new Map();

  for (const item of collected) {
    const rel =
      roots.length === 1
        ? path.relative(item.rootDir, item.fullPath).replace(/\\/g, "/")
        : `${path.basename(item.rootDir)}/${path.relative(item.rootDir, item.fullPath).replace(/\\/g, "/")}`;
    fullToRel.set(item.fullPath, rel);
    let sizeBytes = 0;
    let lines = 15;
    try {
      const stat = fs.statSync(item.fullPath);
      sizeBytes = stat.size;
      if (sizeBytes <= 250 * 1024) {
        lines = Math.max(1, fs.readFileSync(item.fullPath, "utf8").split(/\r?\n/).length);
      } else {
        lines = Math.min(800, Math.round(sizeBytes / 40));
      }
    } catch {
      // Keep default.
    }
    fileMetaByRel.set(rel, { sizeBytes, lines });
  }

  let rawGraph = storageProject ? loadDependencyMap(storageProject) : null;
  if ((!rawGraph || !rawGraph.nodes || rawGraph.nodes.length === 0) && collected.length > 0) {
    rawGraph = buildDependencyGraph(
      collected.map((c) => c.fullPath),
      storageProject
    );
  }

  if ((!rawGraph || !rawGraph.nodes || rawGraph.nodes.length === 0) && storageProject) {
    const vs = new VectorStore(storageProject, cfg.embedDim);
    vs.load();
    const files = Array.from(new Set(vs.metadata.map((c) => c.file_path || c.file).filter(Boolean)));
    if (files.length > 0) {
      rawGraph = buildDependencyGraph(files, storageProject);
    }
  }

  const graphNodes = rawGraph?.nodes || [];
  const graphEdges = rawGraph?.edges || [];

  const toRel = (p) => {
    if (fullToRel.has(p)) return fullToRel.get(p);
    const norm = String(p || "").replace(/\\/g, "/");
    for (const r of roots) {
      const rNorm = path.resolve(r).replace(/\\/g, "/");
      if (norm.startsWith(rNorm + "/")) {
        return norm.slice(rNorm.length + 1);
      }
    }
    return norm;
  };

  // Build adjacency counts over normalized relative paths.
  const incomingCount = new Map();
  const outgoingCount = new Map();
  const relEdges = [];
  const edgeDedup = new Set();

  for (const edge of graphEdges) {
    const src = toRel(edge.source);
    const tgt = toRel(edge.target);
    if (!src || !tgt || src === tgt) continue;
    const key = `${src}=>${tgt}`;
    if (edgeDedup.has(key)) continue;
    edgeDedup.add(key);
    relEdges.push({ source: src, target: tgt });
    outgoingCount.set(src, (outgoingCount.get(src) || 0) + 1);
    incomingCount.set(tgt, (incomingCount.get(tgt) || 0) + 1);
  }

  const seenRels = new Set();
  const nodes = [];
  const candidates = graphNodes.length > 0 ? graphNodes : collected.map((c) => c.fullPath);

  for (const rawPath of candidates.slice(0, 260)) {
    const rel = toRel(rawPath);
    if (!rel || seenRels.has(rel)) continue;
    seenRels.add(rel);

    const ext = path.posix.extname(rel).toLowerCase();
    const langs = detectLanguages([rel]);
    const language = Object.keys(langs)[0] || ext.replace(".", "").toUpperCase() || "Other";
    const folder = path.posix.dirname(rel) === "." ? "root" : path.posix.dirname(rel);
    const topDistrict = folder.split("/")[0] || "root";

    const meta = fileMetaByRel.get(rel) || { sizeBytes: 1200, lines: 45 };
    const { score, risk, direct, indirect } = calculateImpactScore(rel, {
      nodes: Array.from(seenRels),
      edges: relEdges,
    });
    const inDeg = incomingCount.get(rel) || 0;
    const effScore = Math.max(score, inDeg);
    const effRisk = effScore >= 6 ? "high" : effScore >= 3 ? "medium" : effScore > 0 ? "low" : risk;

    nodes.push({
      id: rel,
      name: path.posix.basename(rel),
      folder,
      district: topDistrict,
      language,
      category: classifyFileCategory(rel),
      source_type: detectSourceType(rel),
      lines: meta.lines,
      size_bytes: meta.sizeBytes,
      imports_count: outgoingCount.get(rel) || 0,
      dependents_count: inDeg,
      impact_score: effScore,
      risk_level: effRisk,
      direct_count: direct.length,
      indirect_count: indirect.length,
    });
  }

  const districts = Array.from(new Set(nodes.map((n) => n.district))).sort();
  return {
    project_name: displayProject,
    nodes,
    edges: relEdges.filter((e) => seenRels.has(e.source) && seenRels.has(e.target)),
    districts,
    stats: {
      total_files: nodes.length,
      total_edges: relEdges.length,
      high_risk_files: nodes.filter((n) => n.risk_level === "high" || n.risk_level === "medium").length,
      languages: detectLanguages(nodes.map((n) => n.id)),
    },
  };
}
