import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const BACKEND_DIR = path.resolve(__dirname, "..");
export const WORKSPACE_DIR = path.resolve(BACKEND_DIR, "..");

if (process.env.DEVSENSE_SKIP_DOTENV !== "1") {
  const localEnv = path.join(BACKEND_DIR, ".env");
  const fallbackEnv = path.join(WORKSPACE_DIR, "devsense-backend", ".env");
  if (fs.existsSync(localEnv)) {
    dotenv.config({ path: localEnv });
  }
  if (fs.existsSync(fallbackEnv)) {
    dotenv.config({ path: fallbackEnv });
  }
}

export const paths = {
  backendDir: BACKEND_DIR,
  workspaceDir: WORKSPACE_DIR,
  dataDir: path.join(BACKEND_DIR, "data"),
  reposDir: path.join(BACKEND_DIR, "data", "repos"),
  indexesDir: path.join(BACKEND_DIR, "data", "indexes"),
  metadataDir: path.join(BACKEND_DIR, "data", "metadata"),
  modelsDir: path.join(BACKEND_DIR, "data", "models"),
  datasetsDir: path.join(BACKEND_DIR, "data", "datasets"),
  rlDir: path.join(BACKEND_DIR, "data", "rl"),
  authDir: path.join(BACKEND_DIR, "data", "auth"),
  feedbackDir: path.join(BACKEND_DIR, "data", "feedback"),
  logsDir: path.join(BACKEND_DIR, "data", "logs"),
};

/**
 * Re-point all storage subdirectories under a new data root (handy for isolated test runs).
 */
export function setDataDir(newDataDir) {
  const root = path.resolve(newDataDir);
  paths.dataDir = root;
  paths.reposDir = path.join(root, "repos");
  paths.indexesDir = path.join(root, "indexes");
  paths.metadataDir = path.join(root, "metadata");
  paths.modelsDir = path.join(root, "models");
  paths.datasetsDir = path.join(root, "datasets");
  paths.rlDir = path.join(root, "rl");
  paths.authDir = path.join(root, "auth");
  paths.feedbackDir = path.join(root, "feedback");
  paths.logsDir = path.join(root, "logs");
}

export function getConfig() {
  const useBedrock = String(process.env.USE_BEDROCK || "false").toLowerCase() === "true";
  const maxFileSize = Number.parseInt(process.env.MAX_FILE_SIZE || "500000", 10) || 500000;
  return {
    port: Number.parseInt(process.env.PORT || "5000", 10) || 5000,
    llmProvider: (process.env.LLM_PROVIDER || "gemini").trim().toLowerCase(),
    geminiModel: (process.env.GEMINI_MODEL || "gemini-flash-lite-latest").trim(),
    localLlmBackend: (process.env.LOCAL_LLM_BACKEND || "ollama").trim().toLowerCase(),
    localModelName: (process.env.LOCAL_MODEL_NAME || "qwen2.5-coder:0.5b").trim(),
    localEmbedModel: (process.env.LOCAL_EMBED_MODEL || "node-subword-tfidf-384d").trim(),
    ollamaBaseUrl: (process.env.OLLAMA_BASE_URL || "http://localhost:11434").trim(),
    ollamaModel: (process.env.OLLAMA_MODEL || "qwen2.5-coder:0.5b").trim(),
    defaultProjectName: (process.env.DEFAULT_PROJECT_NAME || "devsense-local").trim(),
    useBedrock,
    embedDim: useBedrock ? 1536 : (Number.parseInt(process.env.EMBED_DIM || "384", 10) || 384),
    maxFiles: Number.parseInt(process.env.MAX_FILES || "10000", 10) || 10000,
    maxFileSize,
    maxFileSizeKb: Math.floor(maxFileSize / 1000),
    maxChunks: Number.parseInt(process.env.MAX_CHUNKS || "10000", 10) || 10000,
    maxContextChars: Number.parseInt(process.env.MAX_CONTEXT_CHARS || "2800", 10) || 2800,
    topKDefault: Number.parseInt(process.env.TOP_K_DEFAULT || "5", 10) || 5,
    frontendUrl: (process.env.FRONTEND_URL || "http://localhost:5173").trim().replace(/\/+$/, ""),
  };
}
