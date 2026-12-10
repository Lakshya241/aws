import { useEffect, useId, useRef, useState } from "react";
import mermaid from "mermaid";
import { Download } from "lucide-react";

let mermaidInitialized = false;
let mermaidRenderSeq = 0;

const BLOCKED_SVG_TAGS = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "audio",
  "video",
  "form",
  "input",
  "button",
  "link",
  "meta",
  "base",
]);

function isUnsafeUri(value) {
  const normalized = String(value || "")
    .replace(/\s+/g, "")
    .toLowerCase();
  return (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:") ||
    normalized.startsWith("data:text/html")
  );
}

/**
 * Parse and sanitize Mermaid-generated SVG DOM before mounting it safely via DOM refs.
 * Uses text/html parsing because Mermaid v12 foreignObject labels emit HTML5 tags like <br>.
 */
function parseSanitizedSvg(rawSvg) {
  if (!rawSvg || typeof DOMParser === "undefined") return null;
  const parser = new DOMParser();
  const htmlDoc = parser.parseFromString(String(rawSvg), "text/html");
  let root = htmlDoc.body?.querySelector("svg");
  if (!root) {
    const xmlDoc = parser.parseFromString(String(rawSvg), "image/svg+xml");
    const candidate = xmlDoc.documentElement;
    if (candidate && candidate.tagName.toLowerCase() === "svg" && !candidate.querySelector("parsererror")) {
      root = candidate;
    }
  }
  if (!root) {
    return null;
  }

  for (const el of Array.from(root.querySelectorAll("*"))) {
    if (BLOCKED_SVG_TAGS.has(el.tagName.toLowerCase())) {
      el.remove();
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (
        name.startsWith("on") ||
        name === "srcdoc" ||
        ((name === "href" || name === "xlink:href" || name === "src") && isUnsafeUri(attr.value))
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }

  for (const attr of Array.from(root.attributes)) {
    if (attr.name.toLowerCase().startsWith("on")) {
      root.removeAttribute(attr.name);
    }
  }
  return root;
}

export default function MermaidDiagram({ chart = "", title = "Architecture Diagram" }) {
  const renderId = useId().replace(/:/g, "_");
  const svgContainerRef = useRef(null);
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
        securityLevel: "strict",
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

    mermaidRenderSeq += 1;
    const uniqueGraphId = `devsense_mermaid_${renderId}_${mermaidRenderSeq}`;

    mermaid
      .render(uniqueGraphId, raw)
      .then(({ svg }) => {
        if (!active) return;
        const sanitizedRoot = parseSanitizedSvg(svg);
        if (!sanitizedRoot) {
          setRenderError("Could not sanitize Mermaid SVG output");
          setSvgMarkup("");
          return;
        }
        const serialized = new XMLSerializer().serializeToString(sanitizedRoot);
        setSvgMarkup(serialized);
        setRenderError("");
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

  useEffect(() => {
    const container = svgContainerRef.current;
    if (!container) return;
    if (!svgMarkup) {
      container.replaceChildren();
      return;
    }
    const sanitizedRoot = parseSanitizedSvg(svgMarkup);
    if (sanitizedRoot) {
      container.replaceChildren(document.importNode(sanitizedRoot, true));
    }
  }, [svgMarkup]);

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
          ref={svgContainerRef}
          className="overflow-x-auto flex justify-center py-2"
        />
      ) : (
        <div className="text-xs text-slate-500 animate-pulse py-4 text-center">
          Rendering interactive flowchart...
        </div>
      )}
    </div>
  );
}
