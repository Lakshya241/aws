import fs from "node:fs";
import { getConfig } from "../config.js";
import { displayNameFromScoped } from "../utils/projectScope.js";
import { generateEmbedding } from "./embeddings.js";
import { buildPrompt, generateResponse, isGeminiConfigured } from "./llmService.js";
import { hybridRankChunks, trainLocalMlAndIndex } from "./localMl.js";
import { makeChunkKey, retrieveMistakeLessons, startEpisode } from "./rlEngine.js";
import { makeStorePaths, VectorStore } from "./vectorStore.js";

const MAX_HISTORY = 10;
const chatSessions = new Map();

async function askLlm({
  sessionId,
  question,
  retrievedChunks,
  intent,
  intentConfidence,
  lessons,
  geminiApiKey = null,
  projectName = getConfig().defaultProjectName,
}) {
  const cfg = getConfig();
  const sessionKey = `${projectName || cfg.defaultProjectName}::${sessionId}`;
  if (!chatSessions.has(sessionKey)) {
    chatSessions.set(sessionKey, []);
  }
  const history = chatSessions.get(sessionKey);
  const hasGemini = cfg.llmProvider === "gemini" && isGeminiConfigured(geminiApiKey);
  const basePrompt = buildPrompt(question, retrievedChunks, hasGemini);

  let lessonText = "";
  if (lessons && lessons.length > 0) {
    const lines = [];
    for (const item of lessons) {
      if (!item.correction_text) continue;
      const simPct = Math.round((item.similarity || 0) * 100);
      lines.push(
        `- Similar past query (${simPct}% match): "${item.query || ""}"\n` +
          `  Avoid wrong claim: ${String(item.wrong_answer || "").slice(0, 180)}\n` +
          `  Learned correction: ${item.correction_text}`
      );
    }
    if (lines.length > 0) {
      lessonText =
        "LEARNED CORRECTIONS FROM PAST MISTAKES (Follow strictly!):\n" + lines.join("\n") + "\n\n";
    }
  }

  let historyText = "";
  for (const msg of history.slice(-4)) {
    const prefix = msg.role === "user" ? "User" : "Assistant";
    historyText += `\n${prefix}: ${String(msg.content || "").slice(0, 400)}\n`;
  }

  const confPct = Math.round((intentConfidence || 0) * 100);
  const fullPrompt =
    `Predicted Topic: ${intent} (${confPct}%)\n` +
    lessonText +
    (historyText ? `Recent Conversation:\n${historyText}\n` : "") +
    basePrompt;
  const maxLimit = hasGemini ? 14000 : cfg.maxContextChars + 1800;

  let answer = await generateResponse({
    prompt: fullPrompt.slice(0, maxLimit),
    retrievedChunks,
    intentInfo: { intent, confidence: intentConfidence },
    apiKey: geminiApiKey,
  });

  const strongLessons = (lessons || []).filter(
    (item) => (item.similarity || 0) >= 0.85 && item.correction_text
  );
  if (strongLessons.length > 0) {
    const topCorr = strongLessons[0].correction_text;
    if (!answer.toLowerCase().includes(topCorr.toLowerCase().slice(0, 40))) {
      answer = `Learned Correction (RL Verified): ${topCorr}\n\n${answer}`;
    }
  }

  history.push({ role: "user", content: question });
  history.push({ role: "assistant", content: answer });
  chatSessions.set(sessionKey, history.slice(-MAX_HISTORY));
  return answer;
}

export async function queryCodebase({
  projectName,
  sessionId = "default-session",
  query,
  topK = getConfig().topKDefault,
  returnMetadata = false,
  geminiApiKey = null,
}) {
  const cfg = getConfig();
  const targetProject = projectName || cfg.defaultProjectName;
  const { indexHeaderPath } = makeStorePaths(targetProject);

  if (
    !fs.existsSync(indexHeaderPath) &&
    !targetProject.startsWith("u_") &&
    ["default", cfg.defaultProjectName].includes(targetProject)
  ) {
    await trainLocalMlAndIndex({ projectName: cfg.defaultProjectName });
  }

  if (!fs.existsSync(makeStorePaths(targetProject).indexHeaderPath)) {
    const display = displayNameFromScoped(targetProject);
    const msg = `Index not found for project '${display}'. Please ingest one of your repositories first.`;
    return returnMetadata ? { response: msg } : msg;
  }

  const store = new VectorStore(targetProject, cfg.embedDim);
  store.load();
  if (store.index.ntotal === 0 || store.metadata.length === 0) {
    const msg = "No relevant code or webpage data indexed yet.";
    return returnMetadata ? { response: msg } : msg;
  }

  const queryVec = generateEmbedding(query, store.embedDim);
  const candidateK = Math.min(Math.max(25, topK * 4), store.index.ntotal);
  const { indices: denseIndices, distances: denseDistances } = store.searchWithScores(queryVec, candidateK);

  let { rankedChunks, intent, confidence, policyName } = hybridRankChunks({
    query,
    chunks: store.metadata,
    denseIndices,
    denseDistances,
    topK,
    returnPolicy: true,
  });

  if (!rankedChunks || rankedChunks.length === 0) {
    rankedChunks = denseIndices
      .slice(0, topK)
      .filter((i) => i >= 0 && i < store.metadata.length)
      .map((i) => store.metadata[i]);
  }

  if (!rankedChunks || rankedChunks.length === 0) {
    const msg = "No relevant code found.";
    return returnMetadata ? { response: msg } : msg;
  }

  const lessons = retrieveMistakeLessons(query, { projectName: targetProject });
  const answer = await askLlm({
    sessionId,
    question: query,
    retrievedChunks: rankedChunks,
    intent,
    intentConfidence: confidence,
    lessons,
    geminiApiKey,
    projectName: targetProject,
  });

  const { episodeId, criticReward } = startEpisode({
    query,
    predictedIntent: intent,
    policyName,
    rankedChunks,
    answer,
  });

  const hasGemini = cfg.llmProvider === "gemini" && isGeminiConfigured(geminiApiKey);
  const llmUsed = hasGemini ? "gemini" : ["gemini", "local"].includes(cfg.llmProvider) ? "local" : cfg.llmProvider;

  if (!returnMetadata) return answer;

  return {
    response: answer,
    episode_id: episodeId,
    predicted_intent: intent,
    intent_confidence: Math.round(confidence * 10000) / 10000,
    rl_policy: policyName,
    grounding_reward: criticReward,
    applied_lessons: lessons.length,
    llm_used: llmUsed,
    chunk_keys: rankedChunks.slice(0, 6).map(makeChunkKey),
    sources: rankedChunks.slice(0, 5).map((c) => ({
      file: c.file_path || c.file,
      start_line: c.start_line,
      end_line: c.end_line,
      source_type: c.source_type,
    })),
  };
}
