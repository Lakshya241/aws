import axios from "axios";

const API_OVERRIDE_KEY = "devsense_api_url";

export const BACKEND_PRESETS = [
  { id: "proxy", label: "Frontend Server Proxy (/api -> Node Backend)", url: "/api" },
  { id: "node-5000", label: "Node / Local Backend (http://localhost:5000)", url: "http://localhost:5000" },
  { id: "node-5001", label: "Node Alt Port (http://localhost:5001)", url: "http://localhost:5001" },
];

export function resolveInitialApiBaseUrl() {
  try {
    const saved = localStorage.getItem(API_OVERRIDE_KEY);
    if (saved) return saved;
  } catch {
    // Storage unavailable.
  }
  const configuredApiUrl = String(
    import.meta.env.Backend || import.meta.env.VITE_API_URL || ""
  )
    .trim()
    .replace(/\/+$/, "");
  if (configuredApiUrl) {
    return configuredApiUrl;
  }
  if (typeof window !== "undefined" && ["localhost", "127.0.0.1"].includes(window.location.hostname)) {
    return "/api";
  }
  return import.meta.env.DEV ? "/api" : "https://aws-yb3k.onrender.com";
}

export let API_BASE_URL = resolveInitialApiBaseUrl();

const API = axios.create({
  baseURL: API_BASE_URL,
});

export function getActiveApiBaseUrl() {
  return API.defaults.baseURL || API_BASE_URL;
}

export function setActiveApiBaseUrl(nextUrl) {
  const clean = String(nextUrl || "").trim() || "/api";
  API_BASE_URL = clean;
  API.defaults.baseURL = clean;
  try {
    if (clean === "/api") {
      localStorage.removeItem(API_OVERRIDE_KEY);
    } else {
      localStorage.setItem(API_OVERRIDE_KEY, clean);
    }
  } catch {
    // Storage unavailable.
  }
  return clean;
}

export async function getFrontendServerHealth() {
  const res = await axios.get("/__frontend-server/health", { timeout: 2500 });
  if (res?.data && typeof res.data === "object" && res.data.frontend_server) {
    return res.data;
  }
  return null;
}

API.interceptors.request.use((cfg) => {
  const token = localStorage.getItem("devsense_auth_token");
  if (token && !cfg.headers?.Authorization) {
    cfg.headers = cfg.headers || {};
    cfg.headers.Authorization = `Bearer ${token}`;
  }
  return cfg;
});

API.interceptors.response.use(
  (res) => res,
  (err) => {
    const detail = err?.response?.data?.detail;
    if (detail && typeof detail === "string") {
      err.message = detail;
    }
    return Promise.reject(err);
  }
);

export async function getAuthStatus() {
  const res = await API.get("/auth/status");
  return res.data;
}

export async function registerUser({ name, email, password }) {
  const res = await API.post("/auth/register", { name, email, password });
  return res.data;
}

export async function loginUser({ email, password }) {
  const res = await API.post("/auth/login", { email, password });
  return res.data;
}

