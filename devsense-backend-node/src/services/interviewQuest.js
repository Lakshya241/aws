import { getConfig } from "../config.js";
import { buildRichFileGraph, readProjectFileContent } from "./fileExplorer.js";
import { generateResponse, getGeminiApiKey, isGeminiConfigured } from "./llmService.js";
import { VectorStore } from "./vectorStore.js";

export async function generateCodebaseQuest({
  storageProject,
  displayProject,
  mode = "quest",
  allowLocalWorkspace = false,
  geminiApiKey = null,
}) {
  const cfg = getConfig();
  const graph = buildRichFileGraph({ storageProject, displayProject, allowLocalWorkspace });
  const vs = new VectorStore(storageProject, cfg.embedDim);
  vs.load();

  const sortedByImpact = [...graph.nodes].sort((a, b) => b.impact_score - a.impact_score || b.lines - a.lines);
  const topHighImpact = sortedByImpact[0] || { id: "src/index.js", lines: 50, impact_score: 1 };
  const entryCandidate =
    graph.nodes.find((n) => /(main|app|server|index|dashboard)\./i.test(n.name)) ||
    sortedByImpact[1] ||
    topHighImpact;
  const leafCandidate = sortedByImpact[Math.min(2, sortedByImpact.length - 1)] || topHighImpact;

  const sampleSnippets = vs.metadata.slice(0, 6).map((c) => `${c.file_path}: ${String(c.content || "").slice(0, 350)}`);

  let challenges = [
    {
      id: "lvl-1",
      level: 1,
      xp: 100,
      title: mode === "interview" ? "System Entry & Request Lifecycle" : "Level 1: Trace the Entry Point",
      target_file: entryCandidate.id,
      prompt: `Explain the core responsibility of \`${entryCandidate.id}\` (${entryCandidate.lines} lines) in '${displayProject}' and how control flows from it to other modules.`,
      hint: `Inspect imports and exports inside ${entryCandidate.id} (${entryCandidate.imports_count || 0} outbound imports).`,
      keywords: [entryCandidate.name.split(".")[0].toLowerCase(), entryCandidate.district.toLowerCase(), "import", "route", "component", "api"],
    },
    {
      id: "lvl-2",
      level: 2,
      xp: 150,
      title: mode === "interview" ? "Blast Radius & Coupling Bottleneck" : "Level 2: High-Impact Hub Analysis",
      target_file: topHighImpact.id,
      prompt: `\`${topHighImpact.id}\` has the highest blast radius (impact score ${topHighImpact.impact_score}, ${topHighImpact.dependents_count || 0} dependents). What could break if you modify its public interface, and how would you safely refactor or test it?`,
      hint: `Check direct callers referencing ${topHighImpact.name} and consider backward-compatible adapters or unit tests.`,
      keywords: [topHighImpact.name.split(".")[0].toLowerCase(), "test", "depend", "interface", "refactor", "compat"],
    },
    {
      id: "lvl-3",
      level: 3,
      xp: 200,
      title: mode === "interview" ? "Scaling, Security & Reliability Tradeoffs" : "Level 3: Hardening & Production Readiness",
      target_file: leafCandidate.id,
      prompt: `If '${displayProject}' scales to 10x traffic across teams, which state, database, API, or error-handling bottleneck around \`${leafCandidate.id}\` or its layer should be hardened first?`,
      hint: `Think about caching, input validation, rate limits, persistence, and error boundaries.`,
      keywords: ["cache", "auth", "valid", "error", "scale", "async", "limit", leafCandidate.district.toLowerCase()],
    },
  ];

  if (isGeminiConfigured(geminiApiKey) && graph.nodes.length > 0) {
    const aiPrompt =
      `Create 3 sharp interactive ${mode === "interview" ? "staff-engineer interview" : "onboarding quest"} challenges strictly based on repository '${displayProject}'.\n` +
      `Top files: ${sortedByImpact.slice(0, 6).map((n) => `${n.id} (lines:${n.lines}, impact:${n.impact_score})`).join(", ")}\n` +
      `Snippets:\n${sampleSnippets.join("\n---\n")}\n\n` +
      `Return ONLY valid JSON array of 3 objects: [{"level":1,"xp":100,"title":"...","target_file":"...","prompt":"...","hint":"...","keywords":["word1","word2"]}]`;
    try {
      const resp = await generateResponse({
        prompt: aiPrompt,
        retrievedChunks: [],
        apiKey: getGeminiApiKey(geminiApiKey),
      });
      const start = resp.indexOf("[");
      const end = resp.lastIndexOf("]");
      if (start !== -1 && end > start) {
        const parsed = JSON.parse(resp.slice(start, end + 1));
        if (Array.isArray(parsed) && parsed.length > 0) {
          challenges = parsed.slice(0, 3).map((item, idx) => ({
            id: `lvl-${idx + 1}`,
            level: item.level || idx + 1,
            xp: item.xp || (idx + 1) * 100,
            title: item.title || `Challenge ${idx + 1}`,
            target_file: item.target_file || topHighImpact.id,
            prompt: item.prompt || challenges[idx].prompt,
            hint: item.hint || "",
            keywords: Array.isArray(item.keywords) ? item.keywords : [],
          }));
        }
      }
    } catch {
      // Keep deterministic grounded challenges.
    }
  }

  return {
    project_name: displayProject,
    mode,
    total_xp_available: challenges.reduce((sum, c) => sum + Number(c.xp || 100), 0),
    challenges,
  };
}

