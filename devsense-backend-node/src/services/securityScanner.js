import fs from "node:fs";
import path from "node:path";
import { resolveProjectRoots } from "../utils/projectScope.js";
import { buildRichFileGraph } from "./fileExplorer.js";
import { ALLOWED_EXTENSIONS, SKIP_DIRS, SKIP_FILES, SKIP_SUFFIXES } from "./extractor.js";

const SECRET_RULES = [
  {
    id: "aws_access_key",
    title: "Possible AWS Access Key",
    severity: "critical",
    regex: /\bAKIA[0-9A-Z]{16}\b/,
    remediation: "Move AWS credentials to environment variables / AWS Secrets Manager and rotate the exposed key.",
  },
  {
    id: "github_pat",
    title: "Exposed GitHub Personal/OAuth Token",
    severity: "critical",
    regex: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9_]{20,}\b/,
    remediation: "Revoke the GitHub token immediately and inject via OAuth or encrypted secrets.",
  },
  {
    id: "google_api_key",
    title: "Hardcoded Google / Gemini API Key",
    severity: "high",
    regex: /\bAIza[0-9A-Za-z_-]{20,}\b/,
    remediation: "Store API keys in server-side `.env` or secret vaults; never commit them in source code.",
  },
  {
    id: "private_key",
    title: "Embedded Private Key Material",
    severity: "critical",
    regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    remediation: "Remove PEM key material from source control and mount keys at runtime.",
  },
];

