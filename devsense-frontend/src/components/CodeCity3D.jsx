import { Component, useEffect, useMemo, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls, Line } from "@react-three/drei";
import { Box, Eye, Layers, RotateCw, Search, Sparkles } from "lucide-react";
import { getFileGraph } from "../api";

class WebGLBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="h-full w-full flex flex-col items-center justify-center p-8 text-center bg-sky-50">
          <Box className="w-10 h-10 text-indigo-600 mb-3" />
          <p className="text-sm font-semibold text-slate-900">
            3D WebGL context unavailable on this browser — use the City Directory Cards below!
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

const RISK_COLORS = {
  high: "#f43f5e",
  medium: "#f59e0b",
  low: "#0ea5e9",
  none: "#6366f1",
};

const LANG_COLORS = {
  Python: "#0284c7",
  JavaScript: "#eab308",
  "React JSX": "#6366f1",
  TypeScript: "#2563eb",
  "React TSX": "#4f46e5",
  HTML: "#ec4899",
  CSS: "#a855f7",
  Markdown: "#10b981",
  JSON: "#14b8a6",
};

function computeCityLayout(nodes) {
  if (!nodes || nodes.length === 0) return { buildings: [], districtPads: [] };

  const byDistrict = new Map();
  for (const node of nodes) {
    const d = node.district || "root";
    if (!byDistrict.has(d)) byDistrict.set(d, []);
    byDistrict.get(d).push(node);
  }

  const districtNames = Array.from(byDistrict.keys()).sort();
  const cols = Math.max(1, Math.ceil(Math.sqrt(districtNames.length)));
  const blockSpacing = 8.5;

  const districtPads = [];
  const buildings = [];

  districtNames.forEach((dName, dIdx) => {
    const gx = dIdx % cols;
    const gz = Math.floor(dIdx / cols);
    const centerX = (gx - (cols - 1) / 2) * blockSpacing;
    const centerZ = (gz - (Math.ceil(districtNames.length / cols) - 1) / 2) * blockSpacing;

    const files = byDistrict.get(dName);
    const innerCols = Math.max(1, Math.ceil(Math.sqrt(files.length)));
    const innerStep = Math.min(1.65, 6.2 / Math.max(1, innerCols));

    const padW = Math.max(3.6, innerCols * innerStep + 1.4);
    const innerRows = Math.ceil(files.length / innerCols);
    const padD = Math.max(3.6, innerRows * innerStep + 1.4);

    districtPads.push({
      name: dName,
      x: centerX,
      z: centerZ,
      width: padW,
      depth: padD,
      count: files.length,
    });

    files.forEach((node, fIdx) => {
      const fx = fIdx % innerCols;
      const fz = Math.floor(fIdx / innerCols);
      const bx = centerX + (fx - (innerCols - 1) / 2) * innerStep;
      const bz = centerZ + (fz - (innerRows - 1) / 2) * innerStep;
      const height = 0.45 + Math.min(8.0, Math.sqrt(node.lines || 20) * 0.34);
      const width = Math.min(innerStep * 0.72, 0.52 + Math.min(0.55, Math.sqrt((node.dependents_count || 0) + 1) * 0.16));

      buildings.push({
        ...node,
        x: bx,
        z: bz,
        height,
        width,
      });
    });
  });

  return { buildings, districtPads };
}

