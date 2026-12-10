import { useEffect, useState } from "react";
import { Bug, Clock, Play, Sparkles, Terminal } from "lucide-react";
import { explainFileHistory, getTimeTravel, runSandboxCheck } from "../api";
import FormattedText from "./FormattedText";

const DEFAULT_HTML_SNIPPET = `<div style="font-family: system-ui; padding: 20px; background: #eef6ff; border-radius: 12px;">
  <h2 style="margin: 0 0 8px; color: #0f172a;">DevSense In-Browser Live Preview</h2>
  <p style="color: #334155;">Edit HTML/JS live or test error recovery with Debug Errors.</p>
  <button onclick="document.getElementById('out').textContent = 'Clicked at ' + new Date().toLocaleTimeString()"
    style="padding: 8px 14px; border-radius: 8px; border: 1px solid #6366f1; background: #fff; cursor: pointer;">
    Test Event
  </button>
  <p id="out" style="margin-top: 10px; font-weight: 600; color: #4338ca;"></p>
</div>`;

const DEFAULT_JS_SNIPPET = `function checkOrderTotal(items) {
  return items.reduce((sum, item) => sum + item.price, 0);
}
console.log("Total:", checkOrderTotal([{ price: 120 }, { price: 80 }]));`;

export default function TimeTravelAndSandboxPanel({
  projectName,
  geminiApiKey,
  onSyncCityFilter,
  onSendErrorToDebugger,
}) {
  const [timelineData, setTimelineData] = useState(null);
  const [sliderIdx, setSliderIdx] = useState(0);
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [whyFile, setWhyFile] = useState("");
  const [whyResult, setWhyResult] = useState("");
  const [loadingWhy, setLoadingWhy] = useState(false);

  const [sandboxLang, setSandboxLang] = useState("javascript");
  const [sandboxCode, setSandboxCode] = useState(DEFAULT_JS_SNIPPET);
  const [sandboxResult, setSandboxResult] = useState(null);
  const [runningSandbox, setRunningSandbox] = useState(false);

  useEffect(() => {
    if (!projectName) return undefined;
    let active = true;
    async function loadTimeline() {
      setLoadingTimeline(true);
      try {
        const res = await getTimeTravel({ project_name: projectName });
        if (active) {
          setTimelineData(res);
          const lastIdx = Math.max(0, (res.timeline?.length || 1) - 1);
          setSliderIdx(lastIdx);
          if (res.timeline?.[lastIdx]?.visible_files?.[0]) {
            setWhyFile(res.timeline[lastIdx].visible_files[0]);
          }
        }
      } catch {
        if (active) setTimelineData(null);
      } finally {
        if (active) setLoadingTimeline(false);
      }
    }
    loadTimeline();
    return () => {
      active = false;
    };
  }, [projectName]);

  const activeCommit = timelineData?.timeline?.[sliderIdx] || null;

  const handleSliderChange = (idx) => {
    setSliderIdx(idx);
    const snap = timelineData?.timeline?.[idx];
    if (snap && onSyncCityFilter) {
      onSyncCityFilter(snap.visible_files);
    }
  };

  const handleExplainFile = async () => {
    if (!projectName || !whyFile.trim()) return;
    setLoadingWhy(true);
    try {
      const res = await explainFileHistory({
        project_name: projectName,
        file_path: whyFile.trim(),
        gemini_api_key: geminiApiKey || undefined,
      });
      setWhyResult(res.explanation || "");
    } catch (err) {
      setWhyResult(`Failed: ${err.message}`);
    } finally {
      setLoadingWhy(false);
    }
  };

  const handleRunSandbox = async () => {
    if (sandboxLang === "html") {
      setSandboxResult({ ok: true, output: "HTML live preview updated below." });
      return;
    }
    setRunningSandbox(true);
    try {
      const res = await runSandboxCheck({ code: sandboxCode, language: sandboxLang });
      setSandboxResult(res);
    } catch (err) {
      setSandboxResult({ ok: false, error: err.message, stack: err.message });
    } finally {
      setRunningSandbox(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Commit Time Travel Section */}
      <div className="p-6 rounded-2xl bg-white/95 border border-indigo-200 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center">
              <Clock className="w-5 h-5 text-amber-700" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">
                Time-Travel Architecture &amp; Git Blame Storyteller
              </h2>
              <p className="text-xs text-slate-600">
                Scrub repository history to see growth over time or ask why any module was built this way
              </p>
            </div>
          </div>
          {timelineData && (
            <span className="px-3 py-1 rounded-full bg-sky-50 border border-indigo-200 text-xs font-semibold text-indigo-800">
              Source: {timelineData.source}
            </span>
          )}
        </div>

        {loadingTimeline ? (
          <div className="p-4 text-xs text-slate-600 animate-pulse">Loading commit timeline...</div>
        ) : activeCommit ? (
          <div className="p-4 rounded-xl bg-sky-50/75 border border-indigo-200 space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-700">
              <span className="font-bold text-slate-900">
                [{activeCommit.sha}] {activeCommit.message}
              </span>
              <span>
                {activeCommit.author} • {String(activeCommit.date || "").slice(0, 10)}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(0, (timelineData?.timeline?.length || 1) - 1)}
              value={sliderIdx}
              onChange={(e) => handleSliderChange(Number(e.target.value))}
              className="w-full accent-indigo-600 cursor-pointer"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-700">
                Active files at this commit snapshot: <strong>{activeCommit.visible_file_count}</strong> / {timelineData.total_files}
              </span>
              {onSyncCityFilter && (
                <button
                  type="button"
                  onClick={() => onSyncCityFilter(null)}
                  className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 cursor-pointer"
                >
                  Reset 3D City to Full Repo
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="p-4 rounded-xl bg-sky-50 border border-indigo-100 text-xs text-slate-600">
            Select or ingest a repository to browse its commit history.
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={whyFile}
            onChange={(e) => setWhyFile(e.target.value)}
            placeholder="Enter relative file path (e.g., src/App.jsx)..."
            className="flex-1 min-w-[220px] px-3 py-2 rounded-xl bg-sky-50 border border-indigo-200 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
          />
          <button
            type="button"
            onClick={handleExplainFile}
            disabled={loadingWhy || !whyFile.trim() || !projectName}
            className="px-4 py-2 rounded-xl bg-amber-100 hover:bg-amber-200 border border-amber-300 text-xs font-bold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-800" />
            <span>{loadingWhy ? "Analyzing History..." : "Explain Why This File Exists"}</span>
          </button>
        </div>

        {whyResult && (
          <div className="p-4 rounded-xl bg-amber-50/75 border border-amber-200 text-xs text-slate-900">
            <FormattedText text={whyResult} />
          </div>
        )}
      </div>

      {/* Live Sandbox Section */}
      <div className="p-6 rounded-2xl bg-white/95 border border-indigo-200 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center">
              <Terminal className="w-5 h-5 text-emerald-700" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">
                In-Browser Sandbox Runner &amp; Auto-Crash Pipe
              </h2>
              <p className="text-xs text-slate-600">
                Run isolated JavaScript / JSON checks or live HTML previews — pipe any crash straight to Debug Errors &amp; PR Fixer
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSandboxLang("javascript");
                setSandboxCode(DEFAULT_JS_SNIPPET);
                setSandboxResult(null);
              }}
              className={`px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer ${
                sandboxLang === "javascript" ? "bg-indigo-100 border-indigo-300 text-slate-900" : "bg-sky-50 border-indigo-200 text-slate-700"
              }`}
            >
              JS / Node VM
            </button>
            <button
              type="button"
              onClick={() => {
                setSandboxLang("html");
                setSandboxCode(DEFAULT_HTML_SNIPPET);
                setSandboxResult(null);
              }}
              className={`px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer ${
                sandboxLang === "html" ? "bg-indigo-100 border-indigo-300 text-slate-900" : "bg-sky-50 border-indigo-200 text-slate-700"
              }`}
            >
              Live HTML Preview
            </button>
            <button
              type="button"
              onClick={handleRunSandbox}
              disabled={runningSandbox}
              className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-emerald-200 to-sky-200 border border-emerald-300 text-xs font-bold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 text-emerald-800" />
              <span>{runningSandbox ? "Running..." : "Run Sandbox"}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <textarea
            value={sandboxCode}
            onChange={(e) => setSandboxCode(e.target.value)}
            rows={10}
            className="w-full p-3.5 rounded-xl bg-sky-50/60 border border-indigo-200 font-mono text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
          />

          <div className="rounded-xl border border-indigo-200 bg-sky-50/40 p-3.5 min-h-[220px] flex flex-col justify-between">
            {sandboxLang === "html" ? (
              <iframe
                title="Live HTML Sandbox Preview"
                sandbox="allow-scripts"
                srcDoc={sandboxCode}
                className="w-full h-56 bg-white rounded-lg border border-indigo-100"
              />
            ) : sandboxResult ? (
              <div className="space-y-3">
                <div
                  className={`p-3 rounded-lg border text-xs font-mono whitespace-pre-wrap ${
                    sandboxResult.ok
                      ? "bg-emerald-50 border-emerald-200 text-slate-900"
                      : "bg-rose-50 border-rose-200 text-rose-900"
                  }`}
                >
                  {sandboxResult.ok ? sandboxResult.output : sandboxResult.stack || sandboxResult.error}
                </div>
                {!sandboxResult.ok && onSendErrorToDebugger && (
                  <button
                    type="button"
                    onClick={() => onSendErrorToDebugger(sandboxResult.stack || sandboxResult.error)}
                    className="px-3.5 py-2 rounded-xl bg-rose-100 hover:bg-rose-200 border border-rose-300 text-xs font-bold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Bug className="w-3.5 h-3.5 text-rose-800" />
                    <span>Send Crash to Debug Errors &amp; Propose PR</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="text-xs text-slate-500 m-auto text-center">
                Click <strong>Run Sandbox</strong> to execute isolated JS code or trigger a sample crash to test Auto-Debug.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
