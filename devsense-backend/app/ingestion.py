"""Fast repository, local directory, and local webpage ingestion pipeline."""
import base64
import io
import os
import re
import shutil
import subprocess
import time
import zipfile
from pathlib import Path
from typing import Callable, Optional, Tuple
from urllib.parse import urlparse

import requests

from app.config import (
    DEFAULT_PROJECT_NAME,
    MAX_CHUNKS,
    MAX_FILE_SIZE_KB,
    REPOS_DIR,
    WORKSPACE_DIR,
)
from app.dependency_analyzer import build_dependency_graph
from app.embeddings import generate_embeddings_batch
from app.local_extractor import (
    ALLOWED_EXTENSIONS,
    SKIP_DIRS,
    SKIP_FILES,
    SKIP_SUFFIXES,
    crawl_local_webpage_url,
    extract_directory_corpus,
)
from app.vector_store import VectorStore

# Cap per-repository chunks for snappy CPU embedding while keeping key source coverage.
REPO_INGEST_MAX_CHUNKS = min(MAX_CHUNKS, 600)


def _emit_progress(
    progress_cb: Optional[Callable[[str, int, str], None]],
    step: str,
    progress: int,
    message: str,
):
    if progress_cb is not None:
        try:
            progress_cb(step, progress, message)
        except Exception:
            pass


def _build_git_env(target_url: str, github_token: Optional[str]) -> dict:
    """Create process-only git env supplying HTTPS auth via GIT_CONFIG_* without touching disk."""
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    clean_token = (github_token or "").strip()
    if clean_token and target_url.lower().startswith(("https://github.com/", "http://github.com/")):
        basic = base64.b64encode(f"x-access-token:{clean_token}".encode("utf-8")).decode("ascii")
        env["GIT_CONFIG_COUNT"] = "1"
        env["GIT_CONFIG_KEY_0"] = "http.https://github.com/.extraheader"
        env["GIT_CONFIG_VALUE_0"] = f"Authorization: Basic {basic}"
    return env


def _scrub_secret(text: str, secret: Optional[str]) -> str:
    if secret and text:
        return text.replace(secret, "***")
    return text


def _clear_directory(target: Path):
    """Remove an existing directory with retry handling for Windows file locks."""
    if not target.exists():
        return
    for attempt in range(3):
        try:
            shutil.rmtree(target, ignore_errors=False)
            return
        except Exception:
            if attempt < 2:
                time.sleep(0.35)
            else:
                shutil.rmtree(target, ignore_errors=True)


def _parse_github_owner_repo(target_url: str) -> Optional[Tuple[str, str]]:
    """Extract (owner, repo) from HTTPS or SSH GitHub URLs cleanly."""
    clean = (target_url or "").strip()
    if clean.startswith("git@github.com:"):
        path = clean.split(":", 1)[1]
    else:
        parsed = urlparse(clean)
        if parsed.netloc.lower() not in {"github.com", "www.github.com"}:
            return None
        path = parsed.path

    parts = [p for p in path.strip("/").split("/") if p]
    if len(parts) < 2:
        return None
    owner, repo = parts[0], parts[1]
    if repo.endswith(".git"):
        repo = repo[:-4]
    if not owner or not repo:
        return None
    return owner, repo


def _is_extractable_repo_member(rel_path: str, file_size: int) -> bool:
    """Filter archive members on the fly so lockfiles, node_modules, and blobs are skipped."""
    if not rel_path or rel_path.endswith("/"):
        return False
    parts = rel_path.split("/")
    if any(part in SKIP_DIRS or (part.startswith(".") and part not in {".gitignore", ".env.example"}) for part in parts[:-1]):
        return False
    fname = parts[-1]
    fname_lower = fname.lower()
    if fname_lower in SKIP_FILES or fname_lower.endswith(SKIP_SUFFIXES):
        return False
    if file_size > MAX_FILE_SIZE_KB * 1024:
        return False
    if fname_lower.endswith(".json") and fname_lower not in {"package.json", "manifest.json"} and file_size > 25 * 1024:
        return False
    if fname_lower in {".gitignore", ".env.example", "dockerfile", "makefile"}:
        return True
    return any(fname_lower.endswith(ext) for ext in ALLOWED_EXTENSIONS)


