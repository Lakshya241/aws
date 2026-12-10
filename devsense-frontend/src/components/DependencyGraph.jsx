import { useEffect, useRef, useState } from "react";
import * as d3 from "d3";
import { Eye, Layers, ShieldAlert } from "lucide-react";
import { getFileGraph, impactAnalysis } from "../api";

export default function DependencyGraph({ dependencies, projectName, onOpenFile }) {
  const svgRef = useRef();
  const [graphMode, setGraphMode] = useState("files");
  const [selectedNode, setSelectedNode] = useState(null);
  const [fileGraph, setFileGraph] = useState(null);
  const [impactInfo, setImpactInfo] = useState(null);

  useEffect(() => {
    if (!projectName) return undefined;
    let active = true;
    getFileGraph({ project_name: projectName })
      .then((res) => {
        if (active) setFileGraph(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectName]);

  const effectiveMode =
    graphMode === "files" && fileGraph?.nodes?.length > 0 ? "files" : "packages";

  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return undefined;

    let nodes = [];
    let links = [];

    if (effectiveMode === "files" && fileGraph?.nodes?.length > 0) {
      const topFiles = [...fileGraph.nodes]
        .sort((a, b) => b.impact_score - a.impact_score || b.lines - a.lines)
        .slice(0, 32);
      const idSet = new Set(topFiles.map((n) => n.id));
      nodes = topFiles.map((n) => ({
        id: n.id,
        label: n.name,
        fullPath: n.id,
        group: n.risk_level === "high" || n.risk_level === "medium" ? 2 : 1,
        size: 13 + Math.min(14, n.impact_score * 2.5),
        version: `${n.lines} lines • impact ${n.impact_score}`,
        type: n.language,
        risk: n.risk_level,
      }));
      links = (fileGraph.edges || [])
        .filter((e) => idSet.has(e.source) && idSet.has(e.target))
        .slice(0, 60)
        .map((e) => ({ source: e.source, target: e.target, strength: 0.75 }));
    } else if (dependencies?.packages?.length > 0) {
      nodes = dependencies.packages.slice(0, 22).map((pkg, index) => ({
        id: `${pkg.name}-${index}`,
        label: pkg.name,
        group: pkg.type === "production" ? 1 : 2,
        size: 15 + (index % 4) * 4,
        ...pkg,
      }));
      for (let i = 1; i < Math.min(nodes.length, 7); i++) {
        links.push({ source: nodes[0].id, target: nodes[i].id, strength: 0.9 });
      }
      for (let i = 1; i < nodes.length; i++) {
        const next = (i + 3) % nodes.length;
        if (next !== i) {
          links.push({ source: nodes[i].id, target: nodes[next].id, strength: 0.65 });
        }
      }
    }

    d3.select(svgEl).selectAll("*").remove();
    if (nodes.length === 0) return undefined;

    const width = 900;
    const height = 500;
    const svg = d3
      .select(svgEl)
      .attr("width", "100%")
      .attr("height", height)
      .attr("viewBox", [0, 0, width, height])
      .style("background", "linear-gradient(135deg, #f8fafc 0%, #eef2ff 100%)");

    const simulation = d3
      .forceSimulation(nodes)
      .force(
        "link",
        d3
          .forceLink(links)
          .id((d) => d.id)
          .distance((d) => 115 / d.strength)
          .strength((d) => d.strength)
      )
      .force("charge", d3.forceManyBody().strength(-330).distanceMax(280))
      .force("center", d3.forceCenter(width / 2, height / 2))
      .force("collision", d3.forceCollide().radius((d) => d.size + 14).strength(0.85))
      .alphaDecay(0.025);

    const link = svg
      .append("g")
      .selectAll("line")
      .data(links)
      .join("line")
      .attr("stroke", "#94a3b8")
      .attr("stroke-opacity", 0.45)
      .attr("stroke-width", (d) => d.strength * 2.4)
      .style("pointer-events", "none");

    const drag = (sim) => {
      return d3
        .drag()
        .on("start", (event, d) => {
          if (!event.active) sim.alphaTarget(0.3).restart();
          d.fx = d.x;
          d.fy = d.y;
        })
        .on("drag", (event, d) => {
          d.fx = event.x;
          d.fy = event.y;
        })
        .on("end", (event, d) => {
          if (!event.active) sim.alphaTarget(0);
          d.fx = null;
          d.fy = null;
        });
    };

    const node = svg
      .append("g")
      .selectAll("g")
      .data(nodes)
      .join("g")
      .style("cursor", "pointer")
      .call(drag(simulation));

    node
      .append("circle")
      .attr("r", (d) => d.size + 5)
      .attr("fill", (d) => (d.group === 1 ? "rgba(56, 189, 248, 0.22)" : "rgba(244, 63, 94, 0.2)"));

    node
      .append("circle")
      .attr("r", (d) => d.size)
      .attr("fill", (d) => (d.group === 1 ? "#bae6fd" : effectiveMode === "files" ? "#fecdd3" : "#a7f3d0"))
      .attr("stroke", (d) => (d.group === 1 ? "#0284c7" : effectiveMode === "files" ? "#e11d48" : "#059669"))
      .attr("stroke-width", 2)
      .on("click", async (_, d) => {
        setSelectedNode(d);
        if (effectiveMode === "files" && d.fullPath && projectName) {
          try {
            const impact = await impactAnalysis({ file_path: d.fullPath, project_name: projectName });
            setImpactInfo(impact);
          } catch {
            setImpactInfo(null);
          }
        }
      })
      .on("mouseenter", function (_, d) {
        d3.select(this).transition().duration(160).attr("r", d.size * 1.2).attr("stroke-width", 3);
        link
          .style("stroke-opacity", (l) => (l.source.id === d.id || l.target.id === d.id ? 0.9 : 0.2))
          .style("stroke", (l) => (l.source.id === d.id || l.target.id === d.id ? "#4f46e5" : "#94a3b8"));
      })
      .on("mouseleave", function (_, d) {
        d3.select(this).transition().duration(160).attr("r", d.size).attr("stroke-width", 2);
        link.style("stroke-opacity", 0.45).style("stroke", "#94a3b8");
      });

    node
      .append("text")
      .text((d) => d.label.charAt(0).toUpperCase())
      .attr("text-anchor", "middle")
      .attr("dy", "0.35em")
      .attr("font-size", (d) => d.size * 0.72)
      .attr("font-weight", "bold")
      .attr("fill", "#0f172a")
      .style("pointer-events", "none");

    node
      .append("text")
      .text((d) => (d.label.length > 14 ? d.label.substring(0, 14) + "..." : d.label))
      .attr("x", 0)
      .attr("y", (d) => d.size + 17)
      .attr("text-anchor", "middle")
      .attr("font-size", "11px")
      .attr("font-weight", "600")
      .attr("fill", "#1e293b")
      .style("pointer-events", "none");

    simulation.on("tick", () => {
      nodes.forEach((d) => {
        d.x = Math.max(45, Math.min(width - 45, d.x));
        d.y = Math.max(45, Math.min(height - 45, d.y));
      });
      link
        .attr("x1", (d) => d.source.x)
        .attr("y1", (d) => d.source.y)
        .attr("x2", (d) => d.target.x)
        .attr("y2", (d) => d.target.y);
      node.attr("transform", (d) => `translate(${d.x},${d.y})`);
    });

    return () => simulation.stop();
  }, [dependencies, effectiveMode, fileGraph, projectName]);

  return (
    <div className="bg-white/85 border border-indigo-200 rounded-2xl p-6 shadow-md space-y-4">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h3 className="text-xl font-bold text-slate-900">
            Interactive Dependency &amp; Blast-Radius Graph
          </h3>
          <div className="text-xs text-slate-600">
            Click any node to compute downstream blast radius &amp; open file contents
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setGraphMode("files")}
            disabled={!fileGraph?.nodes?.length}
            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
              effectiveMode === "files"
                ? "bg-indigo-100 border-indigo-300 text-slate-900"
                : "bg-sky-50 border-indigo-200 text-slate-700"
            }`}
          >
            <Layers className="w-3.5 h-3.5 text-indigo-700" />
            <span>File Blast-Radius ({fileGraph?.nodes?.length || 0})</span>
          </button>
          <button
            type="button"
            onClick={() => setGraphMode("packages")}
            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer ${
              effectiveMode === "packages"
                ? "bg-indigo-100 border-indigo-300 text-slate-900"
                : "bg-sky-50 border-indigo-200 text-slate-700"
            }`}
          >
            Packages ({dependencies?.total || 0})
          </button>
        </div>
      </div>

      <div className="relative overflow-hidden rounded-xl border border-indigo-100">
        <svg ref={svgRef} className="w-full rounded-xl"></svg>

        {selectedNode && (
          <div className="absolute top-4 right-4 bg-white/95 border border-indigo-200 rounded-xl p-4 shadow-lg max-w-xs space-y-2">
            <div className="text-slate-900 font-semibold text-sm break-all">
              {selectedNode.fullPath || selectedNode.label}
            </div>
            <div className="text-xs text-slate-700">{selectedNode.version}</div>
            {impactInfo && (
              <div className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-slate-900 space-y-0.5">
                <div className="font-bold flex items-center gap-1">
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-700" />
                  <span>Blast Risk: {impactInfo.risk_level} (Score {impactInfo.impact_score})</span>
                </div>
                <div>Direct callers: {impactInfo.direct_dependencies?.length || 0}</div>
                <div>Indirect callers: {impactInfo.indirect_dependencies?.length || 0}</div>
              </div>
            )}
            {selectedNode.fullPath && onOpenFile && (
              <button
                type="button"
                onClick={() => onOpenFile({ path: selectedNode.fullPath })}
                className="w-full py-1.5 rounded-lg bg-sky-100 hover:bg-indigo-100 border border-indigo-200 text-xs font-semibold text-slate-900 inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5 text-indigo-700" />
                <span>Inspect File</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
