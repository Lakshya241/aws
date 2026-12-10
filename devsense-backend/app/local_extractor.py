"""Extract clean webpage text, React UI structure, and source code chunks."""
import ast
import os
import re
import uuid
from pathlib import Path
from typing import Dict, List, Optional
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup

ALLOWED_EXTENSIONS = (
    ".py", ".js", ".ts", ".tsx", ".jsx", ".html", ".htm", ".css",
    ".java", ".md", ".json", ".yml", ".yaml", ".go", ".rb", ".php",
    ".c", ".cpp", ".h", ".cs", ".swift", ".kt", ".rs",
)

SKIP_DIRS = {
    "node_modules", ".git", "build", "dist", "__pycache__",
    "venv", ".venv", ".next", ".pytest_cache", "data",
    "coverage", ".turbo", ".expo", ".vercel", "out",
    "target", "vendor", "bin", "obj", ".cache", "tmp",
}

SKIP_FILES = {
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "bun.lockb",
    "poetry.lock",
    "pipfile.lock",
    "composer.lock",
    "tsconfig.tsbuildinfo",
}

SKIP_SUFFIXES = (".min.js", ".min.css", ".bundle.js", ".chunk.js", ".map", ".d.ts")


def classify_file_category(rel_path: str) -> str:
    """Infer a high-level domain category from a file's path and name."""
    lower = rel_path.replace("\\", "/").lower()
    if any(k in lower for k in ("debug", "error", "log")):
        return "debugging"
    if any(k in lower for k in ("dependenc", "package.json", "requirements.txt")):
        return "dependencies"
    if any(k in lower for k in ("embedding", "vector", "query", "chunk", "ingest", "local_ml", "local_extractor", "llm_service")):
        return "ml_rag"
    if any(k in lower for k in ("architecture", "readme")):
        return "architecture"
    if any(k in lower for k in (".env", "config", "vite.config", "tailwind", "postcss", "eslint")):
        return "setup_config"
    if any(k in lower for k in ("devsense-frontend", "pages/", "components/", ".html", ".jsx", ".tsx", ".css")):
        return "frontend_ui"
    if any(k in lower for k in ("main.py", "api.js", "app/")):
        return "backend_api"
    return "architecture"


def detect_source_type(rel_path: str) -> str:
    """Classify the artifact role for a project file."""
    lower = rel_path.replace("\\", "/").lower()
    if lower.endswith((".html", ".htm")) or "/pages/" in lower:
        return "webpage"
    if "/components/" in lower or lower.endswith((".jsx", ".tsx", ".css")):
        return "frontend_component"
    if lower.endswith(".md"):
        return "documentation"
    if any(k in lower for k in ("local_ml", "local_extractor", "embeddings", "vector_store", "query_engine", "ingestion", "llm_service")):
        return "ml_module"
    if lower.endswith(".py") or lower.endswith("api.js"):
        return "backend_api"
    return "config"


def extract_html_webpage(html_content: str, source_label: str) -> Dict[str, str]:
    """Extract clean readable text, title, headings, and interactive labels from HTML."""
    soup = BeautifulSoup(html_content, "html.parser")
    for tag in soup(["script", "style", "noscript", "svg"]):
        tag.decompose()

    title = soup.title.string.strip() if soup.title and soup.title.string else source_label
    headings = [h.get_text(" ", strip=True) for h in soup.find_all(["h1", "h2", "h3", "h4"])]
    headings = [h for h in headings if h]

    controls = []
    for el in soup.find_all(["a", "button", "input", "textarea", "select", "label"]):
        label = (
            el.get_text(" ", strip=True)
            or el.get("placeholder")
            or el.get("aria-label")
            or el.get("name")
            or ""
        ).strip()
        if label:
            controls.append(f"{el.name}:{label}")

    visible_text = re.sub(r"\s+", " ", soup.get_text(" ", strip=True)).strip()
    summary_lines = [
        f"Webpage Title: {title}",
        f"Source: {source_label}",
    ]
    if headings:
        summary_lines.append("Headings: " + " | ".join(dict.fromkeys(headings[:20])))
    if controls:
        summary_lines.append("UI Controls: " + " | ".join(dict.fromkeys(controls[:25])))
    if visible_text:
        summary_lines.append("Page Text: " + visible_text[:3000])

    return {
        "title": title,
        "summary": "\n".join(summary_lines),
    }


