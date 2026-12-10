import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as cheerio from "cheerio";

export const ALLOWED_EXTENSIONS = new Set([
  ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
  ".html", ".htm", ".css", ".java", ".md", ".json",
  ".yml", ".yaml", ".go", ".rb", ".php", ".c", ".cpp",
  ".h", ".cs", ".swift", ".kt", ".rs",
]);

export const SKIP_DIRS = new Set([
  "node_modules", ".git", "build", "dist", "__pycache__",
  "venv", ".venv", ".next", ".pytest_cache", "data",
  "coverage", ".turbo", ".expo", ".vercel", "out",
  "target", "vendor", "bin", "obj", ".cache", "tmp",
]);

export const SKIP_FILES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "poetry.lock",
  "pipfile.lock",
  "composer.lock",
  "tsconfig.tsbuildinfo",
]);

export const SKIP_SUFFIXES = [".min.js", ".min.css", ".bundle.js", ".chunk.js", ".map", ".d.ts"];

export function classifyFileCategory(relPath) {
  const lower = String(relPath || "").replace(/\\/g, "/").toLowerCase();
  if (["debug", "error", "log"].some((k) => lower.includes(k))) return "debugging";
  if (["dependenc", "package.json", "requirements.txt"].some((k) => lower.includes(k))) return "dependencies";
  if (["embedding", "vector", "query", "chunk", "ingest", "local_ml", "localml", "extractor", "llm"].some((k) => lower.includes(k))) return "ml_rag";
  if (["architecture", "readme"].some((k) => lower.includes(k))) return "architecture";
  if ([".env", "config", "vite.config", "tailwind", "postcss", "eslint"].some((k) => lower.includes(k))) return "setup_config";
  if (["devsense-frontend", "pages/", "components/", ".html", ".jsx", ".tsx", ".css"].some((k) => lower.includes(k))) return "frontend_ui";
  if (["main.py", "server.js", "app.js", "api.js", "routes/", "app/"].some((k) => lower.includes(k))) return "backend_api";
  return "architecture";
}

export function detectSourceType(relPath) {
  const lower = String(relPath || "").replace(/\\/g, "/").toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm") || lower.includes("/pages/")) return "webpage";
  if (lower.includes("/components/") || lower.endsWith(".jsx") || lower.endsWith(".tsx") || lower.endsWith(".css")) return "frontend_component";
  if (lower.endsWith(".md")) return "documentation";
  if (["local_ml", "localml", "extractor", "embeddings", "vector", "query", "ingestion", "llm"].some((k) => lower.includes(k))) return "ml_module";
  if (lower.endsWith(".py") || lower.endsWith("api.js") || lower.includes("/routes/") || lower.endsWith("server.js")) return "backend_api";
  return "config";
}

export function extractHtmlWebpage(htmlContent, sourceLabel) {
  const $ = cheerio.load(String(htmlContent || ""));
  $("script, style, noscript, svg").remove();

  const title = $("title").first().text().trim() || sourceLabel;
  const headings = [];
  $("h1, h2, h3, h4").each((_, el) => {
    const t = $(el).text().replace(/\s+/g, " ").trim();
    if (t) headings.push(t);
  });

  const controls = [];
  $("a, button, input, textarea, select, label").each((_, el) => {
    const $el = $(el);
    const label = (
      $el.text().replace(/\s+/g, " ").trim() ||
      $el.attr("placeholder") ||
      $el.attr("aria-label") ||
      $el.attr("name") ||
      ""
    ).trim();
    if (label) {
      controls.push(`${el.tagName.toLowerCase()}:${label}`);
    }
  });

  const visibleText = $("body").text().replace(/\s+/g, " ").trim() || $.root().text().replace(/\s+/g, " ").trim();
  const lines = [`Webpage Title: ${title}`, `Source: ${sourceLabel}`];
  if (headings.length > 0) {
    lines.push("Headings: " + Array.from(new Set(headings)).slice(0, 20).join(" | "));
  }
  if (controls.length > 0) {
    lines.push("UI Controls: " + Array.from(new Set(controls)).slice(0, 25).join(" | "));
  }
  if (visibleText) {
    lines.push("Page Text: " + visibleText.slice(0, 3000));
  }

  return { title, summary: lines.join("\n") };
}

