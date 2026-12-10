"""Build an expanded multi-source dataset from local webpages, codebase AST/JSX, HF datasets, and RL replay."""
import ast
import json
import re
import uuid
from pathlib import Path
from typing import Dict, List, Optional

from app.config import (
    DATASETS_DIR,
    MAX_CHUNKS,
    MAX_FILE_SIZE_KB,
    RL_DIR,
    WORKSPACE_DIR,
)
from app.local_extractor import crawl_local_webpage_url, extract_directory_corpus

TRAINING_DATASET_PATH = DATASETS_DIR / "training_dataset.jsonl"
HF_CACHE_PATH = DATASETS_DIR / "hf_code_sample.jsonl"
REPLAY_PATH = RL_DIR / "experience_replay.jsonl"


def get_local_source_paths() -> List[Path]:
    """Return all local frontend webpage, backend code, and documentation paths."""
    candidates = [
        WORKSPACE_DIR / "devsense-frontend",
        WORKSPACE_DIR / "devsense-backend" / "app",
        WORKSPACE_DIR / "devsense-backend" / "README.md",
        WORKSPACE_DIR / "devsense-backend" / "requirements.txt",
        WORKSPACE_DIR / "devsense-backend" / ".env.example",
        WORKSPACE_DIR / "ReadME.md",
    ]
    return [p for p in candidates if p.exists()]


def _infer_instruction_category(text: str) -> str:
    """Heuristically map a general software/code instruction text to one of DevSense's 7 intent classes."""
    lower = text.lower()
    if any(k in lower for k in ("error", "exception", "bug", "traceback", "fix", "debug", "log", "stack trace")):
        return "debugging"
    if any(k in lower for k in ("html", "css", "react", "jsx", "tsx", "dom", "webpage", "frontend", "button", "navbar", "ui", "component", "tailwind", "svg")):
        return "frontend_ui"
    if any(k in lower for k in ("fastapi", "flask", "endpoint", "route", "http", "rest", "api", "post ", "get ", "request", "response", "json", "server")):
        return "backend_api"
    if any(k in lower for k in ("package", "pip", "npm", "install", "dependency", "dependencies", "import", "library", "requirements.txt", "package.json")):
        return "dependencies"
    if any(k in lower for k in ("model", "train", "embedding", "vector", "faiss", "tfidf", "ml", "neural", "classifier", "cluster", "nlp", "transformer", "reinforcement", "predict")):
        return "ml_rag"
    if any(k in lower for k in ("env", "config", "setup", "docker", "port", "host", "settings", "environment", "variable", "startup")):
        return "setup_config"
    return "architecture"


