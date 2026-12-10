import fs from "node:fs";
import path from "node:path";
import { paths } from "../config.js";

export function logActivity(projectName, action, details = {}) {
  try {
    fs.mkdirSync(paths.logsDir, { recursive: true });
    const logFile = path.join(paths.logsDir, `${projectName}_logs.jsonl`);
    const entry = {
      timestamp: new Date().toISOString(),
      action,
      details: details || {},
    };
    fs.appendFileSync(logFile, JSON.stringify(entry) + "\n", "utf8");
  } catch {
    // Non-fatal log failure.
  }
}

export function readActivityLogs(projectName, limit = 100) {
  fs.mkdirSync(paths.logsDir, { recursive: true });
  const logFile = path.join(paths.logsDir, `${projectName}_logs.jsonl`);
  if (!fs.existsSync(logFile)) {
    return { logs: [], message: "No logs found" };
  }

  try {
    const lines = fs
      .readFileSync(logFile, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim());
    const parsed = lines.map((l) => JSON.parse(l));
    const sliced = parsed.slice(-Math.max(1, limit)).reverse();
    return { logs: sliced, total: sliced.length };
  } catch (err) {
    return { logs: [], error: err.message };
  }
}
