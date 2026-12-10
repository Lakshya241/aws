import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getConfig, paths } from "../config.js";
import { generateEmbedding, generateEmbeddingsBatch } from "./embeddings.js";

export const POLICIES = {
  balanced: { dense: 0.5, tfidf: 0.4, intent: 0.1, summary: 0.08 },
  dense_semantic: { dense: 0.68, tfidf: 0.22, intent: 0.1, summary: 0.06 },
  lexical_exact: { dense: 0.3, tfidf: 0.55, intent: 0.15, summary: 0.05 },
  summary_first: { dense: 0.4, tfidf: 0.28, intent: 0.12, summary: 0.24 },
};

function rlPaths() {
  return {
    statePath: path.join(paths.rlDir, "rl_state.json"),
    replayPath: path.join(paths.rlDir, "experience_replay.jsonl"),
    correctionsMetaPath: path.join(paths.rlDir, "corrections.json"),
    correctionsVecPath: path.join(paths.rlDir, "corrections.vec"),
    episodesCachePath: path.join(paths.rlDir, "recent_episodes.json"),
  };
}

function defaultRlState() {
  return {
    total_episodes: 0,
    positive_feedback: 0,
    negative_feedback: 0,
    cumulative_reward: 0.0,
    critic_episodes: 0,
    critic_reward_sum: 0.0,
    policy_q: {},
    policy_counts: {},
    chunk_q: {},
    updated_at: null,
  };
}

export function loadRlState() {
  fs.mkdirSync(paths.rlDir, { recursive: true });
  const { statePath } = rlPaths();
  if (fs.existsSync(statePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
      return { ...defaultRlState(), ...parsed };
    } catch {
      // Corrupt state falls back cleanly.
    }
  }
  return defaultRlState();
}

export function saveRlState(state) {
  fs.mkdirSync(paths.rlDir, { recursive: true });
  const { statePath } = rlPaths();
  state.updated_at = new Date().toISOString();
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
}

function loadRecentEpisodes() {
  const { episodesCachePath } = rlPaths();
  if (fs.existsSync(episodesCachePath)) {
    try {
      return JSON.parse(fs.readFileSync(episodesCachePath, "utf8"));
    } catch {
      return {};
    }
  }
  return {};
}

function saveRecentEpisodes(episodes) {
  fs.mkdirSync(paths.rlDir, { recursive: true });
  const keys = Object.keys(episodes);
  let trimmed = episodes;
  if (keys.length > 100) {
    trimmed = {};
    for (const k of keys.slice(-100)) trimmed[k] = episodes[k];
  }
  fs.writeFileSync(rlPaths().episodesCachePath, JSON.stringify(trimmed, null, 2), "utf8");
}

export function makeChunkKey(chunk) {
  const p = chunk.file_path || chunk.file || "unknown";
  return `${p}:${chunk.start_line ?? 0}-${chunk.end_line ?? 0}`;
}

export function selectRetrievalPolicy(intent, explorationC = 0.25) {
  const state = loadRlState();
  const qMap = state.policy_q[intent] || {};
  const cMap = state.policy_counts[intent] || {};
  const totalPulls = Object.values(cMap).reduce((acc, n) => acc + Number(n || 0), 0);

  let bestAction = "balanced";
  let bestScore = -1e9;
  for (const action of Object.keys(POLICIES)) {
    const count = Number(cMap[action] || 0);
    if (count === 0) {
      return { policyName: action, weights: POLICIES[action] };
    }
    const qVal = Number(qMap[action] || 0);
    const ucb = qVal + explorationC * Math.sqrt(Math.log(Math.max(1, totalPulls)) / count);
    if (ucb > bestScore) {
      bestScore = ucb;
      bestAction = action;
    }
  }
  return { policyName: bestAction, weights: POLICIES[bestAction] };
}

export function getChunkQBonus(intent, chunk, state = null) {
  const rlState = state || loadRlState();
  const key = `${intent}::${makeChunkKey(chunk)}`;
  const qVal = Number(rlState.chunk_q[key] || 0);
  return Math.max(-0.3, Math.min(0.3, 0.25 * qVal));
}

export function computeGroundingReward(answer, retrievedChunks) {
  if (!answer || !retrievedChunks || retrievedChunks.length === 0) return -0.2;
  const blob = retrievedChunks
    .map((c) => `${c.file_path || ""} ${c.content || ""}`)
    .join(" ")
    .toLowerCase();

  const lowerAns = String(answer).toLowerCase();
  const citedRoutes = new Set(lowerAns.match(/(?<![\w.])\/[a-z][a-z0-9\-_/]{1,35}/g) || []);
  const citedFiles = new Set(
    lowerAns.match(/\b[a-z0-9_\-]+\.(?:py|jsx|js|mjs|tsx|ts|html|json|md)\b/g) || []
  );

  if (citedRoutes.size === 0 && citedFiles.size === 0) {
    return answer.length > 30 ? 0.05 : -0.1;
  }

  let hits = 0;
  let misses = 0;
  for (const token of new Set([...citedRoutes, ...citedFiles])) {
    if (blob.includes(token)) hits += 1;
    else misses += 1;
  }
  if (hits + misses === 0) return 0;
  const score = (0.3 * hits - 0.35 * misses) / (hits + misses);
  return Math.round(Math.max(-0.4, Math.min(0.3, score)) * 10000) / 10000;
}

