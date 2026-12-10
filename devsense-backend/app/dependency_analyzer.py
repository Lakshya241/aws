import ast
import json
import os

from app.config import METADATA_DIR

DEPENDENCY_PATH = str(METADATA_DIR / "dependencies.json")


def get_dependency_path(project_name: str = None) -> str:
    """Return per-project dependency graph path when project_name is given."""
    if project_name:
        safe = "".join(ch if ch.isalnum() or ch in "._-" else "-" for ch in project_name.strip())
        if safe:
            return str(METADATA_DIR / f"{safe}_dependencies.json")
    return DEPENDENCY_PATH


def extract_python_dependencies(file_path):
    dependencies = []

    try:
        with open(file_path, "r", encoding="utf-8", errors="ignore") as f:
            tree = ast.parse(f.read())

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    dependencies.append(alias.name)
            elif isinstance(node, ast.ImportFrom):
                if node.module:
                    dependencies.append(node.module)
    except Exception:
        pass

    return list(set(dependencies))


def extract_js_dependencies(file_path):
    import re

    dependencies = []

    try:
        with open(file_path, "r", encoding="utf-8", errors="ignore") as f:
            content = f.read()

        js_imports = re.findall(r'import\s+.*?from\s+[\'"](.+?)[\'"]', content)
        dependencies.extend(js_imports)
    except Exception:
        pass

    return list(set(dependencies))


def build_dependency_map(file_list):
    METADATA_DIR.mkdir(parents=True, exist_ok=True)
    dependency_map = {}

    for file_path in file_list:
        _, ext = os.path.splitext(file_path)

        if ext == ".py":
            deps = extract_python_dependencies(file_path)
        elif ext in [".js", ".jsx", ".ts", ".tsx"]:
            deps = extract_js_dependencies(file_path)
        else:
            deps = []

        dependency_map[file_path] = deps

    with open(DEPENDENCY_PATH, "w", encoding="utf-8") as f:
        json.dump(dependency_map, f)

    return dependency_map


def load_dependency_map(project_name: str = None):
    if project_name:
        proj_path = get_dependency_path(project_name)
        if os.path.exists(proj_path):
            with open(proj_path, "r", encoding="utf-8") as f:
                return json.load(f)
        if project_name not in {"default", "devsense-local", "local"}:
            return {}
    if os.path.exists(DEPENDENCY_PATH):
        with open(DEPENDENCY_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    return {}


def trace_dependencies(target_file, dependency_map):
    directly_affected = []
    indirectly_affected = []

    for file, imports in dependency_map.items():
        for imp in imports:
            if target_file in imp:
                directly_affected.append(file)

    for file in directly_affected:
        for other_file, imports in dependency_map.items():
            if file in imports:
                indirectly_affected.append(other_file)

    return list(set(directly_affected)), list(set(indirectly_affected))


def build_dependency_graph(file_list, project_name: str = None):
    METADATA_DIR.mkdir(parents=True, exist_ok=True)
    graph = {
        "nodes": [],
        "edges": []
    }

    dependency_map = {}

    for file_path in file_list:
        _, ext = os.path.splitext(file_path)

        if ext == ".py":
            deps = extract_python_dependencies(file_path)
        elif ext in [".js", ".jsx", ".ts", ".tsx"]:
            deps = extract_js_dependencies(file_path)
        else:
            deps = []

        dependency_map[file_path] = deps
        graph["nodes"].append(file_path)

    # Index normalized file stems/paths once so edge matching runs in linear time.
    stem_lookup = {}
    for file_path in file_list:
        norm = file_path.replace("\\", "/").lower()
        base = os.path.basename(norm)
        stem, _ = os.path.splitext(base)
        for token in (stem, base, norm):
            if len(token) >= 3:
                stem_lookup.setdefault(token, set()).add(file_path)

    seen_edges = set()
    for source, imports in dependency_map.items():
        for raw_target in imports:
            clean_target = raw_target.strip().lstrip("./").replace("\\", "/").lower()
            parts = [p for p in clean_target.replace(".", "/").split("/") if len(p) >= 3]
            for key in (clean_target, parts[-1] if parts else ""):
                for matched in stem_lookup.get(key, ()):
                    if matched != source and (source, matched) not in seen_edges:
                        seen_edges.add((source, matched))
                        graph["edges"].append({
                            "source": source,
                            "target": matched,
                        })

    target_path = get_dependency_path(project_name)
    with open(target_path, "w", encoding="utf-8") as f:
        json.dump(graph, f)

    if not project_name or project_name in {"default", "devsense-local"}:
        with open(DEPENDENCY_PATH, "w", encoding="utf-8") as f:
            json.dump(graph, f)

    return graph


def calculate_impact_score(target_file, graph):
    """Calculate direct and indirect impact for a target file using a
    dependency map or graph.
    """
    if isinstance(graph, dict) and "nodes" in graph and "edges" in graph:
        dependency_map = {node: [] for node in graph["nodes"]}
        for edge in graph["edges"]:
            src = edge.get("source")
            tgt = edge.get("target")
            if src in dependency_map:
                dependency_map[src].append(tgt)
    else:
        dependency_map = graph or {}

    direct = []
    indirect = []

    for file_path, imports in dependency_map.items():
        for imp in imports:
            if target_file in imp:
                direct.append(file_path)
                break

    for file_path in direct:
        for other_file, imports in dependency_map.items():
            if other_file in direct:
                continue
            for imp in imports:
                if file_path in imp:
                    indirect.append(other_file)
                    break

    direct = list(set(direct))
    indirect = list(set(indirect))

    score = len(direct) + len(indirect)
    if score == 0:
        risk = "none"
    elif score < 3:
        risk = "low"
    elif score < 6:
        risk = "medium"
    else:
        risk = "high"

    return direct, indirect, score, risk
