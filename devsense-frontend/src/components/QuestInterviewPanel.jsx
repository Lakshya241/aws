import { useState } from "react";
import { Award, CheckCircle2, Play, Sparkles, Trophy } from "lucide-react";
import { evaluateQuest, generateQuest } from "../api";

export default function QuestInterviewPanel({ projectName, geminiApiKey }) {
  const [mode, setMode] = useState("quest");
  const [quest, setQuest] = useState(null);
  const [loading, setLoading] = useState(false);
  const [answers, setAnswers] = useState({});
  const [grades, setGrades] = useState({});
  const [gradingId, setGradingId] = useState(null);
  const [error, setError] = useState("");

  const handleStart = async (selectedMode = mode) => {
    if (!projectName) {
      setError("Select or ingest a repository first.");
      return;
    }
    setMode(selectedMode);
    setLoading(true);
    setError("");
    setGrades({});
    try {
      const res = await generateQuest({
        project_name: projectName,
        mode: selectedMode,
        gemini_api_key: geminiApiKey || undefined,
      });
      setQuest(res);
    } catch (err) {
      setError(err.message || "Could not generate codebase quest");
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitAnswer = async (ch) => {
    const ans = answers[ch.id] || "";
    setGradingId(ch.id);
    try {
      const res = await evaluateQuest({
        project_name: projectName,
        question: ch.prompt,
        target_file: ch.target_file,
        answer: ans,
        keywords: ch.keywords,
        xp: ch.xp,
        gemini_api_key: geminiApiKey || undefined,
      });
      setGrades((prev) => ({ ...prev, [ch.id]: res }));
    } catch (err) {
      setGrades((prev) => ({
        ...prev,
        [ch.id]: { score: 0, passed: false, feedback: err.message, xp_earned: 0 },
      }));
    } finally {
      setGradingId(null);
    }
  };

  const totalXp = Object.values(grades).reduce((acc, g) => acc + Number(g?.xp_earned || 0), 0);

  return (
    <div className="space-y-5">
      <div className="p-6 rounded-2xl bg-white/95 border border-indigo-200 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-purple-100 border border-purple-200 flex items-center justify-center">
            <Trophy className="w-5 h-5 text-purple-800" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-slate-900">
              Codebase Quest &amp; Mock Staff-Engineer Interview
            </h2>
            <p className="text-xs text-slate-600">
              Practice architecture, bug-hunt, and blast-radius questions grounded in {projectName || "your repo"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="px-3 py-1.5 rounded-full bg-amber-100 border border-amber-300 text-xs font-bold text-slate-900 inline-flex items-center gap-1.5">
            <Award className="w-3.5 h-3.5 text-amber-800" />
            <span>{totalXp} XP Earned</span>
          </span>
          <button
            type="button"
            onClick={() => handleStart("quest")}
            disabled={loading || !projectName}
            className="px-3.5 py-2 rounded-xl bg-sky-100 hover:bg-sky-200 border border-sky-300 text-xs font-bold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5 text-sky-900" />
            <span>Onboarding Quest</span>
          </button>
          <button
            type="button"
            onClick={() => handleStart("interview")}
            disabled={loading || !projectName}
            className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-indigo-200 to-purple-200 hover:shadow-sm border border-indigo-300 text-xs font-bold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5 text-indigo-900" />
            <span>Mock Repo Interview</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-slate-900">
          {error}
        </div>
      )}

      {loading && (
        <div className="p-8 rounded-2xl bg-white border border-indigo-200 text-center text-sm text-slate-600 animate-pulse">
          Generating repository-specific challenges...
        </div>
      )}

      {quest?.challenges && (
        <div className="space-y-4">
          {quest.challenges.map((ch) => {
            const grade = grades[ch.id];
            return (
              <div
                key={ch.id}
                className="p-5 rounded-2xl bg-white/95 border border-indigo-200 shadow-sm space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-slate-900 text-sm">
                    {ch.title}
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <span className="px-2.5 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 font-mono text-indigo-800">
                      {ch.target_file}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 font-semibold text-emerald-800">
                      +{ch.xp} XP
                    </span>
                  </div>
                </div>

                <p className="text-sm text-slate-800">{ch.prompt}</p>
                {ch.hint && (
                  <div className="text-xs text-slate-500">Hint: {ch.hint}</div>
                )}

                <textarea
                  rows={3}
                  value={answers[ch.id] || ""}
                  onChange={(e) => setAnswers((prev) => ({ ...prev, [ch.id]: e.target.value }))}
                  placeholder="Write your architectural explanation or solution..."
                  className="w-full p-3 rounded-xl bg-sky-50/70 border border-indigo-200 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
                />

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => handleSubmitAnswer(ch)}
                    disabled={gradingId === ch.id}
                    className="px-4 py-2 rounded-xl bg-indigo-100 hover:bg-indigo-200 border border-indigo-300 text-xs font-bold text-slate-900 cursor-pointer disabled:opacity-50"
                  >
                    {gradingId === ch.id ? "Evaluating..." : "Submit Answer for Grading"}
                  </button>

                  {grade && (
                    <div
                      className={`flex-1 min-w-[240px] p-3 rounded-xl border text-xs flex items-start gap-2 ${
                        grade.passed
                          ? "bg-emerald-50 border-emerald-200 text-slate-900"
                          : "bg-amber-50 border-amber-200 text-slate-900"
                      }`}
                    >
                      <CheckCircle2 className={`w-4 h-4 mt-0.5 flex-shrink-0 ${grade.passed ? "text-emerald-700" : "text-amber-700"}`} />
                      <div>
                        <div className="font-bold">
                          Score: {grade.score}/100 (+{grade.xp_earned} XP)
                        </div>
                        <div>{grade.feedback}</div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