function CityScene({
  buildings,
  districtPads,
  edges,
  colorMode,
  selectedId,
  hoveredId,
  visibleSet,
  autoRotate,
  onSelect,
  onHover,
}) {
  const posById = useMemo(() => {
    const map = new Map();
    for (const b of buildings) {
      map.set(b.id, [b.x, b.height, b.z]);
    }
    return map;
  }, [buildings]);

  const activeFocusId = selectedId || hoveredId;
  const activeArcs = useMemo(() => {
    if (!activeFocusId) return [];
    const arcs = [];
    for (const e of edges) {
      if (e.source === activeFocusId || e.target === activeFocusId) {
        const p1 = posById.get(e.source);
        const p2 = posById.get(e.target);
        if (!p1 || !p2) continue;
        const midX = (p1[0] + p2[0]) / 2;
        const midZ = (p1[2] + p2[2]) / 2;
        const peakY = Math.max(p1[1], p2[1]) + 2.2;
        arcs.push({
          key: `${e.source}->${e.target}`,
          isOutbound: e.source === activeFocusId,
          points: [
            p1,
            [midX, peakY, midZ],
            p2,
          ],
        });
      }
    }
    return arcs;
  }, [activeFocusId, edges, posById]);

  return (
    <>
      <color attach="background" args={["#eef6ff"]} />
      <fog attach="fog" args={["#eef6ff", 28, 70]} />
      <ambientLight intensity={0.85} />
      <directionalLight position={[18, 28, 16]} intensity={1.1} />
      <directionalLight position={[-14, 16, -12]} intensity={0.45} color="#c7d2fe" />

      <gridHelper args={[60, 48, "#93c5fd", "#dbeafe"]} position={[0, -0.02, 0]} />

      {districtPads.map((pad) => (
        <mesh key={pad.name} position={[pad.x, 0.04, pad.z]} receiveShadow>
          <boxGeometry args={[pad.width, 0.08, pad.depth]} />
          <meshStandardMaterial color="#e0e7ff" roughness={0.6} />
        </mesh>
      ))}

      {buildings.map((b) => {
        const isSelected = b.id === selectedId;
        const isHovered = b.id === hoveredId;
        const inTimeSlice = !visibleSet || visibleSet.has(b.id);
        const baseColor =
          colorMode === "language"
            ? LANG_COLORS[b.language] || "#64748b"
            : RISK_COLORS[b.risk_level] || RISK_COLORS.none;

        return (
          <mesh
            key={b.id}
            position={[b.x, b.height / 2 + 0.08, b.z]}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(b);
            }}
            onPointerOver={(e) => {
              e.stopPropagation();
              onHover(b.id);
            }}
            onPointerOut={() => onHover(null)}
          >
            <boxGeometry args={[b.width, b.height, b.width]} />
            <meshStandardMaterial
              color={isSelected ? "#0f172a" : baseColor}
              emissive={isSelected || isHovered ? "#4f46e5" : "#000000"}
              emissiveIntensity={isSelected ? 0.38 : isHovered ? 0.22 : 0}
              opacity={inTimeSlice ? 1 : 0.16}
              transparent={!inTimeSlice}
              roughness={0.35}
              metalness={0.08}
            />
          </mesh>
        );
      })}

      {activeArcs.map((arc) => (
        <Line
          key={arc.key}
          points={arc.points}
          color={arc.isOutbound ? "#0284c7" : "#f43f5e"}
          lineWidth={2}
        />
      ))}

      <OrbitControls
        enablePan
        enableZoom
        enableDamping
        dampingFactor={0.08}
        autoRotate={autoRotate}
        autoRotateSpeed={0.7}
        maxPolarAngle={Math.PI / 2.08}
        minDistance={6}
        maxDistance={46}
      />
    </>
  );
}

