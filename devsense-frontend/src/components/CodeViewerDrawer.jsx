import { useEffect, useState } from "react";
import { Clock, FileCode2, ShieldAlert, X } from "lucide-react";
import { explainFileHistory, getFileContent } from "../api";
import FormattedText from "./FormattedText";

export default function CodeViewerDrawer({
  projectName,
  target,
  onClose,
  geminiApiKey,
}) {
  const [fileData, setFileData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [whyText, setWhyText] = useState("");
  const [loadingWhy, setLoadingWhy] = useState(false);

  const filePath = target?.path || "";
  const highlightStart = Number(target?.start_line || 0);
  const highlightEnd = Number(target?.end_line || 0);

  useEffect(() => {
    if (!projectName || !filePath) return undefined;
    let active = true;

    async function fetchContent() {
      setLoading(true);
      setError("");
      setWhyText("");
      try {
        const res = await getFileContent({ project_name: projectName, path: filePath });
        if (active) setFileData(res);
      } catch (err) {
        if (active) setError(err.message || "Could not load file contents");
      } finally {
        if (active) setLoading(false);
      }
    }

    fetchContent();
    return () => {
      active = false;
    };
  }, [projectName, filePath]);

  if (!target) return null;

  const handleExplainWhy = async () => {
    setLoadingWhy(true);
    try {
      const res = await explainFileHistory({
        project_name: projectName,
        file_path: fileData?.path || filePath,
        gemini_api_key: geminiApiKey || undefined,
      });
      setWhyText(res.explanation || "No history notes returned.");
    } catch (err) {
      setWhyText(`Error explaining file history: ${err.message}`);
    } finally {
      setLoadingWhy(false);
    }
  };

  const lines = fileData?.content ? fileData.content.split(/\r?\n/) : [];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/20 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl h-full bg-white border-l border-indigo-200 shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-5 border-b border-indigo-100 bg-gradient-to-r from-sky-50 via-white to-indigo-50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-100 border border-indigo-200 flex items-center justify-center flex-shrink-0">
              <FileCode2 className="w-5 h-5 text-indigo-700" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 truncate">{filePath}</h3>
              <p className="text-xs text-slate-600">
                {fileData
                  ? `${fileData.language} • ${fileData.line_count} lines • Blast Risk: ${fileData.impact?.risk || "none"} (score ${fileData.impact?.score || 0})`
                  : "Loading source inspector..."}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExplainWhy}
              disabled={loadingWhy || !fileData}
              className="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Clock className="w-3.5 h-3.5 text-amber-700" />
              <span>{loadingWhy ? "Checking Git..." : "Why Was This Written?"}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-white hover:bg-rose-50 border border-indigo-200 text-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {whyText && (
            <div className="p-4 rounded-xl bg-amber-50/80 border border-amber-200 text-xs text-slate-900">
              <FormattedText text={whyText} />
            </div>
          )}

          {fileData?.impact && fileData.impact.score > 0 && (
            <div className="p-3.5 rounded-xl bg-sky-50 border border-indigo-200 text-xs text-slate-800 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-indigo-700 flex-shrink-0" />
              <span>
                <strong>Dependents:</strong>{" "}
                {(fileData.impact.direct || []).slice(0, 4).join(", ") || "None"}
              </span>
            </div>
          )}

          {loading ? (
            <div className="p-8 text-center text-sm text-slate-600 animate-pulse">
              Loading source lines...
            </div>
          ) : error ? (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-sm text-slate-900">
              {error}
            </div>
          ) : (
            <div className="rounded-xl border border-indigo-200 bg-sky-50/40 overflow-x-auto font-mono text-xs">
              {lines.slice(0, 600).map((line, idx) => {
                const lineNum = idx + 1;
                const isHighlighted =
                  highlightStart > 0 &&
                  lineNum >= highlightStart &&
                  lineNum <= (highlightEnd || highlightStart);
                return (
                  <div
                    key={lineNum}
                    className={`flex px-3 py-0.5 ${
                      isHighlighted ? "bg-indigo-100/90 border-l-4 border-indigo-600" : "hover:bg-white/80"
                    }`}
                  >
                    <span className="w-12 flex-shrink-0 select-none text-slate-400 text-right pr-3">
                      {lineNum}
                    </span>
                    <pre className="whitespace-pre text-slate-900">{line || " "}</pre>
                  </div>
                );
              })}
              {lines.length > 600 && (
                <div className="p-3 text-center text-xs text-slate-500 border-t border-indigo-100">
                  Showing first 600 of {lines.length} lines.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
