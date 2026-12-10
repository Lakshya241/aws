import fs from "node:fs";
import path from "node:path";
import { paths } from "../config.js";

export function saveRepoMetadata(storageProject, meta) {
  try {
    fs.mkdirSync(paths.metadataDir, { recursive: true });
    const file = path.join(paths.metadataDir, `${storageProject}_repo_meta.json`);
    fs.writeFileSync(
      file,
      JSON.stringify({ ...meta, updated_at: new Date().toISOString() }, null, 2),
      "utf8"
    );
  } catch {
    // Non-fatal metadata write failure.
  }
}

export function loadRepoMetadata(storageProject) {
  const file = path.join(paths.metadataDir, `${storageProject}_repo_meta.json`);
  if (fs.existsSync(file)) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return {};
    }
  }
  return {};
}