const VULN_RULES = [
  {
    id: "eval_exec",
    title: "Dynamic Code Execution (`eval` / `new Function`)",
    severity: "high",
    regex: /(?:^|[^.$\w])eval\s*\(|(?:window|global|globalThis)\s*\.\s*eval\s*\(|\bnew\s+Function\s*\(/,
    remediation: "Replace dynamic code evaluation with structured parsers or explicit dispatch maps.",
  },
  {
    id: "shell_exec",
    title: "Shell Execution Sink (`exec` / `shell=True`)",
    severity: "high",
    regex: /(?:child_process\..*?exec\s*\(|subprocess\.[a-zA-Z_]+\([^)]*shell\s*=\s*True)/,
    remediation: "Prefer `execFile` / argument arrays instead of shell interpolation to prevent command injection.",
  },
  {
    id: "xss_dom",
    title: "Potential Unsanitized HTML Injection (`dangerouslySetInnerHTML` / `innerHTML`)",
    severity: "medium",
    regex: /(?:dangerouslySetInnerHTML|\.innerHTML\s*=)/,
    remediation: "Sanitize HTML content with DOMPurify or render safe JSX components.",
  },
  {
    id: "pickle_load",
    title: "Unsafe Deserialization (`pickle.load` / `yaml.load`)",
    severity: "medium",
    regex: /\b(?:pickle\.loads?\(|yaml\.load\()/,
    remediation: "Use `json.loads` or `yaml.safe_load` when parsing untrusted payloads.",
  },
  {
    id: "wildcard_cors",
    title: "Permissive Wildcard CORS Policy",
    severity: "low",
    regex: /allow_origins\s*=\s*\[[^\]]*["']\*["']/,
    remediation: "Restrict CORS origins in production to trusted frontend hostnames.",
  },
];

function walkFiles(rootDir, maxFiles = 300) {
  const collected = [];
  const walk = (dir) => {
    if (collected.length >= maxFiles) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (collected.length >= maxFiles) return;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) walk(fullPath);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (SKIP_FILES.has(lower)) continue;
        if (SKIP_SUFFIXES.some((s) => lower.endsWith(s))) continue;
        if (ALLOWED_EXTENSIONS.has(path.extname(lower))) {
          collected.push({ fullPath, relPath: path.relative(rootDir, fullPath).replace(/\\/g, "/") });
        }
      }
    }
  };
  walk(rootDir);
  return collected;
}

export function runSecurityAndHealthAudit({
  storageProject,
  displayProject,
  allowLocalWorkspace = false,
}) {
  const roots = resolveProjectRoots(storageProject, allowLocalWorkspace);
  if (roots.length === 0) {
    return {
      project_name: displayProject,
      score: 0,
      grade: "N/A",
      findings: [],
      summary: { critical: 0, high: 0, medium: 0, low: 0, circular_deps: 0, god_files: 0 },
      message: `No repository files found for '${displayProject}'. Ingest a repository first.`,
    };
  }

  const findings = [];
  let scannedFiles = 0;

  for (const root of roots) {
    const files = walkFiles(root, 260);
    for (const file of files) {
      if (file.relPath.toLowerCase().includes(".env.example") || file.relPath.toLowerCase().includes("securityscanner")) {
        continue;
      }
      let content = "";
      try {
        const stat = fs.statSync(file.fullPath);
        if (stat.size > 250 * 1024) continue;
        content = fs.readFileSync(file.fullPath, "utf8");
        scannedFiles += 1;
      } catch {
        continue;
      }

      const lines = content.split(/\r?\n/);
      const relLower = file.relPath.toLowerCase();
      const isTestFile =
        /(?:^|\/)(?:tests?|__tests__)\//.test(relLower) || /\.test\.[a-z]+$/.test(relLower);
      if (isTestFile) continue;

      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i];
        const trimmed = lineText.trim();
        if (!trimmed) continue;

        const isCommentOnly =
          trimmed.startsWith("//") ||
          trimmed.startsWith("#") ||
          trimmed.startsWith("/*") ||
          trimmed.startsWith("*");
        const rules = isCommentOnly ? SECRET_RULES : [...SECRET_RULES, ...VULN_RULES];
        for (const rule of rules) {
          if (rule.regex.test(lineText)) {
            findings.push({
              id: `${rule.id}-${file.relPath}-${i + 1}`,
              rule_id: rule.id,
              title: rule.title,
              severity: rule.severity,
              file: file.relPath,
              line: i + 1,
              snippet: lineText.trim().slice(0, 140),
              remediation: rule.remediation,
            });
            if (findings.length >= 60) break;
          }
        }
        if (findings.length >= 60) break;
      }
    }
  }

  // Structural debt metrics from graph (circular dependencies & high-blast-radius God files).
  const fileGraph = buildRichFileGraph({ storageProject, displayProject, allowLocalWorkspace });
  const adj = new Map();
  for (const e of fileGraph.edges) {
    if (!adj.has(e.source)) adj.set(e.source, new Set());
    adj.get(e.source).add(e.target);
  }
  const circularPairs = [];
  for (const [src, tgts] of adj.entries()) {
    for (const tgt of tgts) {
      if (src < tgt && adj.get(tgt)?.has(src)) {
        circularPairs.push([src, tgt]);
      }
    }
  }
  for (const [a, b] of circularPairs.slice(0, 8)) {
    findings.push({
      id: `circular-${a}-${b}`,
      rule_id: "circular_dependency",
      title: `Circular Import Between Modules`,
      severity: "low",
      file: a,
      line: 1,
      snippet: `${a} <-> ${b}`,
      remediation: "Extract shared types or helpers into a neutral utility module to break the cycle.",
    });
  }

  const godFiles = fileGraph.nodes.filter(
    (n) => !SKIP_FILES.has(String(n.name || "").toLowerCase()) && (n.impact_score >= 6 || n.lines >= 500)
  );
  for (const gf of godFiles.slice(0, 6)) {
    findings.push({
      id: `godfile-${gf.id}`,
      rule_id: "high_blast_radius",
      title: `High Blast-Radius / Large Module (${gf.lines} lines, impact ${gf.impact_score})`,
      severity: "low",
      file: gf.id,
      line: 1,
      snippet: `${gf.dependents_count} dependents / ${gf.imports_count} imports`,
      remediation: "Consider splitting responsibilities into focused smaller modules with clear interfaces.",
    });
  }

  const counts = {
    critical: findings.filter((f) => f.severity === "critical").length,
    high: findings.filter((f) => f.severity === "high").length,
    medium: findings.filter((f) => f.severity === "medium").length,
    low: findings.filter((f) => f.severity === "low").length,
    circular_deps: circularPairs.length,
    god_files: godFiles.length,
  };

  let penalty =
    counts.critical * 22 +
    counts.high * 12 +
    counts.medium * 6 +
    counts.low * 2;
  const score = Math.max(15, Math.min(100, 100 - Math.min(85, penalty)));
  let grade = "A";
  if (score < 50) grade = "F";
  else if (score < 65) grade = "D";
  else if (score < 78) grade = "C";
  else if (score < 90) grade = "B";

  const markdownLines = [
    `# DevSense Security & Architecture Health Audit — ${displayProject}`,
    `**Grade:** ${grade} (${score}/100) | **Files Scanned:** ${scannedFiles}`,
    "",
    `- Critical: ${counts.critical} | High: ${counts.high} | Medium: ${counts.medium} | Low/Tech Debt: ${counts.low}`,
    `- Circular Dependencies: ${counts.circular_deps} | High Blast-Radius Modules: ${counts.god_files}`,
    "",
    "## Findings",
    ...findings.map(
      (f) => `- **[${f.severity.toUpperCase()}] ${f.title}** (\`${f.file}:${f.line}\`)\n  - Code: \`${f.snippet}\`\n  - Fix: ${f.remediation}`
    ),
  ];

  return {
    project_name: displayProject,
    scanned_files: scannedFiles,
    score,
    grade,
    summary: counts,
    findings,
    report_markdown: markdownLines.join("\n"),
  };
}
