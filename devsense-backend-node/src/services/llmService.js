import { getConfig } from "../config.js";

const DEPRECATED_GEMINI_MODELS = new Set(["gemini-2.5-flash", "gemini-2.5-flash-lite"]);
export const FALLBACK_GEMINI_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-3-flash-preview",
  "gemini-3.1-flash-lite-preview",
  "gemini-flash-latest",
  "gemini-3.8-flash",
];

export function getGeminiApiKey(overrideKey = null) {
  const raw = String(
    overrideKey !== null && overrideKey !== undefined
      ? overrideKey
      : process.env.GEMINI_API_KEY || ""
  ).trim();
  if (!raw || raw.startsWith("your_")) return "";
  return raw;
}

export function isGeminiConfigured(overrideKey = null) {
  return Boolean(getGeminiApiKey(overrideKey));
}

export function getCandidateGeminiModels() {
  const configured = String(process.env.GEMINI_MODEL || "gemini-flash-lite-latest").trim();
  const candidates = [];
  if (configured && !DEPRECATED_GEMINI_MODELS.has(configured)) {
    candidates.push(configured);
  }
  for (const m of FALLBACK_GEMINI_MODELS) {
    if (!candidates.includes(m)) candidates.push(m);
  }
  return candidates;
}

export function buildPrompt(query, retrievedChunks, hasGemini = true) {
  const cfg = getConfig();
  const maxChars = hasGemini ? Math.max(cfg.maxContextChars, 12000) : cfg.maxContextChars;
  const parts = [];
  let totalChars = 0;

  for (const chunk of retrievedChunks || []) {
    const filePath = chunk.file_path || chunk.file || "unknown";
    const lineInfo =
      chunk.start_line && chunk.end_line ? ` (Lines ${chunk.start_line}-${chunk.end_line})` : "";
    const block = `\nFile: ${filePath}${lineInfo}\n${String(chunk.content || "").trim()}\n`;
    if (totalChars + block.length > maxChars) {
      const rem = maxChars - totalChars;
      if (!hasGemini && rem > 150) {
        parts.push(block.slice(0, rem));
      }
      break;
    }
    parts.push(block);
    totalChars += block.length;
  }

  return (
    "You are DevSense, an AI developer assistant answering questions about a repository and its webpages.\n" +
    "Use ONLY the provided Project Context and Learned Corrections.\n" +
    "Provide clear explanations, cite exact file paths and line numbers, and avoid hallucination.\n\n" +
    `Project Context:\n${parts.join("").trim()}\n\n` +
    `Question:\n${query}\n`
  );
}

function appendSources(answer, retrievedChunks) {
  if (!retrievedChunks || retrievedChunks.length === 0) return answer;
  const refs = [];
  for (const chunk of retrievedChunks.slice(0, 4)) {
    const p = chunk.file_path || chunk.file;
    if (!p) continue;
    refs.push(chunk.start_line && chunk.end_line ? `${p}:${chunk.start_line}-${chunk.end_line}` : p);
  }
  const uniqueRefs = Array.from(new Set(refs));
  return uniqueRefs.length ? `${answer}\n\nSources: ${uniqueRefs.join(", ")}` : answer;
}

export function buildExtractiveFallback(retrievedChunks, intentInfo = null) {
  if (!retrievedChunks || retrievedChunks.length === 0) {
    return "No matching webpage or codebase context was found. Please ingest or index a repository first.";
  }

  const lines = [];
  if (intentInfo) {
    const confPct = Math.round((intentInfo.confidence || 0) * 100);
    lines.push(`[Node ML Intent: ${intentInfo.intent || "general"} (${confPct}%)]`);
  }
  lines.push("Relevant sections found in the repository:");
  for (const chunk of retrievedChunks.slice(0, 5)) {
    const p = chunk.file_path || chunk.file || "unknown";
    const loc = chunk.start_line && chunk.end_line ? `:${chunk.start_line}-${chunk.end_line}` : "";
    const preview = String(chunk.content || "")
      .trim()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 4)
      .join(" | ");
    lines.push(`- ${p}${loc}\n  ${preview}`);
  }
  return lines.join("\n");
}

async function generateWithGemini(prompt, key) {
  let lastErr = null;
  for (const modelName of getCandidateGeminiModels()) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(key)}`;
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 2000,
          },
        }),
        signal: AbortSignal.timeout(35000),
      });

      if (!resp.ok) {
        const errBody = await resp.text();
        lastErr = new Error(`Gemini HTTP ${resp.status}: ${errBody.slice(0, 220)}`);
        const lower = errBody.toLowerCase();
        if ([404, 429, 500, 503].includes(resp.status) || lower.includes("not found") || lower.includes("unavailable") || lower.includes("quota")) {
          continue;
        }
        throw lastErr;
      }

      const data = await resp.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts.map((p) => p.text || "").join("").trim();
      if (text) return text;
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || "").toLowerCase();
      if (msg.includes("404") || msg.includes("429") || msg.includes("503") || msg.includes("unavailable") || msg.includes("quota") || msg.includes("not found") || msg.includes("timeout")) {
        continue;
      }
      throw err;
    }
  }
  if (lastErr) throw lastErr;
  return "";
}

async function generateWithOllama(prompt) {
  const cfg = getConfig();
  const baseUrl = cfg.ollamaBaseUrl.replace(/\/+$/, "");
  const resp = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: cfg.ollamaModel,
      messages: [
        {
          role: "system",
          content:
            "You are DevSense, a senior developer assistant. Explain code and webpages concisely using only the provided context.",
        },
        { role: "user", content: prompt },
      ],
      stream: false,
      options: { temperature: 0.2 },
    }),
    signal: AbortSignal.timeout(45000),
  });
  if (!resp.ok) {
    throw new Error(`Ollama returned ${resp.status}`);
  }
  const data = await resp.json();
  return String(data?.message?.content || "").trim();
}

export async function generateResponse({
  prompt,
  retrievedChunks = null,
  intentInfo = null,
  apiKey = null,
}) {
  const cfg = getConfig();
  const geminiKey = getGeminiApiKey(apiKey);
  let errorNote = null;

  if (cfg.llmProvider === "gemini" && geminiKey) {
    try {
      const answer = await generateWithGemini(prompt, geminiKey);
      if (answer) return appendSources(answer, retrievedChunks);
    } catch (err) {
      errorNote = `Gemini API fallback (${err.message})`;
    }
  }

  if (cfg.llmProvider === "local" || !geminiKey || errorNote) {
    if (cfg.localLlmBackend === "ollama") {
      try {
        const localAns = await generateWithOllama(prompt);
        if (localAns) return appendSources(localAns, retrievedChunks);
      } catch {
        // Ollama offline; use fast grounded extractive summary.
      }
    }
  }

  const fallback = buildExtractiveFallback(retrievedChunks, intentInfo);
  return errorNote ? `${errorNote}\n\n${fallback}` : fallback;
}

export function getLocalLlmStatus() {
  const cfg = getConfig();
  return {
    backend: cfg.localLlmBackend,
    model: cfg.localLlmBackend === "ollama" ? cfg.ollamaModel : cfg.localModelName,
    quantize_int8: false,
    loaded: true,
    load_error: null,
    runtime: "nodejs",
  };
}