function updatePolicyQ(state, intent, action, reward, lr = 0.25) {
  if (!state.policy_q[intent]) state.policy_q[intent] = {};
  if (!state.policy_counts[intent]) state.policy_counts[intent] = {};
  const oldQ = Number(state.policy_q[intent][action] || 0);
  state.policy_q[intent][action] = Math.round((oldQ + lr * (reward - oldQ)) * 10000) / 10000;
  state.policy_counts[intent][action] = Number(state.policy_counts[intent][action] || 0) + 1;
}

function updateChunkQ(state, intent, chunkKeys, reward) {
  const lr = reward < 0 ? 0.35 : 0.25;
  for (const key of chunkKeys) {
    const fullKey = `${intent}::${key}`;
    const oldQ = Number(state.chunk_q[fullKey] || 0);
    const nextQ = Math.max(-1, Math.min(1, oldQ + lr * (reward - oldQ)));
    state.chunk_q[fullKey] = Math.round(nextQ * 10000) / 10000;
  }
}

export function startEpisode({ query, predictedIntent, policyName, rankedChunks, answer }) {
  const episodeId = crypto.randomUUID();
  const chunkKeys = (rankedChunks || []).slice(0, 6).map(makeChunkKey);
  const criticReward = computeGroundingReward(answer, rankedChunks);

  const state = loadRlState();
  updatePolicyQ(state, predictedIntent, policyName, criticReward, 0.1);
  state.critic_episodes = Number(state.critic_episodes || 0) + 1;
  state.critic_reward_sum = Number(state.critic_reward_sum || 0) + criticReward;
  saveRlState(state);

  const episodes = loadRecentEpisodes();
  episodes[episodeId] = {
    episode_id: episodeId,
    timestamp: new Date().toISOString(),
    query,
    predicted_intent: predictedIntent,
    policy: policyName,
    chunk_keys: chunkKeys,
    answer,
    critic_reward: criticReward,
  };
  saveRecentEpisodes(episodes);

  return { episodeId, criticReward };
}

function addCorrectionLesson({ query, wrongAnswer, correctionText, correctIntent, reward, projectName = "" }) {
  fs.mkdirSync(paths.rlDir, { recursive: true });
  const { correctionsMetaPath, correctionsVecPath } = rlPaths();
  let lessons = [];
  if (fs.existsSync(correctionsMetaPath)) {
    try {
      lessons = JSON.parse(fs.readFileSync(correctionsMetaPath, "utf8"));
    } catch {
      lessons = [];
    }
  }

  lessons.push({
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    project_name: projectName || "",
    query,
    wrong_answer: String(wrongAnswer || "").slice(0, 600),
    correction_text: String(correctionText || "").trim(),
    correct_intent: correctIntent,
    reward,
  });

  fs.writeFileSync(correctionsMetaPath, JSON.stringify(lessons, null, 2), "utf8");

  const dim = getConfig().embedDim;
  const vecs = generateEmbeddingsBatch(
    lessons.map((l) => l.query),
    dim
  );
  const packed = new Float32Array(vecs.length * dim);
  for (let i = 0; i < vecs.length; i++) {
    packed.set(vecs[i].subarray(0, dim), i * dim);
  }
  fs.writeFileSync(correctionsVecPath, Buffer.from(packed.buffer));
}

export function retrieveMistakeLessons(query, { topK = 2, projectName = "" } = {}) {
  const { correctionsMetaPath, correctionsVecPath } = rlPaths();
  if (!fs.existsSync(correctionsMetaPath) || !fs.existsSync(correctionsVecPath)) return [];
  try {
    const lessons = JSON.parse(fs.readFileSync(correctionsMetaPath, "utf8"));
    if (!Array.isArray(lessons) || lessons.length === 0) return [];
    const dim = getConfig().embedDim;
    const rawBuf = fs.readFileSync(correctionsVecPath);
    const floats = new Float32Array(rawBuf.buffer, rawBuf.byteOffset, Math.floor(rawBuf.byteLength / 4));
    const qVec = generateEmbedding(query, dim);

    const scored = [];
    for (let i = 0; i < lessons.length; i++) {
      const start = i * dim;
      if (start + dim > floats.length) break;
      let l2 = 0;
      for (let j = 0; j < dim; j++) {
        const diff = qVec[j] - floats[start + j];
        l2 += diff * diff;
      }
      const sim = Math.max(0, 1 - l2 / 2);
      if (sim >= 0.45) {
        scored.push([i, sim]);
      }
    }

    scored.sort((a, b) => b[1] - a[1]);
    const matched = [];
    for (const [idx, sim] of scored) {
      const entry = lessons[idx];
      const ep = entry.project_name;
      if (projectName && ep && ep !== projectName) continue;
      if (projectName && !ep && !["default", "devsense-local"].includes(projectName)) continue;
      matched.push({ ...entry, similarity: Math.round(sim * 10000) / 10000 });
      if (matched.length >= topK) break;
    }
    return matched;
  } catch {
    return [];
  }
}

