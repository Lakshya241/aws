import { getConfig } from "../config.js";

function fnv1a32(str, seed = 2166136261) {
  let hash = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Tokenize code & natural language preserving camelCase, snake_case, routes, and subwords.
 */
export function tokenizeCodeText(text) {
  const input = String(text || "").slice(0, 1200);
  if (!input) return [];

  // Insert spaces on camelCase transitions before lowercasing.
  const splitCamel = input.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  const rawTokens = splitCamel.match(/[a-z0-9_/.:-]{2,}|[a-z]+/g) || [];
  const counts = new Map();

  const addFeature = (feat, weight) => {
    counts.set(feat, (counts.get(feat) || 0) + weight);
  };

  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    addFeature(`w:${tok}`, 1.2);

    // Split dotted/slashed/underscored compound symbols.
    const parts = tok.split(/[/_.:-]+/).filter((p) => p.length >= 2);
    if (parts.length > 1) {
      for (const p of parts) {
        addFeature(`w:${p}`, 1.0);
      }
    }

    if (i + 1 < rawTokens.length) {
      addFeature(`b:${tok}|${rawTokens[i + 1]}`, 0.9);
    }

    if (tok.length >= 4 && tok.length <= 24) {
      for (let j = 0; j <= tok.length - 3; j++) {
        addFeature(`c:${tok.slice(j, j + 3)}`, 0.35);
      }
    }
  }

  return Array.from(counts.entries());
}

/**
 * Deterministic L2-normalized 384-d semantic/subword embedding compatible with cosine & L2^2 = 2 - 2*cos.
 */
export function generateEmbedding(text, dim = getConfig().embedDim) {
  const vec = new Float32Array(dim);
  const features = tokenizeCodeText(text);

  if (features.length === 0) {
    vec[0] = 1.0;
    return vec;
  }

  for (const [feat, weight] of features) {
    const h1 = fnv1a32(feat, 2166136261);
    const h2 = fnv1a32(feat, 374761393);
    const idx = h1 % dim;
    const sign = (h2 & 1) === 0 ? 1 : -1;
    vec[idx] += sign * (1 + Math.log1p(weight));
  }

  let normSq = 0;
  for (let i = 0; i < dim; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm > 1e-12) {
    for (let i = 0; i < dim; i++) {
      vec[i] /= norm;
    }
  } else {
    vec[0] = 1.0;
  }

  return vec;
}

export function generateEmbeddingsBatch(texts, dim = getConfig().embedDim) {
  return (texts || []).map((t) => generateEmbedding(t, dim));
}

export function getEmbeddingBackendInfo() {
  const cfg = getConfig();
  return {
    backend: "node-subword-semantic-hash",
    model: cfg.localEmbedModel,
    dimension: cfg.embedDim,
    ready: true,
    runtime: "nodejs",
  };
}