def build_structured_knowledge_cards(file_paths: List[str]) -> List[Dict]:
    """Generate clean symbol-level, endpoint-level, and webpage-section cards for high-precision RAG."""
    cards: List[Dict] = []
    endpoint_list: List[str] = []
    frontend_pages: List[str] = []
    backend_modules: List[str] = []

    for fpath_str in file_paths:
        fpath = Path(fpath_str)
        if not fpath.exists():
            continue
        try:
            rel_path = fpath.relative_to(WORKSPACE_DIR).as_posix()
            text = fpath.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue

        lower = rel_path.lower()
        if lower.endswith(".py") and "/app/" in lower:
            backend_modules.append(rel_path)
            try:
                tree = ast.parse(text)
                for node in tree.body:
                    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                        start = getattr(node, "lineno", 1)
                        end = getattr(node, "end_lineno", start)
                        doc = ast.get_docstring(node) or ""
                        route_tags = []
                        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                            for dec in node.decorator_list:
                                if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute):
                                    method = dec.func.attr.upper()
                                    if method in {"GET", "POST", "PUT", "DELETE", "PATCH"} and dec.args:
                                        if isinstance(dec.args[0], ast.Constant) and isinstance(dec.args[0].value, str):
                                            route_str = f"{method} {dec.args[0].value}"
                                            route_tags.append(route_str)
                                            endpoint_list.append(f"{route_str} -> {node.name}() in {rel_path}:{start}-{end}")
                        header = f"Endpoint Card ({', '.join(route_tags)})" if route_tags else f"Symbol Card ({node.name})"
                        body_lines = [
                            f"{header} in {rel_path} (Lines {start}-{end}):",
                            f"Name: {node.name}",
                        ]
                        if doc:
                            body_lines.append(f"Description: {doc}")
                        snippet = "\n".join(text.splitlines()[max(0, start - 1):min(len(text.splitlines()), start + 18)])
                        body_lines.append(f"Implementation:\n{snippet}")
                        cards.append({
                            "id": str(uuid.uuid4()),
                            "file": rel_path,
                            "file_path": rel_path,
                            "start_line": start,
                            "end_line": end,
                            "source_type": "ml_module" if "local_ml" in lower or "rl_engine" in lower or "embeddings" in lower else "backend_api",
                            "category": "backend_api" if route_tags else ("ml_rag" if any(k in lower for k in ("ml", "rl", "embed", "vector", "query", "ingest", "llm")) else "architecture"),
                            "content": "\n".join(body_lines),
                        })
            except Exception:
                pass

        elif lower.endswith((".jsx", ".tsx")) and "devsense-frontend/src/" in lower:
            frontend_pages.append(rel_path)
            sections = re.findall(r'\{\s*icon:\s*[A-Za-z0-9_]+,\s*label:\s*[\'"]([^\'"]+)[\'"],\s*id:\s*[\'"]([^\'"]+)[\'"]\s*\}', text)
            api_calls = re.findall(r'\b(ingestRepo|trainLocalML|getMLStatus|queryCodebase|impactAnalysis|getArchitecture|getDependencies|getFileTree|submitFeedback|getSettings|getLogs|submitRLFeedback|getRLStats)\b', text)
            headings = re.findall(r'<h[1-3][^>]*>([^<{]{2,100})</h[1-3]>', text)
            card_lines = [f"Frontend Webpage/Component Card for {rel_path}:"]
            if sections:
                card_lines.append("Dashboard Sidebar Sections: " + ", ".join(f"{lbl} (id={sid})" for lbl, sid in sections))
            if api_calls:
                card_lines.append("Backend API Helpers Used: " + ", ".join(dict.fromkeys(api_calls)))
            if headings:
                card_lines.append("Headings: " + " | ".join(dict.fromkeys(h.strip() for h in headings if h.strip())))
            if len(card_lines) > 1:
                cards.append({
                    "id": str(uuid.uuid4()),
                    "file": rel_path,
                    "file_path": rel_path,
                    "start_line": 1,
                    "end_line": len(text.splitlines()),
                    "source_type": "webpage" if "/pages/" in lower else "frontend_component",
                    "category": "frontend_ui",
                    "content": "\n".join(card_lines),
                })

    if endpoint_list or frontend_pages or backend_modules:
        overview_card = [
            "DevSense Project-Wide Architecture & Webpage Summary Card:",
            f"Frontend Webpages/Components ({len(frontend_pages)}): " + ", ".join(sorted(frontend_pages)),
            f"Backend Python Modules ({len(backend_modules)}): " + ", ".join(sorted(backend_modules)),
            "All FastAPI Endpoints:\n- " + "\n- ".join(endpoint_list),
        ]
        cards.append({
            "id": str(uuid.uuid4()),
            "file": "devsense-backend/app/main.py",
            "file_path": "devsense-backend/app/main.py",
            "start_line": 1,
            "end_line": 100,
            "source_type": "architecture",
            "category": "architecture",
            "content": "\n".join(overview_card),
        })

    return cards


