import { useState } from "react";
import { ArrowRight, GitMerge, Network, Play } from "lucide-react";
import { runMultiRepoXRay } from "../api";
import MermaidDiagram from "./MermaidDiagram";

export default function MultiRepoXRayPanel({ indexedProjects = [] }) {
  const [selected, setSelected] = useState(() => indexedProjects.slice(0, 3));
  const [xray, setXray] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const toggleProject = (name) => {
    setSelected((prev) =>
      prev.includes(name) ? prev.filter((p) => p !== name) : [...prev, name]
    );
  };

  const handleAnalyze = async () => {
    const targets = selected.length > 0 ? selected : indexedProjects;
    if (targets.length === 0) {
      setError("Ingest at least one repository first to run Multi-Repo X-Ray.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await runMultiRepoXRay({ project_names: targets });
      setXray(res);
    } catch (err) {
      setError(err.message || "Multi-Repo X-Ray failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="p-6 rounded-2xl bg-white/95 border border-indigo-200 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-100 border border-indigo-200 flex items-center justify-center">
              <Network className="w-5 h-5 text-indigo-700" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">
                Multi-Repo Microservice X-Ray
              </h2>
              <p className="text-xs text-slate-600">
                Select multiple ingested repositories to trace frontend fetch/axios calls directly into backend API endpoints
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleAnalyze}
            disabled={loading || indexedProjects.length === 0}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 text-xs font-bold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5 text-indigo-800" />
            <span>{loading ? "Tracing Services..." : "Trace Selected Repos"}</span>
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          {indexedProjects.length === 0 ? (
            <span className="text-xs text-slate-500">No indexed projects available yet.</span>
          ) : (
            indexedProjects.map((name) => {
              const active = selected.includes(name);
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => toggleProject(name)}
                  className={`px-3 py-1.5 rounded-full border text-xs font-semibold cursor-pointer transition ${
                    active
                      ? "bg-indigo-100 border-indigo-400 text-slate-900"
                      : "bg-sky-50 border-indigo-200 text-slate-600 hover:bg-indigo-50"
                  }`}
                >
                  {active ? "✓ " : ""}{name}
                </button>
              );
            })
          )}
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-slate-900">
          {error}
        </div>
      )}

      {xray && (
        <div className="space-y-5">
          {xray.mermaid_diagram && (
            <MermaidDiagram
              chart={xray.mermaid_diagram}
              title="Cross-Repository Request Topology"
            />
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="p-5 rounded-2xl bg-white/95 border border-indigo-200 space-y-3">
              <h3 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                <GitMerge className="w-4 h-4 text-indigo-700" />
                <span>Traced Service-to-Service API Links ({xray.links?.length || 0})</span>
              </h3>
              {xray.links?.length === 0 ? (
                <p className="text-xs text-slate-600">
                  No direct cross-service endpoint matches found yet—try selecting both a frontend and backend repository!
                </p>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {xray.links.map((link, idx) => (
                    <div
                      key={`${link.path}-${idx}`}
                      className="p-3 rounded-xl bg-sky-50/75 border border-indigo-100 text-xs space-y-1"
                    >
                      <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                        <span>{link.from_service}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-indigo-600" />
                        <span>{link.to_service}</span>
                        <span className="ml-auto px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 font-mono">
                          {link.method} {link.path}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600 truncate">
                        {link.from_file} -&gt; {link.to_file}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-5 rounded-2xl bg-white/95 border border-indigo-200 space-y-3">
              <h3 className="font-bold text-slate-900 text-sm">
                Indexed Services &amp; Shared Environment Keys
              </h3>
              <div className="space-y-2.5 max-h-72 overflow-y-auto">
                {(xray.services || []).map((svc) => (
                  <div
                    key={svc.name}
                    className="p-3 rounded-xl bg-emerald-50/60 border border-emerald-200 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between font-bold text-slate-900">
                      <span>{svc.name}</span>
                      <span className="text-emerald-800">
                        {svc.endpoint_count} routes • {svc.outbound_calls_count} calls
                      </span>
                    </div>
                    {svc.env_vars?.length > 0 && (
                      <div className="text-[11px] text-slate-700 font-mono">
                        ENV: {svc.env_vars.slice(0, 8).join(", ")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
