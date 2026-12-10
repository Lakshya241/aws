import fs from "node:fs";
import path from "node:path";
import { getConfig, paths } from "../config.js";
import { buildDependencyGraph } from "./dependencyAnalyzer.js";
import { generateEmbeddingsBatch } from "./embeddings.js";
import { crawlLocalWebpageUrl, extractDirectoryCorpus } from "./extractor.js";
import { getChunkQBonus, loadRlState, selectRetrievalPolicy } from "./rlEngine.js";
import { VectorStore } from "./vectorStore.js";

export const INTENT_CLASSES = [
  "architecture",
  "backend_api",
  "frontend_ui",
  "ml_rag",
  "dependencies",
  "debugging",
  "setup_config",
];

function mlPaths() {
  return {
    intentModelPath: path.join(paths.modelsDir, "intent_model.json"),
    trainingReportPath: path.join(paths.modelsDir, "training_report.json"),
    datasetPath: path.join(paths.datasetsDir, "training_dataset.jsonl"),
  };
}

export function isIntentModelTrained() {
  return fs.existsSync(mlPaths().intentModelPath);
}

function tokenizeSimple(text) {
  return (
    String(text || "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .match(/[a-z0-9_/.:-]{2,}/g) || []
  );
}

function trainMultinomialNb(samples) {
  const classDocCounts = {};
  const classTokenWeights = {};
  const classTotalWeights = {};
  const vocab = new Set();

  for (const cls of INTENT_CLASSES) {
    classDocCounts[cls] = 0;
    classTokenWeights[cls] = {};
    classTotalWeights[cls] = 0;
  }

  for (const row of samples) {
    const label = INTENT_CLASSES.includes(row.label) ? row.label : "architecture";
    const weight = Number(row.weight || 1);
    classDocCounts[label] += weight;
    for (const tok of tokenizeSimple(row.text)) {
      vocab.add(tok);
      classTokenWeights[label][tok] = (classTokenWeights[label][tok] || 0) + weight;
      classTotalWeights[label] += weight;
    }
  }

  return {
    classes: INTENT_CLASSES,
    classDocCounts,
    classTokenWeights,
    classTotalWeights,
    vocabSize: vocab.size,
  };
}

function scoreIntentModel(model, query) {
  const tokens = tokenizeSimple(query);
  const totalDocs = Object.values(model.classDocCounts).reduce((a, b) => a + b, 0) || 1;
  const vocabSize = Math.max(1, Number(model.vocabSize || 1));

  const logProbs = {};
  let maxLog = -Infinity;
  for (const cls of model.classes) {
    const prior = Math.log(((model.classDocCounts[cls] || 0) + 1) / (totalDocs + model.classes.length));
    const denom = (model.classTotalWeights[cls] || 0) + vocabSize;
    const weights = model.classTokenWeights[cls] || {};
    let score = prior;
    for (const tok of tokens) {
      score += Math.log(((weights[tok] || 0) + 1) / denom);
    }
    logProbs[cls] = score;
    if (score > maxLog) maxLog = score;
  }

  const exps = {};
  let sumExp = 0;
  for (const cls of model.classes) {
    const e = Math.exp(logProbs[cls] - maxLog);
    exps[cls] = e;
    sumExp += e;
  }

  let bestClass = "architecture";
  let bestProb = 0;
  for (const cls of model.classes) {
    const p = exps[cls] / (sumExp || 1);
    if (p > bestProb) {
      bestProb = p;
      bestClass = cls;
    }
  }
  return { intent: bestClass, confidence: bestProb };
}

export function predictQueryIntent(query) {
  const { intentModelPath } = mlPaths();
  if (fs.existsSync(intentModelPath)) {
    try {
      const model = JSON.parse(fs.readFileSync(intentModelPath, "utf8"));
      return scoreIntentModel(model, query);
    } catch {
      // Fallback below.
    }
  }

  const lower = String(query || "").toLowerCase();
  if (/(error|bug|stack|trace|debug|fail|exception)/.test(lower)) return { intent: "debugging", confidence: 0.65 };
  if (/(package|dependency|dependencies|import|impact)/.test(lower)) return { intent: "dependencies", confidence: 0.65 };
  if (/(ui|react|jsx|page|component|button|frontend|css)/.test(lower)) return { intent: "frontend_ui", confidence: 0.6 };
  if (/(endpoint|route|api|express|fastapi|server|auth|login)/.test(lower)) return { intent: "backend_api", confidence: 0.6 };
  if (/(ml|rl|vector|embedding|train|model)/.test(lower)) return { intent: "ml_rag", confidence: 0.6 };
  if (/(env|config|port|setup|install)/.test(lower)) return { intent: "setup_config", confidence: 0.6 };
  return { intent: "architecture", confidence: 0.45 };
}

export function onlineUpdateIntentClassifier(query, targetIntent, sampleWeight = 2.0) {
  const { intentModelPath } = mlPaths();
  if (!fs.existsSync(intentModelPath) || !INTENT_CLASSES.includes(targetIntent)) return false;
  try {
    const model = JSON.parse(fs.readFileSync(intentModelPath, "utf8"));
    model.classDocCounts[targetIntent] = (model.classDocCounts[targetIntent] || 0) + sampleWeight;
    for (const tok of tokenizeSimple(query)) {
      model.classTokenWeights[targetIntent][tok] =
        (model.classTokenWeights[targetIntent][tok] || 0) + sampleWeight;
      model.classTotalWeights[targetIntent] =
        (model.classTotalWeights[targetIntent] || 0) + sampleWeight;
    }
    fs.writeFileSync(intentModelPath, JSON.stringify(model), "utf8");
    return true;
  } catch {
    return false;
  }
}

export function hybridRankChunks({
  query,
  chunks,
  denseIndices,
  denseDistances,
  topK = 5,
  returnPolicy = false,
}) {
  const { intent: predictedIntent, confidence: intentConf } = predictQueryIntent(query);
  const { policyName, weights } = selectRetrievalPolicy(predictedIntent);
  const rlState = loadRlState();

  const denseScores = new Map();
  for (let i = 0; i < (denseIndices || []).length; i++) {
    const idx = denseIndices[i];
    const dist = denseDistances[i] ?? 0;
    if (idx >= 0 && idx < chunks.length) {
      denseScores.set(idx, 1 / (1 + Math.max(0, Number(dist))));
    }
  }

  // Fast on-the-fly TF-IDF cosine score across project chunks.
  const qTokens = tokenizeSimple(query);
  const qSet = new Set(qTokens);
  const df = new Map();
  const chunkTokensList = chunks.map((c) => {
    const toks = tokenizeSimple(`${c.file_path || ""} ${c.content || ""}`);
    const seen = new Set();
    for (const t of toks) {
      if (qSet.has(t) && !seen.has(t)) {
        seen.add(t);
        df.set(t, (df.get(t) || 0) + 1);
      }
    }
    return toks;
  });

  const N = Math.max(1, chunks.length);
  const scored = [];
  for (let idx = 0; idx < chunks.length; idx++) {
    const chunk = chunks[idx];
    const dScore = denseScores.get(idx) || 0;

    // Sparse BM25/TF-IDF overlap over query tokens.
    const toks = chunkTokensList[idx];
    const tf = new Map();
    for (const t of toks) {
      if (qSet.has(t)) tf.set(t, (tf.get(t) || 0) + 1);
    }
    let lexical = 0;
    for (const qt of qSet) {
      const f = tf.get(qt) || 0;
      if (f > 0) {
        const idf = Math.log(1 + (N - (df.get(qt) || 0) + 0.5) / ((df.get(qt) || 0) + 0.5));
        lexical += ((1 + Math.log(f)) * idf) / Math.max(1, qSet.size);
      }
    }
    const tScore = Math.min(1, lexical / 2.5);

    const catBonus = chunk.category === predictedIntent && intentConf >= 0.2 ? weights.intent : 0;
    const head = String(chunk.content || "").slice(0, 120);
    const isSummary =
      head.includes("Summary for") || head.includes("Card") || chunk.source_type === "webpage";
    const summaryBonus = isSummary ? weights.summary : 0;
    const qBonus = getChunkQBonus(predictedIntent, chunk, rlState);

    const total =
      weights.dense * dScore +
      weights.tfidf * tScore +
      catBonus +
      summaryBonus +
      qBonus;

    if (total > 0) scored.push([total, idx]);
  }

  scored.sort((a, b) => b[0] - a[0]);
  const rankedChunks = scored.slice(0, topK).map(([, idx]) => chunks[idx]);

  if (returnPolicy) {
    return { rankedChunks, intent: predictedIntent, confidence: intentConf, policyName };
  }
  return { rankedChunks, intent: predictedIntent, confidence: intentConf };
}

export async function trainLocalMlAndIndex({
  projectName = getConfig().defaultProjectName,
  webpageUrls = [],
  syncDefaultAlias = true,
} = {}) {
  const cfg = getConfig();
  fs.mkdirSync(paths.modelsDir, { recursive: true });
  fs.mkdirSync(paths.datasetsDir, { recursive: true });

  const localSources = [
    path.join(paths.workspaceDir, "devsense-frontend"),
    path.join(paths.workspaceDir, "devsense-backend-node", "src"),
    path.join(paths.workspaceDir, "devsense-backend-node", "package.json"),
    path.join(paths.workspaceDir, "devsense-backend", "app"),
    path.join(paths.workspaceDir, "ReadME.md"),
  ].filter((p) => fs.existsSync(p));

  const corpus = extractDirectoryCorpus(localSources, {
    baseDir: paths.workspaceDir,
    maxChunks: Math.min(cfg.maxChunks, 1200),
    maxFileSizeKb: cfg.maxFileSizeKb,
  });

  const chunks = [...corpus.chunks];
  let crawledPages = 0;
  for (const url of webpageUrls || []) {
    const webChunks = await crawlLocalWebpageUrl(url, 8, 5000);
    crawledPages += webChunks.length;
    chunks.push(...webChunks);
  }

  if (chunks.length === 0) {
    throw new Error("No local webpage or code files found to train on.");
  }

  const samples = chunks.map((c) => ({
    text: `${c.file_path} ${c.content.slice(0, 600)}`,
    label: c.category || "architecture",
    weight: 1.0,
  }));

  const { datasetPath, intentModelPath, trainingReportPath } = mlPaths();
  fs.writeFileSync(
    datasetPath,
    samples.map((s) => JSON.stringify(s)).join("\n") + "\n",
    "utf8"
  );

  // Quick 80/20 holdout evaluation when dataset is large enough.
  let evalAccuracy = 1.0;
  if (samples.length >= 25) {
    const split = Math.floor(samples.length * 0.8);
    const modelEval = trainMultinomialNb(samples.slice(0, split));
    let correct = 0;
    const testSet = samples.slice(split);
    for (const row of testSet) {
      if (scoreIntentModel(modelEval, row.text).intent === row.label) correct += 1;
    }
    evalAccuracy = Math.round((correct / Math.max(1, testSet.length)) * 10000) / 10000;
  }

  const fullModel = trainMultinomialNb(samples);
  fs.writeFileSync(intentModelPath, JSON.stringify(fullModel), "utf8");

  const isExternalRepo =
    Boolean(projectName) &&
    ![cfg.defaultProjectName, "default", "local"].includes(projectName) &&
    fs.existsSync(path.join(paths.reposDir, projectName));
  const targetIndexProject = isExternalRepo ? cfg.defaultProjectName : projectName;

  const texts = chunks.map((c) => `${c.file_path || ""} ${c.source_type || ""}\n${c.content || ""}`);
  const embeddings = generateEmbeddingsBatch(texts, cfg.embedDim);
  const store = new VectorStore(targetIndexProject, cfg.embedDim);
  store.addEmbeddings(embeddings, chunks);
  store.save();

  if (syncDefaultAlias && targetIndexProject !== "default") {
    const defStore = new VectorStore("default", cfg.embedDim);
    defStore.addEmbeddings(embeddings, chunks);
    defStore.save();
  }

  const depGraph = buildDependencyGraph(corpus.files, targetIndexProject);

  const report = {
    trained_at: new Date().toISOString(),
    project_name: targetIndexProject,
    file_count: corpus.file_count,
    chunk_count: chunks.length,
    knowledge_card_count: chunks.filter((c) => c.content.includes("Summary for")).length,
    webpage_and_ui_chunks: chunks.filter((c) => ["webpage", "frontend_component"].includes(c.source_type)).length,
    crawled_live_pages: crawledPages,
    dataset_total_rows: samples.length,
    categories: INTENT_CLASSES,
    intent_eval_accuracy: evalAccuracy,
    dependency_nodes: depGraph.nodes.length,
    dependency_edges: depGraph.edges.length,
    runtime: "nodejs",
  };
  fs.writeFileSync(trainingReportPath, JSON.stringify(report, null, 2), "utf8");
  return report;
}

export function getTrainingReport() {
  const { trainingReportPath } = mlPaths();
  if (fs.existsSync(trainingReportPath)) {
    try {
      return JSON.parse(fs.readFileSync(trainingReportPath, "utf8"));
    } catch {
      // Ignore parse errors.
    }
  }
  return { status: "not_trained", models_dir: paths.modelsDir };
}