def load_or_fetch_hf_code_dataset(max_rows: int = 1000) -> List[Dict]:
    """Load cached HF CodeAlpaca samples or fetch a clean slice from Hugging Face datasets."""
    DATASETS_DIR.mkdir(parents=True, exist_ok=True)
    if HF_CACHE_PATH.exists():
        rows = []
        with open(HF_CACHE_PATH, "r", encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    rows.append(json.loads(line))
        if len(rows) >= min(max_rows, 200):
            return rows[:max_rows]

    fetched: List[Dict] = []
    try:
        from datasets import load_dataset

        ds = load_dataset("sahil2801/CodeAlpaca-20k", split=f"train[:{max_rows}]")
        for row in ds:
            instr = (row.get("instruction") or "").strip()
            inp = (row.get("input") or "").strip()
            out = (row.get("output") or "").strip()
            if not instr:
                continue
            combined = f"{instr} {inp}".strip()
            category = _infer_instruction_category(f"{combined} {out[:300]}")
            fetched.append({
                "text": combined,
                "label": category,
                "source": "hf_codealpaca",
                "weight": 1,
            })

        if fetched:
            with open(HF_CACHE_PATH, "w", encoding="utf-8") as f:
                for item in fetched:
                    f.write(json.dumps(item, ensure_ascii=False) + "\n")
    except Exception as exc:
        print(f"Warning: Could not fetch Hugging Face dataset slice ({exc}); using local corpus augmentation.")

    return fetched


def synthesize_project_qa_dataset(chunks: List[Dict]) -> List[Dict]:
    """Generate diverse developer question-intent training rows from extracted local webpages & code."""
    rows: List[Dict] = []
    seen_files = set()

    templates_by_category = {
        "frontend_ui": [
            "Explain what the {name} webpage or UI component renders",
            "How does {name} work in devsense-frontend?",
            "What buttons, forms, or sections are shown in {name}?",
            "How is the user interface styled and structured in {name}?",
        ],
        "backend_api": [
            "What FastAPI endpoints or handlers are implemented in {name}?",
            "How does {name} process HTTP requests and responses?",
            "Explain the backend API logic in {name}",
            "Where is the server endpoint logic inside {name}?",
        ],
        "ml_rag": [
            "How does the local ML model, embeddings, or RAG pipeline in {name} work?",
            "Explain vector search, training, or RL learning in {name}",
            "How are chunks retrieved and scored in {name}?",
            "How does {name} run inference without an external API key?",
        ],
        "dependencies": [
            "What packages and dependencies are analyzed or configured in {name}?",
            "How does dependency tracking or impact analysis work in {name}?",
            "List the npm or Python libraries in {name}",
        ],
        "debugging": [
            "How do error analysis, stack trace debugging, and activity logs work in {name}?",
            "Why would an error happen and how does {name} log or debug it?",
            "How does {name} record or display failure logs?",
        ],
        "architecture": [
            "Give an architecture overview of {name}",
            "How do the frontend and backend connect according to {name}?",
            "Explain the overall structure and workflow in {name}",
        ],
        "setup_config": [
            "How do I configure environment variables and settings in {name}?",
            "What configuration limits and defaults are set in {name}?",
            "How to run and set up the project based on {name}?",
        ],
    }

    for chunk in chunks:
        category = chunk.get("category", "architecture")
        content = chunk.get("content", "").strip()
        file_path = chunk.get("file_path", "")
        if not content:
            continue

        rows.append({
            "text": f"{file_path}\n{content[:1200]}",
            "label": category,
            "source": "project_chunk",
            "weight": 1,
        })

        if file_path and file_path not in seen_files:
            seen_files.add(file_path)
            short_name = Path(file_path).name
            for tmpl in templates_by_category.get(category, templates_by_category["architecture"]):
                rows.append({
                    "text": tmpl.format(name=short_name),
                    "label": category,
                    "source": "synthesized_qa",
                    "weight": 1,
                })
                rows.append({
                    "text": tmpl.format(name=file_path),
                    "label": category,
                    "source": "synthesized_qa",
                    "weight": 1,
                })

        # Synthesize per-endpoint and per-symbol questions from structured cards.
        if "Endpoint Card" in content or "Symbol Card" in content:
            first_line = content.splitlines()[0]
            rows.append({
                "text": f"Explain {first_line}",
                "label": category,
                "source": "symbol_qa",
                "weight": 2,
            })

    return rows


def load_rl_replay_samples() -> List[Dict]:
    """Load user-verified queries and mistake corrections from the RL experience replay buffer."""
    if not REPLAY_PATH.exists():
        return []

    samples: List[Dict] = []
    with open(REPLAY_PATH, "r", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            try:
                entry = json.loads(line)
            except Exception:
                continue
            query = (entry.get("query") or "").strip()
            target_intent = entry.get("correct_intent") or entry.get("predicted_intent")
            reward = float(entry.get("reward", 0.0))
            if not query or not target_intent:
                continue
            # Positive episodes and corrected negative episodes reinforce the right intent.
            if reward > 0 or entry.get("correct_intent") or entry.get("correction_text"):
                samples.append({
                    "text": query,
                    "label": target_intent,
                    "source": "rl_experience_replay",
                    "weight": 3,
                })
    return samples


def build_full_dataset(
    include_hf_dataset: bool = True,
    hf_sample_size: int = 800,
    webpage_urls: Optional[List[str]] = None,
) -> Dict:
    """Assemble expanded local webpage/code chunks plus a large labeled ML training dataset."""
    DATASETS_DIR.mkdir(parents=True, exist_ok=True)
    source_paths = get_local_source_paths()
    corpus = extract_directory_corpus(
        source_paths,
        base_dir=WORKSPACE_DIR,
        max_chunks=MAX_CHUNKS,
        max_file_size_kb=MAX_FILE_SIZE_KB,
    )
    chunks: List[Dict] = list(corpus["chunks"])

    # Add high-precision endpoint, symbol, webpage-section, and architecture summary cards.
    cards = build_structured_knowledge_cards(corpus["files"])
    chunks = cards + chunks

    crawled_live_pages = 0
    if webpage_urls:
        for url in webpage_urls:
            web_chunks = crawl_local_webpage_url(url, max_pages=15)
            crawled_live_pages += len(web_chunks)
            chunks.extend(web_chunks)

    chunks = chunks[:MAX_CHUNKS]

    # Build combined ML classification dataset.
    project_rows = synthesize_project_qa_dataset(chunks)
    hf_rows = load_or_fetch_hf_code_dataset(max_rows=hf_sample_size) if include_hf_dataset else []
    rl_rows = load_rl_replay_samples()

    all_rows = project_rows + hf_rows + rl_rows
    with open(TRAINING_DATASET_PATH, "w", encoding="utf-8") as f:
        for row in all_rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")

    return {
        "chunks": chunks,
        "files": corpus["files"],
        "file_count": corpus["file_count"],
        "chunk_count": len(chunks),
        "knowledge_card_count": len(cards),
        "crawled_live_pages": crawled_live_pages,
        "dataset_total_rows": len(all_rows),
        "dataset_breakdown": {
            "project_and_webpage_rows": len(project_rows),
            "hf_code_rows": len(hf_rows),
            "rl_replay_rows": len(rl_rows),
        },
        "dataset_path": str(TRAINING_DATASET_PATH),
    }