export default function CodeCity3D({ projectName, onOpenFile, visibleFilesFilter = null }) {
  const [graph, setGraph] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [colorMode, setColorMode] = useState("risk");
  const [autoRotate, setAutoRotate] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedBuilding, setSelectedBuilding] = useState(null);
  const [hoveredId, setHoveredId] = useState(null);

  useEffect(() => {
    if (!projectName) return undefined;
    let active = true;
    async function loadGraph() {
      setLoading(true);
      setError("");
      try {
        const res = await getFileGraph({ project_name: projectName });
        if (active) {
          setGraph(res);
          const sorted = [...(res.nodes || [])].sort((a, b) => b.impact_score - a.impact_score);
          setSelectedBuilding(sorted[0] || null);
        }
      } catch (err) {
        if (active) setError(err.message || "Could not load 3D repository topology");
      } finally {
        if (active) setLoading(false);
      }
    }
    loadGraph();
    return () => {
      active = false;
    };
  }, [projectName]);

  const filteredNodes = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = graph?.nodes || [];
    if (!q) return list;
    return list.filter((n) => n.id.toLowerCase().includes(q) || n.district.toLowerCase().includes(q));
  }, [graph, searchTerm]);

  const { buildings, districtPads } = useMemo(
    () => computeCityLayout(filteredNodes),
    [filteredNodes]
  );

  const visibleSet = useMemo(
    () => (visibleFilesFilter ? new Set(visibleFilesFilter) : null),
    [visibleFilesFilter]
  );

  const hoveredBuilding = useMemo(
    () => buildings.find((b) => b.id === hoveredId) || null,
    [buildings, hoveredId]
  );

  const inspected = hoveredBuilding || selectedBuilding;

  if (!projectName) {
    return (
      <div className="p-8 rounded-2xl bg-white/90 border border-indigo-200 text-center text-slate-700">
        Select or ingest a GitHub repository first to explore its 3D Code City.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="p-5 rounded-2xl bg-white/95 border border-indigo-200 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-sky-200 to-indigo-200 border border-indigo-300 flex items-center justify-center">
            <Box className="w-5 h-5 text-slate-900" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-slate-900">
              3D Code City Explorer — {projectName}
            </h2>
            <p className="text-xs text-slate-600">
              Height = lines of code • Width = dependents • Click any skyscraper to trace dependency laser arcs
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-indigo-600 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter files/districts..."
              className="pl-8 pr-3 py-1.5 rounded-xl bg-sky-50 border border-indigo-200 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
            />
          </div>
          <button
            type="button"
            onClick={() => setColorMode((m) => (m === "risk" ? "language" : "risk"))}
            className="px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5 text-indigo-700" />
            <span>Color: {colorMode === "risk" ? "Blast Risk" : "Language"}</span>
          </button>
          <button
            type="button"
            onClick={() => setAutoRotate((r) => !r)}
            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              autoRotate
                ? "bg-emerald-50 border-emerald-200 text-slate-900"
                : "bg-sky-50 border-indigo-200 text-slate-700"
            }`}
          >
            <RotateCw className={`w-3.5 h-3.5 ${autoRotate ? "text-emerald-700 animate-spin" : "text-slate-600"}`} />
            <span>{autoRotate ? "Orbiting" : "Paused"}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-slate-900">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 h-[520px] rounded-2xl overflow-hidden border border-indigo-200 shadow-sm bg-sky-50 relative">
          {loading ? (
            <div className="h-full flex items-center justify-center text-sm text-slate-600 animate-pulse">
              Constructing 3D city districts &amp; skyscrapers...
            </div>
          ) : buildings.length === 0 ? (
            <div className="h-full flex items-center justify-center text-sm text-slate-600">
              No files match the current filter.
            </div>
          ) : (
            <WebGLBoundary>
              <Canvas camera={{ position: [14, 14, 16], fov: 45 }}>
                <CityScene
                  buildings={buildings}
                  districtPads={districtPads}
                  edges={graph?.edges || []}
                  colorMode={colorMode}
                  selectedId={selectedBuilding?.id || null}
                  hoveredId={hoveredId}
                  visibleSet={visibleSet}
                  autoRotate={autoRotate}
                  onSelect={(b) => setSelectedBuilding(b)}
                  onHover={(id) => setHoveredId(id)}
                />
              </Canvas>
            </WebGLBoundary>
          )}

          <div className="absolute bottom-3 left-3 flex flex-wrap gap-2 pointer-events-none">
            {colorMode === "risk" ? (
              <>
                <span className="px-2.5 py-1 rounded-full bg-white/95 border border-rose-200 text-[11px] font-semibold text-slate-900 inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> High Blast Radius
                </span>
                <span className="px-2.5 py-1 rounded-full bg-white/95 border border-amber-200 text-[11px] font-semibold text-slate-900 inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-500" /> Medium Risk
                </span>
                <span className="px-2.5 py-1 rounded-full bg-white/95 border border-sky-200 text-[11px] font-semibold text-slate-900 inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-sky-500" /> Low / Standard
                </span>
              </>
            ) : (
              <span className="px-2.5 py-1 rounded-full bg-white/90 border border-indigo-200 text-[11px] font-semibold text-slate-900">
                Colored by Source Language • Blue Arc = Imports • Red Arc = Callers
              </span>
            )}
          </div>
        </div>

        {/* Building Inspector */}
        <div className="p-5 rounded-2xl bg-white/95 border border-indigo-200 shadow-sm flex flex-col justify-between space-y-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-indigo-100 pb-3">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-700" />
                <h3 className="font-bold text-slate-900 text-sm">Building Inspector</h3>
              </div>
              <span className="text-[11px] font-semibold text-slate-600">
                {buildings.length} buildings • {districtPads.length} districts
              </span>
            </div>

            {inspected ? (
              <div className="space-y-3 text-xs">
                <div className="p-3 rounded-xl bg-sky-50 border border-indigo-200">
                  <div className="font-bold text-slate-900 break-all">{inspected.id}</div>
                  <div className="text-slate-600 mt-1">
                    District: <span className="font-semibold text-slate-800">{inspected.district}/</span> • {inspected.language}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-100">
                    <div className="text-slate-500">Height (LOC)</div>
                    <div className="text-base font-bold text-slate-900">{inspected.lines}</div>
                  </div>
                  <div className="p-3 rounded-xl bg-rose-50/70 border border-rose-100">
                    <div className="text-slate-500">Blast Score</div>
                    <div className="text-base font-bold text-slate-900">
                      {inspected.impact_score} ({inspected.risk_level})
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-100">
                    <div className="text-slate-500">Dependents (In)</div>
                    <div className="text-base font-bold text-slate-900">{inspected.dependents_count}</div>
                  </div>
                  <div className="p-3 rounded-xl bg-sky-50/70 border border-sky-100">
                    <div className="text-slate-500">Imports (Out)</div>
                    <div className="text-base font-bold text-slate-900">{inspected.imports_count}</div>
                  </div>
                </div>

                {onOpenFile && (
                  <button
                    type="button"
                    onClick={() => onOpenFile({ path: inspected.id })}
                    className="w-full py-2.5 rounded-xl bg-gradient-to-r from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 text-slate-900 font-semibold hover:shadow-md transition inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Eye className="w-4 h-4 text-indigo-800" />
                    <span>Open Source &amp; Git History</span>
                  </button>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-600">
                Hover or click any building in the 3D city to inspect metrics and dependency arcs.
              </p>
            )}
          </div>

          <div className="pt-3 border-t border-indigo-100">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">
              Highest Blast-Radius Skyscrapers
            </div>
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {[...buildings]
                .sort((a, b) => b.impact_score - a.impact_score || b.lines - a.lines)
                .slice(0, 6)
                .map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setSelectedBuilding(b)}
                    className={`w-full px-2.5 py-1.5 rounded-lg border text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition ${
                      selectedBuilding?.id === b.id
                        ? "bg-indigo-100 border-indigo-300 text-slate-900 font-semibold"
                        : "bg-sky-50/70 border-indigo-100 text-slate-800 hover:bg-indigo-50"
                    }`}
                  >
                    <span className="truncate">{b.id}</span>
                    <span className="text-[11px] text-indigo-700 font-semibold flex-shrink-0">
                      {b.lines}L • {b.impact_score}
                    </span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
