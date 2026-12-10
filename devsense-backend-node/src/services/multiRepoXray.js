import { getConfig } from "../config.js";
import { scopedProjectName } from "../utils/projectScope.js";
import { VectorStore } from "./vectorStore.js";

function normalizeRoute(route) {
  return String(route || "")
    .trim()
    .split("?")[0]
    .replace(/^\/api(?=\/|$)/, "")
    .replace(/\$\{[^}]+\}/g, ":param")
    .replace(/\{[^}]+\}/g, ":param");
}

export function buildMultiRepoXRay({ user, projectNames = [] }) {
  const cfg = getConfig();
  const cleanNames = Array.from(
    new Set((projectNames || []).map((n) => String(n || "").trim()).filter(Boolean))
  );

  const services = [];
  const allEndpoints = [];
  const allCalls = [];

  for (const displayName of cleanNames) {
    const storageProject = scopedProjectName(user, displayName);
    const vs = new VectorStore(storageProject, cfg.embedDim);
    vs.load();
    if (vs.metadata.length === 0) continue;

    const endpoints = [];
    const calls = [];
    const envVars = new Set();

    for (const chunk of vs.metadata) {
      const content = String(chunk.content || "");
      const file = chunk.file_path || chunk.file || "";

      // Detect backend route handlers (Express / FastAPI / Flask / Next)
      for (const m of content.matchAll(/(?:app|router)\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]/gi)) {
        endpoints.push({ service: displayName, method: m[1].toUpperCase(), path: normalizeRoute(m[2]), file });
      }
      for (const m of content.matchAll(/@(?:app|router)\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]/gi)) {
        endpoints.push({ service: displayName, method: m[1].toUpperCase(), path: normalizeRoute(m[2]), file });
      }

      // Detect frontend / client HTTP requests (axios, fetch, API.get/post)
      for (const m of content.matchAll(/(?:API|axios)\.(get|post|put|delete|patch)\(\s*[`'"]([^`'"]+)[`'"]/gi)) {
        calls.push({ service: displayName, method: m[1].toUpperCase(), path: normalizeRoute(m[2]), file });
      }
      for (const m of content.matchAll(/fetch\(\s*[`'"](?:https?:\/\/[^/]+)?(\/[^`'"\s]+)[`'"]/gi)) {
        calls.push({ service: displayName, method: "HTTP", path: normalizeRoute(m[1]), file });
      }

      // Detect shared env bindings / MongoDB collections
      for (const m of content.matchAll(/(?:process\.env|os\.getenv)\s*(?:\.|\[|\()\s*['"]?([A-Z0-9_]{3,})/g)) {
        envVars.add(m[1]);
      }
    }

    // Deduplicate per service
    const uniqEp = Array.from(new Map(endpoints.map((e) => [`${e.method}:${e.path}`, e])).values());
    const uniqCalls = Array.from(new Map(calls.map((c) => [`${c.method}:${c.path}:${c.file}`, c])).values());

    services.push({
      name: displayName,
      chunk_count: vs.metadata.length,
      endpoint_count: uniqEp.length,
      outbound_calls_count: uniqCalls.length,
      env_vars: Array.from(envVars).slice(0, 15),
    });
    allEndpoints.push(...uniqEp);
    allCalls.push(...uniqCalls);
  }

  // Match client calls from one repo against exposed routes on another (or same) repo.
  const links = [];
  const seenLinks = new Set();
  for (const call of allCalls) {
    for (const ep of allEndpoints) {
      const pathMatch =
        call.path === ep.path ||
        (call.path.length > 3 && ep.path.startsWith(call.path.split(":")[0]));
      if (pathMatch) {
        const key = `${call.service}->${ep.service}:${ep.path}`;
        if (!seenLinks.has(key)) {
          seenLinks.add(key);
          links.push({
            from_service: call.service,
            to_service: ep.service,
            from_file: call.file,
            to_file: ep.file,
            method: ep.method,
            path: ep.path,
          });
        }
      }
    }
  }

  // Build Mermaid cross-service topology diagram.
  const mermaidLines = ["flowchart LR"];
  for (const svc of services) {
    const id = svc.name.replace(/[^a-zA-Z0-9_]/g, "_");
    mermaidLines.push(`  ${id}["${svc.name}\\n(${svc.endpoint_count} routes / ${svc.outbound_calls_count} calls)"]`);
  }
  const aggEdges = new Map();
  for (const link of links) {
    const key = `${link.from_service}-->${link.to_service}`;
    if (!aggEdges.has(key)) aggEdges.set(key, []);
    aggEdges.get(key).push(`${link.method} ${link.path}`);
  }
  for (const [pair, routes] of aggEdges.entries()) {
    const [from, to] = pair.split("-->");
    const fId = from.replace(/[^a-zA-Z0-9_]/g, "_");
    const tId = to.replace(/[^a-zA-Z0-9_]/g, "_");
    const label = routes.slice(0, 3).join(", ");
    mermaidLines.push(`  ${fId} -->|"${label}"| ${tId}`);
  }

  return {
    services,
    endpoints: allEndpoints.slice(0, 80),
    outbound_calls: allCalls.slice(0, 80),
    links: links.slice(0, 80),
    mermaid_diagram: mermaidLines.join("\n"),
  };
}
