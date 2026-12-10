import fs from "node:fs";
import path from "node:path";
import { getConfig, paths } from "../config.js";
import { detectEntryPoints, detectLanguages } from "./architectureAnalyzer.js";
import { generateResponse } from "./llmService.js";

export function archCachePath(storageProject) {
  return path.join(paths.metadataDir, `${storageProject}_arch.json`);
}

export function readCachedArchitecture(storageProject) {
  const filePath = archCachePath(storageProject);
  if (!fs.existsSync(filePath)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const text = String(data.architecture_overview || "").trim();
    if (text && !text.includes("Local model error") && !text.includes("unsupported scalarType")) {
      return text;
    }
  } catch {
    // Ignore corrupt cache.
  }
  return null;
}

export function writeCachedArchitecture(storageProject, overview) {
  const text = String(overview || "").trim();
  if (!text || text.includes("Local model error") || text.includes("unsupported scalarType")) {
    return;
  }
  try {
    fs.mkdirSync(paths.metadataDir, { recursive: true });
    fs.writeFileSync(
      archCachePath(storageProject),
      JSON.stringify({ architecture_overview: text, cached_at: new Date().toISOString() }),
      "utf8"
    );
  } catch {
    // Non-fatal cache write failure.
  }
}

export function invalidateCachedArchitecture(storageProject) {
  const filePath = archCachePath(storageProject);
  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch {
      // Ignore deletion errors.
    }
  }
}

export async function generateArchitectureText({
  displayProject,
  vectorStore,
  geminiApiKey = null,
}) {
  const metadata = vectorStore?.metadata || [];
  const cardPrefixes = [
    "Frontend Webpage/Component Summary",
    "Frontend Component Card",
    "Endpoint Card",
    "Symbol Card",
    "Python Module Summary",
    "JavaScript/Node Module Summary",
  ];
  const summaryChunks = metadata.filter((c) => {
    const head = String(c.content || "").slice(0, 100);
    return cardPrefixes.some((p) => head.startsWith(p));
  });

  let sampleChunks;
  if (summaryChunks.length > 0) {
    sampleChunks = summaryChunks.slice(0, 8);
  } else {
    const priorityNames = new Set([
      "readme.md",
      "package.json",
      "requirements.txt",
      "main.py",
      "app.py",
      "server.js",
      "index.js",
      "app.jsx",
      "app.tsx",
      "main.java",
    ]);
    const prioritized = [];
    const others = [];
    const seen = new Set();
    for (const chunk of metadata) {
      const rel = String(chunk.file_path || chunk.file || "").replace(/\\/g, "/").toLowerCase();
      const base = path.posix.basename(rel);
      if (priorityNames.has(base) && !seen.has(rel)) {
        prioritized.push(chunk);
        seen.add(rel);
      } else if (base !== ".gitignore" && base !== ".env.example") {
        others.push(chunk);
      }
    }
    const step = others.length ? Math.max(1, Math.floor(others.length / Math.max(1, 8 - prioritized.length))) : 1;
    const spread = [];
    for (let i = 0; i < others.length; i += step) {
      spread.push(others[i]);
    }
    sampleChunks = [...prioritized, ...spread].slice(0, 8);
    if (sampleChunks.length === 0) sampleChunks = metadata.slice(0, 8);
  }

  const fileList = Array.from(
    new Set(metadata.map((c) => c.file_path || c.file).filter(Boolean))
  ).sort();
  const langs = detectLanguages(fileList);
  const entryPoints = detectEntryPoints(fileList);

  const prompt =
    `Generate a clear, well-structured architecture overview for project '${displayProject}'.\n` +
    `Detected languages: ${JSON.stringify(langs)}\n` +
    `Detected entry points: ${JSON.stringify(entryPoints)}\n` +
    `Sample files: ${fileList.slice(0, 15).join(", ")}\n\n` +
    "Use short sections (Overview, Core Components, Data Flow) based strictly on ONLY the code below. " +
    "Do NOT mention features or ML components unless they actually appear in the snippets:\n\n" +
    sampleChunks.map((c) => String(c.content || "").slice(0, 600)).join("\n---\n");

  const cfg = getConfig();
  return generateResponse({
    prompt,
    retrievedChunks: sampleChunks,
    apiKey: cfg.llmProvider === "gemini" ? geminiApiKey : null,
  });
}