def _download_github_zipball(
    owner: str,
    repo: str,
    project_path: Path,
    github_token: Optional[str] = None,
) -> bool:
    """Fast-path GitHub archive download + filtered extraction without git pack history overhead."""
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "DevSense-AI-App",
    }
    if github_token:
        headers["Authorization"] = f"Bearer {github_token.strip()}"

    api_url = f"https://api.github.com/repos/{owner}/{repo}/zipball"
    resp = requests.get(api_url, headers=headers, stream=True, timeout=35)
    if resp.status_code in {401, 403, 404}:
        return False
    resp.raise_for_status()

    # Cap memory buffer at 65 MB; giant repos fall back to shallow git clone.
    buf = io.BytesIO()
    total_bytes = 0
    max_zip_bytes = 65 * 1024 * 1024
    for chunk in resp.iter_content(chunk_size=131072):
        if chunk:
            total_bytes += len(chunk)
            if total_bytes > max_zip_bytes:
                return False
            buf.write(chunk)

    buf.seek(0)
    project_path.mkdir(parents=True, exist_ok=True)
    base_resolved = project_path.resolve()

    with zipfile.ZipFile(buf) as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            raw_parts = Path(info.filename).parts
            rel_parts = raw_parts[1:] if len(raw_parts) > 1 else raw_parts
            if not rel_parts:
                continue
            rel_posix = "/".join(rel_parts)
            # Extract all safe lightweight non-ignored files so File Tree stays accurate.
            if any(p in SKIP_DIRS for p in rel_parts[:-1]):
                continue
            if info.file_size > 1024 * 1024:
                continue
            dest = (project_path / Path(*rel_parts)).resolve()
            if not str(dest).startswith(str(base_resolved)):
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, open(dest, "wb") as dst:
                shutil.copyfileobj(src, dst)
    return True


def _ingest_chunks(
    chunks: list,
    file_list: list,
    project_name: str,
    progress_cb: Optional[Callable[[str, int, str], None]] = None,
) -> dict:
    """Embed extracted chunks, persist FAISS + metadata, and update dependency graph."""
    if not chunks:
        return {"message": "No valid files or webpage content found.", "chunk_count": 0}

    _emit_progress(progress_cb, "embedding", 65, f"Generating embeddings for {len(chunks)} chunks...")
    texts = [
        f"{c.get('file_path', '')} {c.get('source_type', '')}\n{c.get('content', '')}"
        for c in chunks
    ]
    embeddings = generate_embeddings_batch(texts)

    _emit_progress(progress_cb, "indexing", 80, "Saving FAISS index & building dependency graph...")
    store = VectorStore(project_name)
    store.add_embeddings(embeddings, chunks)
    store.save()

    if file_list:
        build_dependency_graph(file_list, project_name=project_name)

    return {
        "message": "Ingested successfully",
        "chunk_count": len(chunks),
        "file_count": len(file_list),
        "project_name": project_name,
    }