export function extractJsxWebpageSummary(content, relPath) {
  const imports = Array.from(content.matchAll(/import\s+(.+?)\s+from\s+['"](.+?)['"]/g)).map((m) => m[2]);
  const routes = Array.from(content.matchAll(/<Route\s+[^>]*path=['"]([^'"]+)['"][^>]*>/g)).map((m) => m[1]);
  const placeholders = Array.from(content.matchAll(/placeholder=['"]([^'"]+)['"]/g)).map((m) => m[1]);
  const labels = Array.from(content.matchAll(/label:\s*['"]([^'"]+)['"]/g)).map((m) => m[1]);
  const titles = Array.from(content.matchAll(/title:\s*['"]([^'"]+)['"]/g)).map((m) => m[1]);
  const descriptions = Array.from(content.matchAll(/description:\s*['"]([^'"]+)['"]/g)).map((m) => m[1]);

  const cleanFragments = [];
  for (const m of content.matchAll(/>([^<>{}\n]{2,140})</g)) {
    const cleaned = m[1].replace(/\s+/g, " ").trim();
    if (cleaned && !cleaned.startsWith("//") && !cleaned.startsWith("/*") && !cleaned.startsWith("{") && !cleaned.startsWith("}")) {
      cleanFragments.push(cleaned);
    }
  }

  const handlers = [
    ...Array.from(content.matchAll(/(?:const|function)\s+([a-zA-Z0-9_]+)\s*=\s*(?:async\s*)?\(/g)).map((m) => m[1]),
    ...Array.from(content.matchAll(/function\s+([a-zA-Z0-9_]+)\s*\(/g)).map((m) => m[1]),
  ];

  const lines = [`Frontend Webpage/Component Summary for ${relPath}:`];
  if (routes.length) lines.push("Routes: " + Array.from(new Set(routes)).join(", "));
  if (imports.length) lines.push("Imports: " + Array.from(new Set(imports)).slice(0, 15).join(", "));
  if (handlers.length) lines.push("Functions/Components: " + Array.from(new Set(handlers)).slice(0, 20).join(", "));
  const uiLabels = Array.from(new Set([...labels, ...titles])).slice(0, 20);
  if (uiLabels.length) lines.push("UI Sections/Labels: " + uiLabels.join(" | "));
  if (descriptions.length) lines.push("Descriptions: " + Array.from(new Set(descriptions)).slice(0, 10).join(" | "));
  if (placeholders.length) lines.push("Input Placeholders: " + Array.from(new Set(placeholders)).slice(0, 15).join(" | "));
  if (cleanFragments.length) lines.push("Visible UI Text: " + Array.from(new Set(cleanFragments)).slice(0, 40).join(" | "));

  return lines.join("\n");
}

export function extractBackendSummary(content, relPath) {
  const isPython = relPath.toLowerCase().endsWith(".py");
  const lines = [`${isPython ? "Python" : "JavaScript/Node"} Module Summary for ${relPath}:`];
  const endpoints = [];
  const symbols = [];

  if (isPython) {
    for (const m of content.matchAll(/@\w+\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"][\s\S]{0,120}?\n(?:async\s+)?def\s+([a-zA-Z0-9_]+)/gi)) {
      endpoints.push(`${m[1].toUpperCase()} ${m[2]} -> ${m[3]}()`);
    }
    for (const m of content.matchAll(/^(?:async\s+)?def\s+([a-zA-Z0-9_]+)/gm)) {
      symbols.push(`${m[1]}()`);
    }
    for (const m of content.matchAll(/^class\s+([a-zA-Z0-9_]+)/gm)) {
      symbols.push(`class ${m[1]}`);
    }
  } else {
    for (const m of content.matchAll(/(?:app|router)\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]/gi)) {
      endpoints.push(`${m[1].toUpperCase()} ${m[2]}`);
    }
    for (const m of content.matchAll(/(?:export\s+)?(?:async\s+)?function\s+([a-zA-Z0-9_]+)\s*\(/g)) {
      symbols.push(`${m[1]}()`);
    }
    for (const m of content.matchAll(/(?:export\s+)?class\s+([a-zA-Z0-9_]+)/g)) {
      symbols.push(`class ${m[1]}`);
    }
  }

  if (endpoints.length) lines.push("API Endpoints: " + Array.from(new Set(endpoints)).slice(0, 30).join(" | "));
  if (symbols.length) lines.push("Defined Symbols: " + Array.from(new Set(symbols)).slice(0, 25).join(" | "));
  return lines.join("\n");
}

export function chunkFileWithMetadata(
  filePath,
  baseDir,
  {
    linesPerChunk = 85,
    overlapLines = 10,
    maxFileSizeKb = 500,
    maxChunksPerFile = 12,
  } = {}
) {
  let rawText = "";
  try {
    const fnameLower = path.basename(filePath).toLowerCase();
    if (SKIP_SUFFIXES.some((sfx) => fnameLower.endsWith(sfx))) return [];
    const stat = fs.statSync(filePath);
    const sizeKb = stat.size / 1024;
    if (sizeKb > maxFileSizeKb) return [];
    if (fnameLower.endsWith(".json") && !["package.json", "manifest.json"].includes(fnameLower) && sizeKb > 25) {
      return [];
    }
    rawText = fs.readFileSync(filePath, "utf8");
  } catch {
    return [];
  }

  if (!rawText.trim()) return [];

  const relPath = path.relative(baseDir, filePath).replace(/\\/g, "/");
  const sourceType = detectSourceType(relPath);
  const category = classifyFileCategory(relPath);
  const lines = rawText.split(/\r?\n/);

  const lower = relPath.toLowerCase();
  if (lines.length <= 5 && rawText.length > 8000 && (lower.endsWith(".js") || lower.endsWith(".css"))) {
    return [];
  }

  const chunks = [];
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    const parsed = extractHtmlWebpage(rawText, relPath);
    chunks.push({
      id: crypto.randomUUID(),
      file: relPath,
      file_path: relPath,
      start_line: 1,
      end_line: lines.length,
      source_type: "webpage",
      category,
      content: parsed.summary,
    });
  } else if (lower.endsWith(".jsx") || lower.endsWith(".tsx")) {
    chunks.push({
      id: crypto.randomUUID(),
      file: relPath,
      file_path: relPath,
      start_line: 1,
      end_line: lines.length,
      source_type: sourceType,
      category,
      content: extractJsxWebpageSummary(rawText, relPath),
    });
  } else if (lower.endsWith(".py") || lower.endsWith(".js") || lower.endsWith(".ts") || lower.endsWith(".mjs")) {
    chunks.push({
      id: crypto.randomUUID(),
      file: relPath,
      file_path: relPath,
      start_line: 1,
      end_line: lines.length,
      source_type: sourceType,
      category,
      content: extractBackendSummary(rawText, relPath),
    });
  }

  const step = Math.max(1, linesPerChunk - overlapLines);
  let windowCount = 0;
  for (let startIdx = 0; startIdx < lines.length; startIdx += step) {
    if (windowCount >= maxChunksPerFile) break;
    const endIdx = Math.min(startIdx + linesPerChunk, lines.length);
    const snippet = lines.slice(startIdx, endIdx).join("\n").trim();
    if (snippet) {
      chunks.push({
        id: crypto.randomUUID(),
        file: relPath,
        file_path: relPath,
        start_line: startIdx + 1,
        end_line: endIdx,
        source_type: sourceType,
        category,
        content: snippet,
      });
      windowCount += 1;
    }
    if (endIdx >= lines.length) break;
  }

  return chunks;
}

function isPrivateOrLocalHost(hostname) {
  const host = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::" ||
    host.startsWith("fe80:") ||
    host.startsWith("fc") ||
    host.startsWith("fd")
  ) {
    return true;
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, aStr, bStr] = ipv4Match;
    const a = Number(aStr);
    const b = Number(bStr);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function isSafeHttpUrl(urlStr, { allowLocalhost = false } = {}) {
  try {
    const parsed = new URL(String(urlStr || "").trim());
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    if (parsed.username || parsed.password) return false;
    if (!allowLocalhost && isPrivateOrLocalHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export async function crawlLocalWebpageUrl(
  targetUrl,
  maxPages = 10,
  timeoutMs = 8000,
  { allowLocalhost = true } = {}
) {
  const visited = new Set();
  if (!isSafeHttpUrl(targetUrl, { allowLocalhost })) {
    return [];
  }
  const queue = [targetUrl];
  let parsedRoot;
  try {
    parsedRoot = new URL(targetUrl);
  } catch {
    return [];
  }

  const chunks = [];
  while (queue.length > 0 && visited.size < maxPages) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    if (!isSafeHttpUrl(current, { allowLocalhost })) continue;
    visited.add(current);

    let htmlText = "";
    try {
      const resp = await fetch(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get("location");
        if (loc) {
          const redirected = new URL(loc, current);
          redirected.hash = "";
          if (
            redirected.host === parsedRoot.host &&
            isSafeHttpUrl(redirected.toString(), { allowLocalhost }) &&
            !visited.has(redirected.toString())
          ) {
            queue.push(redirected.toString());
          }
        }
        continue;
      }
      const ct = resp.headers.get("content-type") || "";
      const contentLen = Number.parseInt(resp.headers.get("content-length") || "0", 10);
      if (!resp.ok || !ct.includes("text/html") || contentLen > 2 * 1024 * 1024) continue;
      htmlText = (await resp.text()).slice(0, 2 * 1024 * 1024);
    } catch {
      continue;
    }

    const extracted = extractHtmlWebpage(htmlText, current);
    chunks.push({
      id: crypto.randomUUID(),
      file: current,
      file_path: current,
      start_line: 1,
      end_line: Math.max(1, htmlText.split(/\r?\n/).length),
      source_type: "webpage",
      category: "frontend_ui",
      content: extracted.summary,
    });

    const $ = cheerio.load(htmlText);
    $("a[href]").each((_, el) => {
      try {
        const href = $(el).attr("href");
        if (!href) return;
        const abs = new URL(href, current);
        abs.hash = "";
        const absStr = abs.toString();
        if (
          abs.host === parsedRoot.host &&
          isSafeHttpUrl(absStr, { allowLocalhost }) &&
          !visited.has(absStr)
        ) {
          queue.push(absStr);
        }
      } catch {
        // Ignore invalid links.
      }
    });
  }

  return chunks;
}

export function extractDirectoryCorpus(
  targetDirs,
  { baseDir = null, maxChunks = 10000, maxFileSizeKb = 500 } = {}
) {
  const validDirs = (targetDirs || []).filter((d) => d && fs.existsSync(d));
  if (validDirs.length === 0) {
    return { chunks: [], files: [], file_count: 0, chunk_count: 0 };
  }

  const rootBase = baseDir || validDirs[0];
  const allChunks = [];
  const filePaths = [];

  const walk = (dir) => {
    if (allChunks.length >= maxChunks) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }

    const subDirs = [];
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) {
          subDirs.push(fullPath);
        }
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (SKIP_FILES.has(lower)) continue;
        const ext = path.extname(lower);
        if (!ALLOWED_EXTENSIONS.has(ext) && !["dockerfile", "makefile", ".gitignore", ".env.example"].includes(lower)) {
          continue;
        }
        const fileChunks = chunkFileWithMetadata(fullPath, rootBase, { maxFileSizeKb });
        if (fileChunks.length > 0) {
          filePaths.push(fullPath);
          for (const ch of fileChunks) {
            if (allChunks.length >= maxChunks) break;
            allChunks.push(ch);
          }
        }
        if (allChunks.length >= maxChunks) break;
      }
    }

    for (const sub of subDirs) {
      if (allChunks.length >= maxChunks) break;
      walk(sub);
    }
  };

  for (const target of validDirs) {
    if (allChunks.length >= maxChunks) break;
    const stat = fs.statSync(target);
    if (stat.isFile()) {
      const fileChunks = chunkFileWithMetadata(target, rootBase, { maxFileSizeKb });
      if (fileChunks.length > 0) {
        filePaths.push(target);
        for (const ch of fileChunks) {
          if (allChunks.length >= maxChunks) break;
          allChunks.push(ch);
        }
      }
    } else if (stat.isDirectory()) {
      walk(target);
    }
  }

  return {
    chunks: allChunks,
    files: filePaths,
    file_count: filePaths.length,
    chunk_count: allChunks.length,
  };
}
