import { useCallback, useEffect, useState } from "react";
import { Download, Eye, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { getSecurityAudit } from "../api";

const SEVERITY_BADGES = {
  critical: "bg-rose-100 border-rose-300 text-rose-900",
  high: "bg-amber-100 border-amber-300 text-amber-900",
  medium: "bg-sky-100 border-sky-300 text-sky-900",
  low: "bg-indigo-100 border-indigo-200 text-indigo-900",
};

export default function SecurityRadarPanel({ projectName, onOpenFile }) {
  const [audit, setAudit] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const runAudit = useCallback(async () => {
    if (!projectName) return;
    setLoading(true);
    setError("");
    try {
      const res = await getSecurityAudit({ project_name: projectName });
      setAudit(res);
    } catch (err) {
      setError(err.message || "Could not run security scan");
    } finally {
      setLoading(false);
    }
  }, [projectName]);

  useEffect(() => {
    runAudit();
  }, [runAudit]);

  const handleDownloadReport = () => {
    if (!audit?.report_markdown) return;
    const blob = new Blob([audit.report_markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${projectName || "repo"}-security-audit.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (!projectName) {
    return (
      <div className="p-8 rounded-2xl bg-white/90 border border-indigo-200 text-center text-slate-700">
        Select or ingest a repository first to run the Security, Secret Leak &amp; Health Radar.
      </div>
    );
  }

  const gradeColor =
    audit?.grade === "A"
      ? "bg-emerald-100 border-emerald-300 text-emerald-900"
      : audit?.grade === "B" || audit?.grade === "C"
      ? "bg-amber-100 border-amber-300 text-amber-900"
      : "bg-rose-100 border-rose-300 text-rose-900";

  return (
    <div className="space-y-5">
      <div className="p-6 rounded-2xl bg-white/95 border border-indigo-200 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center">
            <ShieldCheck className="w-5 h-5 text-indigo-700" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-slate-900">
              Security, Secret Leak &amp; Health Radar — {projectName}
            </h2>
            <p className="text-xs text-slate-600">
              Scans for hardcoded credentials, injection sinks, circular dependencies, and high blast-radius files
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadReport}
            disabled={!audit?.report_markdown}
            className="px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-emerald-700" />
            <span>Download Audit (.md)</span>
          </button>
          <button
            type="button"
            onClick={runAudit}
            disabled={loading}
            className="px-3.5 py-2 rounded-xl bg-sky-50 hover:bg-indigo-50 border border-indigo-200 text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-indigo-700 ${loading ? "animate-spin" : ""}`} />
            <span>Re-Scan Repo</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-slate-900">
          {error}
        </div>
      )}

      {audit && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            <div className={`col-span-2 p-4 rounded-2xl border shadow-sm flex items-center justify-between ${gradeColor}`}>
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider">Health Grade</div>
                <div className="text-xs mt-1">{audit.scanned_files} files scanned</div>
              </div>
              <div className="text-3xl font-extrabold">
                {audit.grade} <span className="text-base font-semibold">({audit.score}/100)</span>
              </div>
            </div>
            <div className="p-4 rounded-2xl bg-white border border-rose-200">
              <div className="text-xs text-slate-500">Critical / High</div>
              <div className="text-2xl font-bold text-rose-700">
                {(audit.summary?.critical || 0) + (audit.summary?.high || 0)}
              </div>
            </div>
            <div className="p-4 rounded-2xl bg-white border border-amber-200">
              <div className="text-xs text-slate-500">Medium</div>
              <div className="text-2xl font-bold text-amber-700">{audit.summary?.medium || 0}</div>
            </div>
            <div className="p-4 rounded-2xl bg-white border border-indigo-200">
              <div className="text-xs text-slate-500">Circular Imports</div>
              <div className="text-2xl font-bold text-indigo-700">{audit.summary?.circular_deps || 0}</div>
            </div>
            <div className="p-4 rounded-2xl bg-white border border-sky-200">
              <div className="text-xs text-slate-500">God Files</div>
              <div className="text-2xl font-bold text-sky-700">{audit.summary?.god_files || 0}</div>
            </div>
          </div>

          <div className="p-5 rounded-2xl bg-white/95 border border-indigo-200 shadow-sm space-y-3">
            <h3 className="font-bold text-slate-900 text-sm">
              Detected Security &amp; Structural Findings ({audit.findings?.length || 0})
            </h3>
            {audit.findings?.length === 0 ? (
              <div className="p-6 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-slate-800">
                No security leaks, dangerous sinks, or circular dependency cycles detected!
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[420px] overflow-y-auto">
                {audit.findings.map((f) => (
                  <div
                    key={f.id}
                    className="p-4 rounded-xl bg-sky-50/70 border border-indigo-200 flex flex-wrap items-start justify-between gap-3"
                  >
                    <div className="space-y-1 flex-1 min-w-[240px]">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${SEVERITY_BADGES[f.severity] || SEVERITY_BADGES.low}`}>
                          {f.severity}
                        </span>
                        <span className="font-semibold text-sm text-slate-900 flex items-center gap-1.5">
                          <ShieldAlert className="w-3.5 h-3.5 text-indigo-700" />
                          {f.title}
                        </span>
                      </div>
                      <div className="text-xs text-slate-600 font-mono">
                        {f.file}:{f.line}
                      </div>
                      <pre className="p-2 rounded-lg bg-white border border-indigo-100 text-[11px] text-slate-800 overflow-x-auto">
                        {f.snippet}
                      </pre>
                      <div className="text-xs text-slate-700">
                        <strong>Recommendation:</strong> {f.remediation}
                      </div>
                    </div>
                    {onOpenFile && (
                      <button
                        type="button"
                        onClick={() => onOpenFile({ path: f.file, start_line: f.line, end_line: f.line })}
                        className="px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50 border border-indigo-200 text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5 text-indigo-700" />
                        <span>Inspect Line</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