def ingest_repository(
    repo_url: str,
    project_name: str = DEFAULT_PROJECT_NAME,
    github_token: Optional[str] = None,
    allow_local_workspace: bool = True,
    progress_cb: Optional[Callable[[str, int, str], None]] = None,
) -> dict:
    """Ingest a remote (public or authenticated private) Git repo, local folder, or webpage URL."""
    target = (repo_url or "").strip()

    # 1. Local workspace webpages & codebase shortcut (only when local workspace mode is enabled)
    if target.lower() in {"", "local", "local-project", "workspace", "devsense-local"}:
        if not allow_local_workspace:
            raise ValueError("Please provide a repository URL (for example a GitHub URL) or webpage URL.")
        from app.local_ml import train_local_ml_and_index

        report = train_local_ml_and_index(project_name=project_name or DEFAULT_PROJECT_NAME)
        return {
            "message": "Local webpages and codebase ingested and ML model trained",
            **report,
        }

    # 2. Localhost / HTTP webpage URL crawl
    if target.startswith(("http://localhost", "http://127.0.0.1")) or (
        target.startswith(("http://", "https://")) and "github.com" not in target and not target.endswith(".git")
    ):
        _emit_progress(progress_cb, "crawling", 25, f"Crawling {target}...")
        chunks = crawl_local_webpage_url(target, max_pages=15)
        return _ingest_chunks(chunks, [], project_name, progress_cb=progress_cb)

    # 3. Local filesystem path (only allowed when local workspace mode is enabled)
    if allow_local_workspace:
        local_path = Path(target)
        if not local_path.exists() and (WORKSPACE_DIR / target).exists():
            local_path = WORKSPACE_DIR / target
        if local_path.exists():
            _emit_progress(progress_cb, "extracting", 35, "Extracting local directory files...")
            corpus = extract_directory_corpus(
                [local_path],
                base_dir=local_path if local_path.is_dir() else local_path.parent,
                max_chunks=REPO_INGEST_MAX_CHUNKS,
                max_file_size_kb=MAX_FILE_SIZE_KB,
            )
            return _ingest_chunks(corpus["chunks"], corpus["files"], project_name, progress_cb=progress_cb)

    # 4. Remote Git repository acquisition (fast GitHub archive API first, shallow git clone fallback)
    project_path = REPOS_DIR / project_name
    _clear_directory(project_path)
    project_path.parent.mkdir(parents=True, exist_ok=True)

    _emit_progress(progress_cb, "downloading", 20, "Downloading repository snapshot...")
    downloaded_via_zip = False
    gh_pair = _parse_github_owner_repo(target)
    if gh_pair:
        try:
            downloaded_via_zip = _download_github_zipball(
                gh_pair[0], gh_pair[1], project_path, github_token=github_token
            )
        except Exception:
            downloaded_via_zip = False
        if not downloaded_via_zip:
            _clear_directory(project_path)

    if not downloaded_via_zip:
        _emit_progress(progress_cb, "cloning", 28, "Cloning repository via Git (shallow single-branch)...")
        git_env = _build_git_env(target, github_token)
        try:
            result = subprocess.run(
                ["git", "clone", "--depth", "1", "--single-branch", target, str(project_path)],
                capture_output=True,
                text=True,
                timeout=180,
                env=git_env,
            )
            if result.returncode != 0 and "Clone succeeded" not in result.stderr:
                stderr_clean = _scrub_secret(result.stderr, github_token)
                if "authentication failed" in stderr_clean.lower() or "could not read username" in stderr_clean.lower():
                    raise Exception(
                        "Repository requires GitHub authentication. Connect your GitHub account first to access private repos."
                    )
                raise Exception(f"Git clone failed: {stderr_clean}")
            _clear_directory(project_path / ".git")
        except subprocess.TimeoutExpired:
            _clear_directory(project_path)
            raise Exception("Repository clone timed out (>3 minutes)")
        except Exception as e:
            _clear_directory(project_path)
            raise Exception(f"Failed to clone repository: {_scrub_secret(str(e), github_token)}")

    _emit_progress(progress_cb, "extracting", 48, "Extracting source files & component summaries...")
    corpus = extract_directory_corpus(
        [project_path],
        base_dir=project_path,
        max_chunks=REPO_INGEST_MAX_CHUNKS,
        max_file_size_kb=MAX_FILE_SIZE_KB,
    )
    return _ingest_chunks(corpus["chunks"], corpus["files"], project_name, progress_cb=progress_cb)