export function recordRlFeedback({
  query = "",
  reward,
  episodeId = null,
  predictedIntent = null,
  correctIntent = null,
  policy = null,
  chunkKeys = null,
  modelAnswer = "",
  correctionText = "",
  projectName = "",
  onOnlineUpdate = null,
}) {
  fs.mkdirSync(paths.rlDir, { recursive: true });
  const episodes = loadRecentEpisodes();
  const ep = episodeId && episodes[episodeId] ? episodes[episodeId] : {};

  const effQuery = query || ep.query || "";
  const effIntent = predictedIntent || ep.predicted_intent || "architecture";
  const effPolicy = policy || ep.policy || "balanced";
  const effChunks = chunkKeys !== null && chunkKeys !== undefined ? chunkKeys : ep.chunk_keys || [];
  const effAnswer = modelAnswer || ep.answer || "";
  const boundedReward = Math.max(-1, Math.min(1, Number(reward || 0)));

  const state = loadRlState();
  state.total_episodes += 1;
  state.cumulative_reward = Math.round((Number(state.cumulative_reward) + boundedReward) * 10000) / 10000;
  if (boundedReward >= 0) state.positive_feedback += 1;
  else state.negative_feedback += 1;

  updatePolicyQ(state, effIntent, effPolicy, boundedReward, 0.3);
  if (effChunks.length > 0) updateChunkQ(state, effIntent, effChunks, boundedReward);
  saveRlState(state);

  const replayEntry = {
    timestamp: new Date().toISOString(),
    project_name: projectName || "",
    episode_id: episodeId,
    query: effQuery,
    predicted_intent: effIntent,
    correct_intent: correctIntent || (boundedReward > 0 ? effIntent : ""),
    policy: effPolicy,
    chunk_keys: effChunks,
    model_answer: String(effAnswer).slice(0, 600),
    correction_text: String(correctionText || "").trim(),
    reward: boundedReward,
  };
  fs.appendFileSync(rlPaths().replayPath, JSON.stringify(replayEntry) + "\n", "utf8");

  if (String(correctionText || "").trim() && effQuery) {
    addCorrectionLesson({
      query: effQuery,
      wrongAnswer: effAnswer,
      correctionText,
      correctIntent: correctIntent || effIntent,
      reward: boundedReward,
      projectName,
    });
  }

  let onlineUpdated = false;
  const targetIntent = correctIntent || (boundedReward > 0 ? effIntent : null);
  if (targetIntent && effQuery && typeof onOnlineUpdate === "function") {
    onlineUpdated = Boolean(onOnlineUpdate(effQuery, targetIntent, boundedReward < 0 ? 3.0 : 1.5));
  }

  return {
    status: "rl_updated",
    reward: boundedReward,
    policy_updated: effPolicy,
    online_classifier_updated: onlineUpdated,
    correction_stored: Boolean(String(correctionText || "").trim()),
    rl_stats: getRlStats(),
  };
}

export function getRlStats() {
  const state = loadRlState();
  const total = state.total_episodes;
  const avgReward = total > 0 ? Math.round((state.cumulative_reward / total) * 10000) / 10000 : 0.0;
  const { correctionsMetaPath, replayPath } = rlPaths();

  let correctionsCount = 0;
  if (fs.existsSync(correctionsMetaPath)) {
    try {
      correctionsCount = JSON.parse(fs.readFileSync(correctionsMetaPath, "utf8")).length;
    } catch {
      correctionsCount = 0;
    }
  }

  let replayCount = 0;
  if (fs.existsSync(replayPath)) {
    try {
      replayCount = fs
        .readFileSync(replayPath, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim()).length;
    } catch {
      replayCount = 0;
    }
  }

  const criticEps = Number(state.critic_episodes || 0);
  const avgCritic =
    criticEps > 0 ? Math.round((Number(state.critic_reward_sum || 0) / criticEps) * 10000) / 10000 : 0.0;

  return {
    total_feedback_episodes: total,
    positive_feedback: state.positive_feedback,
    negative_feedback: state.negative_feedback,
    average_reward: avgReward,
    critic_episodes: criticEps,
    average_grounding_reward: avgCritic,
    learned_corrections_count: correctionsCount,
    replay_buffer_size: replayCount,
    tracked_chunk_q_values: Object.keys(state.chunk_q || {}).length,
    policy_q: state.policy_q,
    policy_counts: state.policy_counts,
    updated_at: state.updated_at,
  };
}
