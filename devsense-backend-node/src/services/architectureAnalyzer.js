import path from "node:path";
import fs from "node:fs";

const EXT_MAP = {
  ".py": "Python",
  ".js": "JavaScript",
  ".jsx": "React JSX",
  ".ts": "TypeScript",
  ".tsx": "React TSX",
  ".html": "HTML",
  ".css": "CSS",
  ".java": "Java",
  ".go": "Go",
  ".rs": "Rust",
  ".rb": "Ruby",
  ".php": "PHP",
  ".cpp": "C++",
  ".c": "C",
  ".md": "Markdown",
  ".json": "JSON",
};

const ENTRY_NAMES = new Set([
  "main.py",
  "app.py",
  "server.py",
  "run.py",
  "index.js",
  "server.js",
  "app.js",
  "main.jsx",
  "main.tsx",
  "app.jsx",
  "app.tsx",
  "index.tsx",
  "main.java",
  "package.json",
  "readme.md",
]);

export function detectLanguages(fileList) {
  const counter = {};
  for (const file of fileList || []) {
    const ext = path.extname(String(file).toLowerCase());
    if (EXT_MAP[ext]) {
      counter[EXT_MAP[ext]] = (counter[EXT_MAP[ext]] || 0) + 1;
    }
  }
  return counter;
}

export function detectEntryPoints(fileList) {
  const entryPoints = [];
  for (const file of fileList || []) {
    const base = path.basename(String(file)).toLowerCase();
    if (ENTRY_NAMES.has(base)) {
      entryPoints.push(file);
    }
  }
  return entryPoints.slice(0, 12);
}

export function detectLargestFiles(fileList, topN = 5) {
  const sizes = [];
  for (const file of fileList || []) {
    try {
      const stat = fs.statSync(file);
      sizes.push([file, stat.size]);
    } catch {
      // Skip unreadable file.
    }
  }
  sizes.sort((a, b) => b[1] - a[1]);
  return sizes.slice(0, topN).map(([file]) => file);
}