def extract_jsx_webpage_summary(content: str, rel_path: str) -> str:
    """Extract human-readable UI text, components, hooks, and API calls from a React JSX/TSX webpage."""
    imports = re.findall(r'import\s+(.+?)\s+from\s+[\'"](.+?)[\'"]', content)
    routes = re.findall(r'<Route\s+[^>]*path=[\'"]([^\'"]+)[\'"][^>]*>', content)
    placeholders = re.findall(r'placeholder=[\'"]([^\'"]+)[\'"]', content)
    labels = re.findall(r'label:\s*[\'"]([^\'"]+)[\'"]', content)
    titles = re.findall(r'title:\s*[\'"]([^\'"]+)[\'"]', content)
    descriptions = re.findall(r'description:\s*[\'"]([^\'"]+)[\'"]', content)

    # Extract visible JSX text between tags while ignoring style noise.
    text_fragments = re.findall(r'>([^<>{}\n]{2,140})<', content)
    clean_fragments = []
    for frag in text_fragments:
        cleaned = re.sub(r"\s+", " ", frag).strip()
        if cleaned and not cleaned.startswith(("//", "/*", "{", "}")):
            clean_fragments.append(cleaned)

    handlers = re.findall(r'(?:const|function)\s+([a-zA-Z0-9_]+)\s*=\s*(?:async\s*)?\(', content)
    handlers += re.findall(r'function\s+([a-zA-Z0-9_]+)\s*\(', content)

    lines = [f"Frontend Webpage/Component Summary for {rel_path}:"]
    if routes:
        lines.append("Routes: " + ", ".join(dict.fromkeys(routes)))
    if imports:
        import_summary = [f"{src}" for _, src in imports[:15]]
        lines.append("Imports: " + ", ".join(dict.fromkeys(import_summary)))
    if handlers:
        lines.append("Functions/Components: " + ", ".join(dict.fromkeys(handlers[:20])))
    if labels or titles:
        lines.append("UI Sections/Labels: " + " | ".join(dict.fromkeys((labels + titles)[:20])))
    if descriptions:
        lines.append("Descriptions: " + " | ".join(dict.fromkeys(descriptions[:10])))
    if placeholders:
        lines.append("Input Placeholders: " + " | ".join(dict.fromkeys(placeholders[:15])))
    if clean_fragments:
        lines.append("Visible UI Text: " + " | ".join(dict.fromkeys(clean_fragments[:40])))

    return "\n".join(lines)


def extract_python_summary(content: str, rel_path: str) -> str:
    """Extract FastAPI routes, functions, classes, and docstrings from a Python file."""
    lines = [f"Python Module Summary for {rel_path}:"]
    try:
        tree = ast.parse(content)
        module_doc = ast.get_docstring(tree)
        if module_doc:
            lines.append(f"Module Purpose: {module_doc.splitlines()[0]}")

        endpoints = []
        symbols = []
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                doc = ast.get_docstring(node)
                doc_short = f" - {doc.splitlines()[0]}" if doc else ""
                symbols.append(f"{node.name}(){doc_short}")
                for dec in node.decorator_list:
                    if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute):
                        method = dec.func.attr.upper()
                        if method in {"GET", "POST", "PUT", "DELETE", "PATCH"} and dec.args:
                            if isinstance(dec.args[0], ast.Constant) and isinstance(dec.args[0].value, str):
                                endpoints.append(f"{method} {dec.args[0].value} -> {node.name}()")
            elif isinstance(node, ast.ClassDef):
                symbols.append(f"class {node.name}")

        if endpoints:
            lines.append("API Endpoints: " + " | ".join(dict.fromkeys(endpoints)))
        if symbols:
            lines.append("Defined Symbols: " + " | ".join(dict.fromkeys(symbols[:25])))
    except Exception:
        pass
    return "\n".join(lines)


