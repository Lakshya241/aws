import { useEffect, useId, useState } from "react";
import mermaid from "mermaid";
import { Download } from "lucide-react";

let mermaidInitialized = false;

export default function MermaidDiagram({ chart = "", title = "Architecture Diagram" }) {
  const renderId = useId().replace(/:/g, "_");
  const [svgMarkup, setSvgMarkup] = useState("");
  const [renderError, setRenderError] = useState("");

  useEffect(() => {
    let active = true;
    const raw = String(chart || "").trim();
    if (!raw) {
      return undefined;
    }

    if (!mermaidInitialized) {
      mermaid.initialize({
        startOnLoad: false,
        theme: "base",
        themeVariables: {
          primaryColor: "#e0f2fe",
          primaryTextColor: "#0f172a",
          primaryBorderColor: "#6366f1",
          lineColor: "#4f46e5",
          secondaryColor: "#eef2ff",
          tertiaryColor: "#f8fafc",
          fontFamily: "Inter, system-ui, sans-serif",
        },
      });
      mermaidInitialized = true;
    }

    mermaid
      .render(`devsense_mermaid_${renderId}`, raw)
      .then(({ svg }) => {
        if (active) {
          setSvgMarkup(svg);
          setRenderError("");
        }
      })
      .catch((err) => {
        if (active) {
          setRenderError(err?.message || "Could not render Mermaid diagram");
          setSvgMarkup("");
        }
      });

    return () => {
      active = false;
    };
  }, [chart, renderId]);

  const handleDownloadSvg = () => {
    if (!svgMarkup) return;
    const blob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.svg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (!chart?.trim()) return null;

  return (
    <div className="rounded-xl bg-white border border-indigo-200 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-indigo-700">
          {title}
        </span>
        {svgMarkup && (
          <button
            type="button"
            onClick={handleDownloadSvg}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-indigo-50 border border-indigo-200 text-xs font-semibold text-slate-900 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-indigo-700" />
            <span>Download SVG</span>
          </button>
        )}
      </div>

      {renderError ? (
        <pre className="p-3 rounded-lg bg-sky-50 border border-indigo-100 text-xs text-slate-800 overflow-x-auto">
          {chart}
        </pre>
      ) : svgMarkup ? (
        <div
          className="overflow-x-auto flex justify-center py-2"
          // Safe local mermaid SVG generated from repository structure
          dangerouslySetInnerHTML={{ __html: svgMarkup }}
        />
      ) : (
        <div className="text-xs text-slate-500 animate-pulse py-4 text-center">
          Rendering interactive flowchart...
        </div>
      )}
    </div>
  );
}