export async function evaluateQuestAnswer({
  storageProject,
  displayProject,
  question,
  targetFile = "",
  answer,
  keywords = [],
  xp = 100,
  allowLocalWorkspace = false,
  geminiApiKey = null,
}) {
  const cleanAns = String(answer || "").trim();
  if (cleanAns.length < 10) {
    return {
      score: 15,
      xp_earned: 0,
      passed: false,
      feedback: "Please write a slightly more detailed explanation referencing repository files, flows, or tradeoffs.",
    };
  }

  const fileInfo = targetFile
    ? readProjectFileContent({ storageProject, relPath: targetFile, allowLocalWorkspace })
    : { found: false };

  if (isGeminiConfigured(geminiApiKey)) {
    const evalPrompt =
      `You are grading a developer's answer on repository '${displayProject}'.\n` +
      `Question: ${question}\n` +
      `Target File (${targetFile}):\n${String(fileInfo.content || "").slice(0, 2800)}\n\n` +
      `Developer Answer: ${cleanAns}\n\n` +
      `Return ONLY valid JSON: {"score": 0-100 integer, "passed": boolean, "feedback": "2 concise constructive sentences", "ideal_points": ["point 1", "point 2"]}`;
    try {
      const resp = await generateResponse({
        prompt: evalPrompt,
        retrievedChunks: [],
        apiKey: getGeminiApiKey(geminiApiKey),
      });
      const s = resp.indexOf("{");
      const e = resp.lastIndexOf("}");
      if (s !== -1 && e > s) {
        const parsed = JSON.parse(resp.slice(s, e + 1));
        const score = Math.max(0, Math.min(100, Number.parseInt(parsed.score ?? 75, 10) || 75));
        const passed = score >= 60;
        return {
          score,
          passed,
          xp_earned: passed ? Math.round((xp * score) / 100) : Math.round(xp * 0.2),
          feedback: parsed.feedback || "Good technical grounding.",
          ideal_points: parsed.ideal_points || [],
        };
      }
    } catch {
      // Fall through to deterministic grader.
    }
  }

  const lower = cleanAns.toLowerCase();
  const codeTokens = (
    String(fileInfo.content || "")
      .toLowerCase()
      .match(/\b[a-z][a-z0-9_]{2,20}\b/g) || []
  ).slice(0, 25);
  const baseTerms = new Set(
    [
      ...(keywords || []).map((k) => String(k).toLowerCase()),
      targetFile ? targetFile.split("/").pop().split(".")[0].toLowerCase() : "",
      ...codeTokens,
      "import",
      "api",
      "route",
      "state",
      "error",
      "test",
      "server",
      "endpoint",
    ].filter((t) => t.length >= 3)
  );

  let hits = 0;
  for (const term of baseTerms) {
    if (lower.includes(term)) hits += 1;
  }
  const lengthBonus = Math.min(35, Math.floor(cleanAns.length / 2.5));
  const hitScore = Math.min(65, Math.round((hits / Math.max(1, Math.min(3, baseTerms.size))) * 65));
  const score = Math.max(30, Math.min(98, lengthBonus + hitScore));
  const passed = score >= 60;

  return {
    score,
    passed,
    xp_earned: passed ? Math.round((xp * score) / 100) : Math.round(xp * 0.2),
    feedback: passed
      ? `Strong answer! You covered key concepts around ${targetFile || displayProject} and earned ${Math.round((xp * score) / 100)} XP.`
      : `Partial credit (${score}%). Try mentioning specific module symbols, dependencies, or failure modes inside ${targetFile || "the codebase"}.`,
    ideal_points: Array.from(baseTerms).slice(0, 4),
  };
}