export async function getCurrentUser(token) {
  const res = await API.get("/auth/me", {
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.data;
}

export async function ingestRepo({ repo_url, project_name }) {
  const res = await API.post("/ingest", { repo_url, project_name });
  return res.data;
}

export async function startIngestJob({ repo_url, project_name }) {
  const res = await API.post("/ingest/start", { repo_url, project_name });
  return res.data;
}

export async function getIngestStatus(job_id) {
  const res = await API.get(`/ingest/status/${encodeURIComponent(job_id)}`);
  return res.data;
}

export async function ingestRepoWithProgress({ repo_url, project_name, onProgress }) {
  const started = await startIngestJob({ repo_url, project_name });
  if (typeof onProgress === "function") {
    onProgress(started);
  }
  const jobId = started.job_id;
  if (!jobId) {
    return started;
  }

  while (true) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const status = await getIngestStatus(jobId);
    if (typeof onProgress === "function") {
      onProgress(status);
    }
    if (status.status === "completed") {
      return status;
    }
    if (status.status === "failed") {
      const err = new Error(status.error || status.message || "Ingestion failed");
      err.response = { data: { detail: status.error || status.message || "Ingestion failed" } };
      throw err;
    }
  }
}

export async function trainLocalML({
  project_name = "devsense-local",
  webpage_urls = [],
  include_hf_dataset = true,
  hf_sample_size = 800,
} = {}) {
  const res = await API.post("/train-local-ml", {
    project_name,
    webpage_urls,
    include_hf_dataset,
    hf_sample_size,
  });
  return res.data;
}

export async function getMLStatus({ project_name } = {}) {
  const res = await API.get("/ml-status", {
    params: project_name ? { project_name } : {},
  });
  return res.data;
}

export async function submitRLFeedback(payload) {
  const res = await API.post("/rl-feedback", payload);
  return res.data;
}

export async function getRLStats() {
  const res = await API.get("/rl-stats");
  return res.data;
}

export async function queryCodebase({ project_name, session_id, query, gemini_api_key }) {
  const payload = { project_name, session_id, query };
  if (gemini_api_key) {
    payload.gemini_api_key = gemini_api_key;
  }
  const res = await API.post("/query", payload);
  return res.data;
}

export async function impactAnalysis({ file_path, project_name }) {
  const res = await API.post("/impact-analysis", { file_path, project_name });
  return res.data;
}

export async function getArchitecture({ project_name, gemini_api_key, refresh = false }) {
  const params = { project_name };
  if (gemini_api_key) {
    params.gemini_api_key = gemini_api_key;
  }
  if (refresh) {
    params.refresh = true;
  }
  const res = await API.get("/generate-architecture", { params });
  return res.data;
}

export async function getDependencies({ project_name }) {
  const res = await API.get("/dependencies", {
    params: { project_name },
  });
  return res.data;
}

export async function getFileTree({ project_name }) {
  const res = await API.get("/file-tree", {
    params: { project_name },
  });
  return res.data;
}

export async function submitFeedback({ project_name, rating, feedback_text, category }) {
  const res = await API.post("/feedback", { project_name, rating, feedback_text, category });
  return res.data;
}

export async function getSettings() {
  const res = await API.get("/settings");
  return res.data;
}

export async function getLogs({ project_name, limit = 100 }) {
  const res = await API.get("/logs", {
    params: { project_name, limit },
  });
  return res.data;
}

export async function getGitHubStatus() {
  const res = await API.get("/github/status");
  return res.data;
}

export async function getGitHubAuthUrl({ mode = "signin", token = "" } = {}) {
  const params = { mode };
  if (token) {
    params.token = token;
  }
  const res = await API.get("/auth/github/login", { params });
  return res.data;
}

export async function exchangeGitHubOAuthCode(oauth_code) {
  const res = await API.post("/auth/github/exchange", { oauth_code });
  return res.data;
}

export async function connectGitHubToken(access_token) {
  const res = await API.post("/github/connect-token", { access_token });
  return res.data;
}

export async function disconnectGitHub() {
  const res = await API.post("/github/disconnect");
  return res.data;
}

export async function getGitHubRepos({ visibility = "all" } = {}) {
  const res = await API.get("/github/repos", {
    params: { visibility },
  });
  return res.data;
}

export async function getFileContent({ project_name, path }) {
  const res = await API.get("/file-content", {
    params: { project_name, path },
  });
  return res.data;
}

export async function getFileGraph({ project_name }) {
  const res = await API.get("/file-graph", {
    params: { project_name },
  });
  return res.data;
}

export async function getArchitectureDiagram({ project_name }) {
  const res = await API.get("/architecture-diagram", {
    params: { project_name },
  });
  return res.data;
}

export async function deleteProject(project_name) {
  const res = await API.delete(`/projects/${encodeURIComponent(project_name)}`);
  return res.data;
}

export async function streamQueryCodebase({
  project_name,
  session_id,
  query,
  gemini_api_key,
  onMeta,
  onDelta,
  onDone,
}) {
  const base = getActiveApiBaseUrl().replace(/\/+$/, "");
  const url = `${base}/query/stream`;
  const headers = { "Content-Type": "application/json" };
  try {
    const token = localStorage.getItem("devsense_auth_token");
    if (token) headers.Authorization = `Bearer ${token}`;
  } catch {
    // Storage unavailable.
  }

  const resp = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      project_name,
      session_id,
      query,
      ...(gemini_api_key ? { gemini_api_key } : {}),
    }),
  });
  if (!resp.ok || !resp.body) {
    throw new Error(`Stream request failed (${resp.status})`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let donePayload = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split("\n\n");
    buffer = events.pop() || "";

    for (const rawEvent of events) {
      const line = rawEvent.trim();
      if (!line.startsWith("data:")) continue;
      try {
        const evt = JSON.parse(line.slice(5).trim());
        if (evt.type === "meta" && typeof onMeta === "function") onMeta(evt);
        if (evt.type === "chunk" && typeof onDelta === "function") onDelta(evt.delta || "");
        if (evt.type === "done") {
          donePayload = evt;
          if (typeof onDone === "function") onDone(evt);
        }
      } catch {
        // Ignore partial chunk JSON.
      }
    }
  }
  return donePayload;
}

export async function getSecurityAudit({ project_name }) {
  const res = await API.get("/security-audit", { params: { project_name } });
  return res.data;
}

export async function proposeBugFix({ project_name, error_text, target_file, gemini_api_key }) {
  const res = await API.post("/debug/propose-fix", {
    project_name,
    error_text,
    target_file,
    ...(gemini_api_key ? { gemini_api_key } : {}),
  });
  return res.data;
}

export async function createGitHubFixPR(payload) {
  const res = await API.post("/github/create-fix-pr", payload);
  return res.data;
}

export async function runMultiRepoXRay({ project_names }) {
  const res = await API.post("/multi-repo/xray", { project_names });
  return res.data;
}

export async function getTimeTravel({ project_name }) {
  const res = await API.get("/time-travel", { params: { project_name } });
  return res.data;
}

export async function explainFileHistory({ project_name, file_path, gemini_api_key }) {
  const res = await API.post("/time-travel/why", {
    project_name,
    file_path,
    ...(gemini_api_key ? { gemini_api_key } : {}),
  });
  return res.data;
}

export async function generateQuest({ project_name, mode = "quest", gemini_api_key }) {
  const res = await API.post("/quest/generate", {
    project_name,
    mode,
    ...(gemini_api_key ? { gemini_api_key } : {}),
  });
  return res.data;
}

export async function evaluateQuest(payload) {
  const res = await API.post("/quest/evaluate", payload);
  return res.data;
}

export async function runSandboxCheck({ code, language = "javascript", filename = "sandbox.js" }) {
  const res = await API.post("/sandbox/check", { code, language, filename });
  return res.data;
}

export async function exportRlBrain() {
  const res = await API.get("/rl/export");
  return res.data;
}

export async function importRlBrain(payload) {
  const res = await API.post("/rl/import", payload);
  return res.data;
}

export async function getCompanionConfig({ project_name } = {}) {
  const res = await API.get("/companion/config", { params: project_name ? { project_name } : {} });
  return res.data;
}

export async function testGitHubWebhook({ project_name, repo_url = "" }) {
  const res = await API.post("/webhooks/github", {
    project_name,
    repo_url,
    repository: { name: project_name, clone_url: repo_url },
    commits: [{ modified: ["README.md"], added: [] }],
  });
  return res.data;
}