def chunk_file_with_metadata(
    file_path: Path,
    base_dir: Path,
    lines_per_chunk: int = 85,
    overlap_lines: int = 10,
    max_file_size_kb: int = 500,
    max_chunks_per_file: int = 12,
) -> List[Dict]:
    """Read a file and emit semantic summary chunks plus line-numbered code/text chunks."""
    try:
        fname_lower = file_path.name.lower()
        if fname_lower.endswith(SKIP_SUFFIXES):
            return []
        size_kb = file_path.stat().st_size / 1024
        if size_kb > max_file_size_kb:
            return []
        if fname_lower.endswith(".json") and fname_lower not in {"package.json", "manifest.json"} and size_kb > 25:
            return []
        raw_text = file_path.read_text(encoding="utf-8", errors="ignore")
    except Exception:
        return []

    if not raw_text.strip():
        return []

    rel_path = file_path.relative_to(base_dir).as_posix()
    source_type = detect_source_type(rel_path)
    category = classify_file_category(rel_path)
    lines = raw_text.splitlines()
    # Skip minified single-line source bundles even without a .min.js suffix.
    if lines and len(lines) <= 5 and len(raw_text) > 8000 and rel_path.lower().endswith((".js", ".css")):
        return []
    chunks: List[Dict] = []

    # Add a clean semantic webpage/module overview chunk for HTML, JSX/TSX, or Python files.
    lower = rel_path.lower()
    if lower.endswith((".html", ".htm")):
        parsed = extract_html_webpage(raw_text, rel_path)
        chunks.append({
            "id": str(uuid.uuid4()),
            "file": rel_path,
            "file_path": rel_path,
            "start_line": 1,
            "end_line": len(lines),
            "source_type": "webpage",
            "category": category,
            "content": parsed["summary"],
        })
    elif lower.endswith((".jsx", ".tsx")):
        summary = extract_jsx_webpage_summary(raw_text, rel_path)
        chunks.append({
            "id": str(uuid.uuid4()),
            "file": rel_path,
            "file_path": rel_path,
            "start_line": 1,
            "end_line": len(lines),
            "source_type": source_type,
            "category": category,
            "content": summary,
        })
    elif lower.endswith(".py"):
        summary = extract_python_summary(raw_text, rel_path)
        chunks.append({
            "id": str(uuid.uuid4()),
            "file": rel_path,
            "file_path": rel_path,
            "start_line": 1,
            "end_line": len(lines),
            "source_type": source_type,
            "category": category,
            "content": summary,
        })

    step = max(1, lines_per_chunk - overlap_lines)
    window_count = 0
    for start_idx in range(0, len(lines), step):
        if window_count >= max_chunks_per_file:
            break
        end_idx = min(start_idx + lines_per_chunk, len(lines))
        snippet = "\n".join(lines[start_idx:end_idx]).strip()
        if not snippet:
            continue
        chunks.append({
            "id": str(uuid.uuid4()),
            "file": rel_path,
            "file_path": rel_path,
            "start_line": start_idx + 1,
            "end_line": end_idx,
            "source_type": source_type,
            "category": category,
            "content": snippet,
        })
        window_count += 1
        if end_idx >= len(lines):
            break

    return chunks


def crawl_local_webpage_url(url: str, max_pages: int = 10, timeout: int = 8) -> List[Dict]:
    """Fetch and parse live local webpage URLs (e.g. http://localhost:5173) via BeautifulSoup."""
    visited = set()
    queue = [url]
    parsed_root = urlparse(url)
    chunks: List[Dict] = []

    while queue and len(visited) < max_pages:
        current = queue.pop(0)
        if current in visited:
            continue
        visited.add(current)

        try:
            resp = requests.get(current, timeout=timeout)
            if resp.status_code != 200 or "text/html" not in resp.headers.get("content-type", ""):
                continue
        except Exception:
            continue

        extracted = extract_html_webpage(resp.text, current)
        chunks.append({
            "id": str(uuid.uuid4()),
            "file": current,
            "file_path": current,
            "start_line": 1,
            "end_line": len(resp.text.splitlines()) or 1,
            "source_type": "webpage",
            "category": "frontend_ui",
            "content": extracted["summary"],
        })

        soup = BeautifulSoup(resp.text, "html.parser")
        for link in soup.find_all("a", href=True):
            absolute = urljoin(current, link["href"]).split("#")[0]
            parsed_link = urlparse(absolute)
            if parsed_link.netloc == parsed_root.netloc and absolute not in visited:
                queue.append(absolute)

    return chunks


def extract_directory_corpus(
    target_dirs: List[Path],
    base_dir: Optional[Path] = None,
    max_chunks: int = 10000,
    max_file_size_kb: int = 500,
) -> Dict:
    """Walk one or more local directories and return extracted chunks and file paths."""
    root_base = base_dir or target_dirs[0]
    all_chunks: List[Dict] = []
    file_paths: List[str] = []

    for directory in target_dirs:
        if not directory.exists():
            continue
        if directory.is_file():
            file_chunks = chunk_file_with_metadata(directory, root_base, max_file_size_kb=max_file_size_kb)
            if file_chunks:
                file_paths.append(str(directory))
                all_chunks.extend(file_chunks)
            continue

        for root, dirs, files in os.walk(directory):
            dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith("."))
            for fname in sorted(files):
                if fname in SKIP_FILES:
                    continue
                if not any(fname.endswith(ext) for ext in ALLOWED_EXTENSIONS):
                    continue
                fpath = Path(root) / fname
                file_chunks = chunk_file_with_metadata(fpath, root_base, max_file_size_kb=max_file_size_kb)
                if file_chunks:
                    file_paths.append(str(fpath))
                    for ch in file_chunks:
                        if len(all_chunks) >= max_chunks:
                            break
                        all_chunks.append(ch)
                if len(all_chunks) >= max_chunks:
                    break
            if len(all_chunks) >= max_chunks:
                break

    return {
        "chunks": all_chunks,
        "files": file_paths,
        "file_count": len(file_paths),
        "chunk_count": len(all_chunks),
    }
