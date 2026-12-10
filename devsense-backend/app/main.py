"""FastAPI application for DevSense local ML, Reinforcement Learning, and Open-Source LLM."""
from contextlib import asynccontextmanager
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import subprocess
import threading
from typing import Dict, List, Optional
from urllib.parse import urlencode
import uuid

from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from pydantic import BaseModel

import app.config as config  # Sets local Torch/HF env vars before importing ML modules.
from app.architecture_analyzer import detect_entry_points, detect_languages
from app.auth_mongo import (
    clear_user_github_connection,
    decode_access_token,
    get_auth_backend_status,
    get_user_github_token,
    get_user_public_profile,
    login_or_register_github_user,
    login_user,
    register_user,
    update_user_github_connection,
)
from app.dependency_analyzer import calculate_impact_score, load_dependency_map
from app.embeddings import get_embedding_backend_info, warmup_embedder_async
from app.github_service import (
    _get_github_config,
    build_github_authorize_url,
    consume_oauth_handoff,
    exchange_oauth_code_for_token,
    fetch_github_user_profile,
    get_github_oauth_status,
    issue_oauth_handoff,
    list_user_repositories,
    verify_oauth_state,
)
from app.ingestion import ingest_repository
from app.llm_service import LLM_PROVIDER, generate_response
from app.llm_service_gemini import is_gemini_configured
from app.llm_service_local import get_local_llm_status
from app.local_ml import (
    INTENT_MODEL_PATH,
    get_training_report,
    train_local_ml_and_index,
)
from app.query_engine import query_codebase
from app.rl_engine import get_rl_stats, record_rl_feedback
from app.vector_store import VectorStore

@asynccontextmanager
async def _lifespan(_app: FastAPI):
    """Pre-warm SentenceTransformer embeddings cleanly in the background on startup."""
    warmup_embedder_async()
    yield


app = FastAPI(
    title="DevSense AI Backend (Local ML, RL & Open-Source LLM)",
    lifespan=_lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://localhost:3000",
        "https://*.vercel.app",
        "https://*.onrender.com",
        "*",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class RepoRequest(BaseModel):
    repo_url: str = "local"
    project_name: str = config.DEFAULT_PROJECT_NAME


class TrainLocalRequest(BaseModel):
    project_name: str = config.DEFAULT_PROJECT_NAME
    webpage_urls: List[str] = []
    include_hf_dataset: bool = True
    hf_sample_size: int = 800


class QueryRequest(BaseModel):
    project_name: str = config.DEFAULT_PROJECT_NAME
    session_id: str = "default-session"
    query: str
    gemini_api_key: Optional[str] = None


class RLFeedbackRequest(BaseModel):
    query: str = ""
    reward: float
    episode_id: Optional[str] = None
    predicted_intent: Optional[str] = None
    correct_intent: Optional[str] = None
    policy: Optional[str] = None
    chunk_keys: Optional[List[str]] = None
    model_answer: str = ""
    correction_text: str = ""
    project_name: str = config.DEFAULT_PROJECT_NAME


class ImpactRequest(BaseModel):
    file_path: str
    project_name: str = config.DEFAULT_PROJECT_NAME


class FeedbackRequest(BaseModel):
    project_name: str
    rating: int
    feedback_text: str
    category: str


class RegisterRequest(BaseModel):
    name: str
    email: str
    password: str


class LoginRequest(BaseModel):
    email: str
    password: str


class GitHubTokenConnectRequest(BaseModel):
    access_token: str


class OAuthExchangeRequest(BaseModel):
    oauth_code: str


def _sanitize_project_name(name: str) -> str:
    """Sanitize a project identifier so FAISS/repo paths stay workspace-safe."""
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "-", (name or "").strip()).strip("-.")
    return cleaned or config.DEFAULT_PROJECT_NAME


def _user_scope_prefix(user: Dict) -> str:
    """Return a short collision-resistant per-user filesystem prefix."""
    digest = hashlib.sha256(str(user["id"]).encode("utf-8")).hexdigest()[:16]
    return f"u_{digest}__"


def _scoped_project_name(user: Optional[Dict], project_name: Optional[str]) -> str:
    """Map an authenticated user's project name into an isolated per-user storage namespace."""
    raw = (project_name or "").strip()
    if user is None:
        return _sanitize_project_name(raw or config.DEFAULT_PROJECT_NAME)
    if not raw:
        return ""
    clean = _sanitize_project_name(raw)
    prefix = _user_scope_prefix(user)
    return clean if clean.startswith(prefix) else f"{prefix}{clean}"


def _list_user_projects(user: Optional[Dict]) -> List[str]:
    """List indexed project display names strictly owned by the active user (or unscoped if anonymous)."""
    if not config.INDEXES_DIR.exists():
        return []
    if user is None:
        return sorted(
            p.stem for p in config.INDEXES_DIR.glob("*.index") if not p.stem.startswith("u_")
        )
    prefix = _user_scope_prefix(user)
    return sorted(
        p.stem[len(prefix):] for p in config.INDEXES_DIR.glob(f"{prefix}*.index")
    )


def _optional_user_from_header(authorization: Optional[str]) -> Optional[Dict]:
    if not authorization or not authorization.lower().startswith("bearer "):
        return None
    token = authorization.split(" ", 1)[1].strip()
    return decode_access_token(token)


def _require_user_from_header(authorization: Optional[str]) -> Dict:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer token")
    user = _optional_user_from_header(authorization)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return user


def _resolve_project_roots(project_name: str, allow_local_workspace: bool = True) -> List[Path]:
    """Return filesystem roots for a cloned repo or (only in local mode) the DevSense project."""
    if not project_name:
        return []
    repo_path = config.REPOS_DIR / project_name
    if repo_path.exists():
        return [repo_path]
    if (
        allow_local_workspace
        and not project_name.startswith("u_")
        and project_name in {config.DEFAULT_PROJECT_NAME, "default", "local"}
    ):
        roots = [
            config.WORKSPACE_DIR / "devsense-frontend",
            config.WORKSPACE_DIR / "devsense-backend",
        ]
        return [r for r in roots if r.exists()]
    return []


@app.get("/")
def health_check():
    return {
        "status": "DevSense backend running",
        "llm_provider": LLM_PROVIDER,
        "default_project": config.DEFAULT_PROJECT_NAME,
    }


@app.get("/auth/status")
def auth_status():
    """Return MongoDB auth configuration status without exposing secrets."""
    return get_auth_backend_status()


@app.post("/auth/register")
def auth_register(request: RegisterRequest):
    """Register a user via MongoDB (MONGO_URI / MONGO_API_KEY) or local dev fallback."""
    try:
        return register_user(request.name, request.email, request.password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Auth error: {exc}")


@app.post("/auth/login")
def auth_login(request: LoginRequest):
    """Authenticate a user via MongoDB (MONGO_URI / MONGO_API_KEY) or local dev fallback."""
    try:
        return login_user(request.email, request.password)
    except ValueError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Auth error: {exc}")


@app.get("/auth/me")
def auth_me(authorization: Optional[str] = Header(default=None)):
    """Verify JWT Bearer token and return current user profile."""
    user = _require_user_from_header(authorization)
    profile = get_user_public_profile(user["id"])
    return {"user": profile or user}


@app.get("/auth/github/status")
@app.get("/github/status")
def github_status(authorization: Optional[str] = Header(default=None)):
    """Report GitHub OAuth app readiness and current user's GitHub connection state."""
    status = get_github_oauth_status()
    user = _optional_user_from_header(authorization)
    connected = False
    github_username = ""
    github_avatar = ""
    github_scopes = ""
    github_auth_type = ""

    if user:
        profile = get_user_public_profile(user["id"])
        if profile:
            connected = bool(profile.get("github_connected"))
            github_username = profile.get("github_username", "")
            github_avatar = profile.get("github_avatar", "")
            github_scopes = profile.get("github_scopes", "")
            github_auth_type = profile.get("github_auth_type", "")

    return {
        **status,
        "connected": connected,
        "github_username": github_username,
        "github_avatar": github_avatar,
        "github_scopes": github_scopes,
        "github_auth_type": github_auth_type,
    }


@app.get("/auth/github/login")
def github_oauth_login(
    mode: str = "signin",
    token: Optional[str] = None,
    redirect: bool = False,
):
    """Build or redirect to the GitHub OAuth authorization endpoint."""
    clean_mode = "connect" if mode == "connect" else "signin"
    user_id = ""
    if clean_mode == "connect":
        decoded = decode_access_token((token or "").strip())
        if not decoded:
            raise HTTPException(status_code=401, detail="Valid DevSense session token is required to link GitHub.")
        user_id = decoded["id"]

    try:
        authorize_url = build_github_authorize_url(mode=clean_mode, user_id=user_id)
    except ValueError as exc:
        if redirect:
            frontend_url = _get_github_config()["frontend_url"]
            target_route = "app" if clean_mode == "connect" else "login"
            return RedirectResponse(f"{frontend_url}/{target_route}?{urlencode({'oauth_error': str(exc)})}")
        raise HTTPException(status_code=400, detail=str(exc))

    if redirect:
        return RedirectResponse(authorize_url)
    return {"authorize_url": authorize_url}


@app.get("/auth/github/callback")
def github_oauth_callback(
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
    error_description: Optional[str] = None,
):
    """Handle GitHub OAuth callback, link or log in the user, and hand off to frontend."""
    frontend_url = _get_github_config()["frontend_url"]

    def _redirect_error(msg: str, mode: str = "signin"):
        route = "app" if mode == "connect" else "login"
        return RedirectResponse(f"{frontend_url}/{route}?{urlencode({'oauth_error': msg})}")

    if error:
        return _redirect_error(error_description or error)
    if not code or not state:
        return _redirect_error("Missing authorization code or state from GitHub.")

    claims = verify_oauth_state(state)
    if not claims:
        return _redirect_error("Expired or invalid GitHub OAuth state. Please try again.")

    mode = claims.get("mode", "signin")
    user_id = claims.get("user_id", "")

    try:
        access_token, token_scope = exchange_oauth_code_for_token(code)
        gh_profile, header_scopes = fetch_github_user_profile(access_token)
        scopes = header_scopes or token_scope

        if mode == "connect" and user_id:
            update_user_github_connection(
                user_id=user_id,
                github_profile=gh_profile,
                access_token=access_token,
                scopes=scopes,
                auth_type="oauth",
            )
            return RedirectResponse(f"{frontend_url}/app?{urlencode({'github_connected': '1'})}")

        auth_result = login_or_register_github_user(
            github_profile=gh_profile,
            access_token=access_token,
            scopes=scopes,
            auth_type="oauth",
        )
        oauth_code = issue_oauth_handoff(auth_result)
        return RedirectResponse(f"{frontend_url}/login?{urlencode({'oauth_code': oauth_code})}")
    except Exception as exc:
        return _redirect_error(str(exc), mode=mode)


@app.post("/auth/github/exchange")
def github_oauth_exchange(request: OAuthExchangeRequest):
    """Exchange a short-lived single-use OAuth handoff code for the user's JWT session."""
    payload = consume_oauth_handoff(request.oauth_code.strip())
    if not payload:
        raise HTTPException(status_code=400, detail="OAuth session expired or invalid. Please sign in again.")
    return payload


@app.post("/github/connect-token")
def github_connect_token(
    request: GitHubTokenConnectRequest,
    authorization: Optional[str] = Header(default=None),
):
    """Validate and securely link a GitHub Personal Access Token to the current user."""
    user = _require_user_from_header(authorization)
    try:
        gh_profile, scopes = fetch_github_user_profile(request.access_token)
        updated_user = update_user_github_connection(
            user_id=user["id"],
            github_profile=gh_profile,
            access_token=request.access_token.strip(),
            scopes=scopes,
            auth_type="pat",
        )
        return {
            "message": f"Connected GitHub account @{gh_profile.get('login')}",
            "user": updated_user,
            "scopes": scopes,
        }
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"GitHub connection failed: {exc}")


@app.post("/github/disconnect")
def github_disconnect(authorization: Optional[str] = Header(default=None)):
    """Remove stored GitHub credentials from the authenticated user's account."""
    user = _require_user_from_header(authorization)
    try:
        updated_user = clear_user_github_connection(user["id"])
        return {"message": "GitHub account disconnected", "user": updated_user}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/github/repos")
def github_list_repos(
    visibility: str = "all",
    authorization: Optional[str] = Header(default=None),
):
    """Fetch all public and private repositories accessible to the user's connected GitHub account."""
    user = _require_user_from_header(authorization)
    token = get_user_github_token(user["id"])
    if not token:
        raise HTTPException(
            status_code=400,
            detail="GitHub account is not connected. Connect GitHub via OAuth or Personal Access Token first.",
        )

    profile = get_user_public_profile(user["id"]) or {}
    indexed_names = set(_list_user_projects(user))

    try:
        repos = list_user_repositories(token, visibility=visibility)
        enriched = []
        for repo in repos:
            suggested = _sanitize_project_name(repo.get("name", ""))
            enriched.append(
                {
                    **repo,
                    "suggested_project_name": suggested,
                    "already_indexed": suggested in indexed_names,
                }
            )
        private_count = sum(1 for r in enriched if r.get("private"))
        public_count = len(enriched) - private_count
        return {
            "repos": enriched,
            "total": len(enriched),
            "private_count": private_count,
            "public_count": public_count,
            "github_username": profile.get("github_username", ""),
        }
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to fetch GitHub repositories: {exc}")


_INGEST_JOBS_LOCK = threading.Lock()
_INGEST_JOBS: Dict[str, Dict] = {}


def _arch_cache_path(storage_project: str) -> Path:
    return config.METADATA_DIR / f"{storage_project}_arch.json"


def _read_cached_architecture(storage_project: str) -> Optional[str]:
    cache_file = _arch_cache_path(storage_project)
    if not cache_file.exists():
        return None
    try:
        data = json.loads(cache_file.read_text(encoding="utf-8"))
        text = (data.get("architecture_overview") or "").strip()
        if text and "Local model error" not in text and "unsupported scalarType" not in text:
            return text
    except Exception:
        pass
    return None


def _write_cached_architecture(storage_project: str, overview: str):
    text = (overview or "").strip()
    if not text or "Local model error" in text or "unsupported scalarType" in text:
        return
    try:
        config.METADATA_DIR.mkdir(parents=True, exist_ok=True)
        _arch_cache_path(storage_project).write_text(
            json.dumps({"architecture_overview": text, "cached_at": datetime.now().isoformat()}, ensure_ascii=False),
            encoding="utf-8",
        )
    except Exception:
        pass


def _invalidate_cached_architecture(storage_project: str):
    cache_file = _arch_cache_path(storage_project)
    if cache_file.exists():
        try:
            cache_file.unlink()
        except Exception:
            pass


def _set_ingest_job(job_id: str, **fields):
    with _INGEST_JOBS_LOCK:
        job = _INGEST_JOBS.setdefault(job_id, {"job_id": job_id})
        job.update(fields)


def _generate_architecture_text(
    display_project: str,
    vector_store: VectorStore,
    gemini_api_key: Optional[str] = None,
) -> str:
    card_prefixes = (
        "Frontend Webpage/Component Summary",
        "Frontend Component Card",
        "Endpoint Card",
        "Symbol Card",
    )
    summary_chunks = [
        c for c in vector_store.metadata if c.get("content", "")[:100].startswith(card_prefixes)
    ]
    if summary_chunks:
        sample_chunks = summary_chunks[:8]
    else:
        priority_names = (
            "readme.md", "package.json", "requirements.txt", "main.py",
            "app.py", "server.js", "index.js", "app.jsx", "app.tsx", "main.java",
        )
        prioritized = []
        others = []
        seen_paths = set()
        for chunk in vector_store.metadata:
            rel = (chunk.get("file_path") or chunk.get("file") or "").replace("\\", "/").lower()
            base = Path(rel).name
            if base in priority_names and rel not in seen_paths:
                prioritized.append(chunk)
                seen_paths.add(rel)
            elif base not in {".gitignore", ".env.example"}:
                others.append(chunk)
        step = max(1, len(others) // max(1, 8 - len(prioritized))) if others else 1
        spread = [others[i] for i in range(0, len(others), step)]
        sample_chunks = (prioritized + spread)[:8] or vector_store.metadata[:8]

    file_list = sorted(
        {c.get("file_path") or c.get("file") for c in vector_store.metadata if c.get("file_path") or c.get("file")}
    )
    langs = detect_languages(file_list)
    entry_points = detect_entry_points(file_list)

    prompt = (
        f"Generate a clear, well-structured architecture overview for project '{display_project}'.\n"
        f"Detected languages: {langs}\n"
        f"Detected entry points: {entry_points}\n"
        f"Sample files: {', '.join(file_list[:15])}\n\n"
        "Use short sections (Overview, Core Components, Data Flow) based strictly on ONLY the code below. "
        "Do NOT mention features or ML components unless they actually appear in the snippets:\n\n"
        + "\n---\n".join(c.get("content", "")[:600] for c in sample_chunks)
    )

    if LLM_PROVIDER == "gemini":
        return generate_response(prompt, retrieved_chunks=sample_chunks, api_key=gemini_api_key)
    if LLM_PROVIDER == "local":
        return generate_response(prompt, retrieved_chunks=sample_chunks)
    return generate_response(prompt)


@app.post("/ingest/start")
def start_ingest_job(
    request: RepoRequest,
    authorization: Optional[str] = Header(default=None),
):
    """Start non-blocking background repository ingestion with live step/progress tracking."""
    display_project = _sanitize_project_name(request.project_name)
    user = _optional_user_from_header(authorization)
    storage_project = _scoped_project_name(user, display_project)
    github_token = get_user_github_token(user["id"]) if user else None
    job_id = str(uuid.uuid4())

    _invalidate_cached_architecture(storage_project)
    _set_ingest_job(
        job_id,
        owner_id=user["id"] if user else "",
        project_name=display_project,
        status="running",
        step="queued",
        progress=10,
        message=f"Starting ingestion for {display_project}...",
        chunk_count=0,
        file_count=0,
        error=None,
    )

    def _worker():
        def _progress(step: str, pct: int, msg: str):
            _set_ingest_job(job_id, step=step, progress=pct, message=msg)

        try:
            log_activity(storage_project, "ingestion_started", {"repo_url": request.repo_url, "project_name": display_project})
            result = ingest_repository(
                request.repo_url,
                storage_project,
                github_token=github_token,
                allow_local_workspace=(user is None),
                progress_cb=_progress,
            )

            _set_ingest_job(
                job_id,
                step="architecture",
                progress=88,
                message="Pre-building Architecture Overview...",
            )
            try:
                vs = VectorStore(storage_project)
                vs.load()
                if vs.index.ntotal > 0:
                    overview = _generate_architecture_text(display_project, vs)
                    _write_cached_architecture(storage_project, overview)
            except Exception as arch_exc:
                print(f"Warning: Non-fatal pre-build architecture failed: {arch_exc}")

            log_activity(storage_project, "ingestion_completed", {**result, "project_name": display_project})
            _set_ingest_job(
                job_id,
                status="completed",
                step="completed",
                progress=100,
                message=f"Indexed {result.get('chunk_count', 0)} chunks across {result.get('file_count', 0)} files!",
                chunk_count=result.get("chunk_count", 0),
                file_count=result.get("file_count", 0),
                project_name=display_project,
            )
        except Exception as exc:
            err = str(exc)
            log_activity(storage_project, "ingestion_failed", {"error": err})
            _set_ingest_job(
                job_id,
                status="failed",
                step="failed",
                progress=100,
                message=err,
                error=err,
            )

    threading.Thread(target=_worker, daemon=True).start()
    return {
        "job_id": job_id,
        "status": "running",
        "progress": 10,
        "project_name": display_project,
        "message": f"Starting ingestion for {display_project}...",
    }


@app.get("/ingest/status/{job_id}")
def get_ingest_job_status(
    job_id: str,
    authorization: Optional[str] = Header(default=None),
):
    """Return real-time progress and status for a background ingestion job."""
    user = _optional_user_from_header(authorization)
    with _INGEST_JOBS_LOCK:
        job = dict(_INGEST_JOBS.get(job_id) or {})

    if not job:
        raise HTTPException(status_code=404, detail="Ingestion job not found")
    if job.get("owner_id") and (not user or user["id"] != job["owner_id"]):
        raise HTTPException(status_code=403, detail="Not authorized to inspect this job")

    return {
        "job_id": job["job_id"],
        "project_name": job.get("project_name", ""),
        "status": job.get("status", "running"),
        "step": job.get("step", "running"),
        "progress": job.get("progress", 0),
        "message": job.get("message", ""),
        "chunk_count": job.get("chunk_count", 0),
        "file_count": job.get("file_count", 0),
        "error": job.get("error"),
    }


@app.post("/ingest")
def ingest_repo(
    request: RepoRequest,
    authorization: Optional[str] = Header(default=None),
):
    display_project = _sanitize_project_name(request.project_name)
    user = _optional_user_from_header(authorization)
    storage_project = _scoped_project_name(user, display_project)
    github_token = get_user_github_token(user["id"]) if user else None

    try:
        _invalidate_cached_architecture(storage_project)
        log_activity(storage_project, "ingestion_started", {"repo_url": request.repo_url, "project_name": display_project})
        result = ingest_repository(
            request.repo_url,
            storage_project,
            github_token=github_token,
            allow_local_workspace=(user is None),
        )
        log_activity(storage_project, "ingestion_completed", {**result, "project_name": display_project})
        return {"message": "Repository ingested successfully", **result, "project_name": display_project}
    except ValueError as exc:
        log_activity(storage_project, "ingestion_failed", {"error": str(exc)})
        raise HTTPException(status_code=400, detail=str(exc))
    except subprocess.TimeoutExpired:
        log_activity(storage_project, "ingestion_failed", {"error": "timeout"})
        raise HTTPException(
            status_code=504,
            detail="Repository clone timed out. The repository might be too large.",
        )
    except Exception as exc:
        import traceback

        print(f"Ingestion error: {traceback.format_exc()}")
        log_activity(storage_project, "ingestion_failed", {"error": str(exc)})
        error_msg = str(exc)
        if "git" in error_msg.lower() and "authentication" not in error_msg.lower():
            error_msg = (
                f"Git error: {error_msg}. Make sure the repository URL is correct and accessible."
            )
        raise HTTPException(status_code=500, detail=error_msg)


@app.post("/ingest-local")
@app.post("/train-local-ml")
@app.post("/build-dataset")
def train_local_model(request: Optional[TrainLocalRequest] = None):
    """Build expanded dataset from local webpages + codebase + HF sample and train ML + FAISS."""
    req = request or TrainLocalRequest()
    try:
        log_activity(
            req.project_name,
            "local_ml_training_started",
            {
                "webpage_urls": req.webpage_urls,
                "include_hf_dataset": req.include_hf_dataset,
                "hf_sample_size": req.hf_sample_size,
            },
        )
        report = train_local_ml_and_index(
            project_name=req.project_name,
            webpage_urls=req.webpage_urls,
            include_hf_dataset=req.include_hf_dataset,
            hf_sample_size=req.hf_sample_size,
        )
        log_activity(req.project_name, "local_ml_training_completed", report)
        return {"message": "Expanded dataset built, ML model trained, and webpages indexed", **report}
    except Exception as exc:
        log_activity(req.project_name, "local_ml_training_failed", {"error": str(exc)})
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/ml-status")
def ml_status(
    project_name: Optional[str] = None,
    authorization: Optional[str] = Header(default=None),
):
    """Return ML model status and indexed projects scoped to the active user."""
    user = _optional_user_from_header(authorization)
    indexed_projects = _list_user_projects(user)

    raw_display = (project_name or "").strip() if user else (project_name or config.DEFAULT_PROJECT_NAME)
    active_project = raw_display if (user is None or raw_display in indexed_projects) else ""
    storage_project = _scoped_project_name(user, active_project) if active_project else ""

    active_chunks = 0
    active_files = 0
    if storage_project:
        try:
            vs = VectorStore(storage_project)
            vs.load()
            active_chunks = int(vs.index.ntotal)
            active_files = len({c.get("file_path") or c.get("file") for c in vs.metadata if c.get("file_path") or c.get("file")})
        except Exception:
            pass

    return {
        "llm_provider": LLM_PROVIDER,
        "gemini_configured": is_gemini_configured(),
        "gemini_model": config.GEMINI_MODEL,
        "local_llm": get_local_llm_status(),
        "embeddings": get_embedding_backend_info(),
        "ml_model_trained": INTENT_MODEL_PATH.exists(),
        "training_report": get_training_report() if user is None else None,
        "active_project": active_project,
        "active_project_chunks": active_chunks,
        "active_project_files": active_files,
        "rl_stats": get_rl_stats(),
        "indexed_projects": indexed_projects,
    }


@app.post("/query")
def query_endpoint(
    request: QueryRequest,
    authorization: Optional[str] = Header(default=None),
):
    user = _optional_user_from_header(authorization)
    display_project = (request.project_name or "").strip() if user else (request.project_name or config.DEFAULT_PROJECT_NAME)
    storage_project = _scoped_project_name(user, display_project)
    if not storage_project:
        return {"response": "No repository selected yet. Connect GitHub or ingest one of your repositories first."}

    log_activity(storage_project, "query_submitted", {"query": request.query[:100]})
    result = query_codebase(
        project_name=storage_project,
        session_id=request.session_id,
        query=request.query,
        return_metadata=True,
        gemini_api_key=request.gemini_api_key,
    )
    log_activity(
        storage_project,
        "query_completed",
        {
            "query": request.query[:100],
            "intent": result.get("predicted_intent"),
            "rl_policy": result.get("rl_policy"),
            "grounding_reward": result.get("grounding_reward"),
        },
    )
    return result


@app.post("/rl-feedback")
def rl_feedback_endpoint(
    request: RLFeedbackRequest,
    authorization: Optional[str] = Header(default=None),
):
    """Record user reward or mistake correction to update bandit Q-values, mistake memory, and online SGD."""
    user = _optional_user_from_header(authorization)
    storage_project = _scoped_project_name(user, request.project_name) or config.DEFAULT_PROJECT_NAME
    try:
        result = record_rl_feedback(
            query=request.query,
            reward=request.reward,
            episode_id=request.episode_id,
            predicted_intent=request.predicted_intent,
            correct_intent=request.correct_intent,
            policy=request.policy,
            chunk_keys=request.chunk_keys,
            model_answer=request.model_answer,
            correction_text=request.correction_text,
            project_name=storage_project,
        )
        log_activity(
            storage_project,
            "rl_feedback_recorded",
            {
                "reward": request.reward,
                "correction_stored": result.get("correction_stored"),
                "online_classifier_updated": result.get("online_classifier_updated"),
            },
        )
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/rl-stats")
def rl_stats_endpoint():
    """Return Reinforcement Learning policy stats, replay counts, and mistake corrections."""
    return get_rl_stats()


@app.post("/impact-analysis")
def impact_analysis(
    request: ImpactRequest,
    authorization: Optional[str] = Header(default=None),
):
    user = _optional_user_from_header(authorization)
    display_project = (request.project_name or "").strip() if user else (request.project_name or config.DEFAULT_PROJECT_NAME)
    storage_project = _scoped_project_name(user, display_project)
    graph = load_dependency_map(storage_project) if storage_project else {}
    if not graph and storage_project:
        vs = VectorStore(storage_project)
        vs.load()
        if vs.metadata:
            from app.dependency_analyzer import build_dependency_graph

            files = sorted({c.get("file_path") or c.get("file") for c in vs.metadata if c.get("file_path") or c.get("file")})
            graph = build_dependency_graph(files, project_name=storage_project)
        elif user is None and display_project in {"default", config.DEFAULT_PROJECT_NAME}:
            train_local_ml_and_index(project_name=config.DEFAULT_PROJECT_NAME)
            graph = load_dependency_map(storage_project)

    direct, indirect, score, risk = calculate_impact_score(request.file_path, graph or {})
    return {
        "project_name": display_project,
        "target_file": request.file_path,
        "direct_dependencies": direct,
        "indirect_dependencies": indirect,
        "impact_score": score,
        "risk_level": risk,
    }


@app.get("/generate-architecture")
def generate_architecture(
    project_name: str = config.DEFAULT_PROJECT_NAME,
    gemini_api_key: Optional[str] = None,
    refresh: bool = False,
    authorization: Optional[str] = Header(default=None),
):
    user = _optional_user_from_header(authorization)
    display_project = (project_name or "").strip() if user else (project_name or config.DEFAULT_PROJECT_NAME)
    storage_project = _scoped_project_name(user, display_project)

    if not storage_project:
        return {"message": "No repository selected yet. Connect GitHub or ingest one of your repositories first."}

    vector_store = VectorStore(storage_project)
    vector_store.load()

    if vector_store.index.ntotal == 0 and user is None and display_project in {config.DEFAULT_PROJECT_NAME, "default"}:
        train_local_ml_and_index(project_name=config.DEFAULT_PROJECT_NAME)
        vector_store = VectorStore(storage_project)
        vector_store.load()

    if vector_store.index.ntotal == 0:
        return {"message": f"No repository indexed for '{display_project}'. Please ingest one of your repositories first."}

    if not refresh and not gemini_api_key:
        cached = _read_cached_architecture(storage_project)
        if cached:
            return {"architecture_overview": cached, "cached": True}

    response = _generate_architecture_text(display_project, vector_store, gemini_api_key=gemini_api_key)
    _write_cached_architecture(storage_project, response)
    return {"architecture_overview": response, "cached": False}


@app.get("/dependencies")
def get_dependencies(
    project_name: str = config.DEFAULT_PROJECT_NAME,
    authorization: Optional[str] = Header(default=None),
):
    """Extract Node.js and Python dependencies across the project roots."""
    user = _optional_user_from_header(authorization)
    display_project = (project_name or "").strip() if user else (project_name or config.DEFAULT_PROJECT_NAME)
    storage_project = _scoped_project_name(user, display_project)
    roots = _resolve_project_roots(storage_project, allow_local_workspace=(user is None))
    if not roots:
        return {
            "total": 0,
            "direct": 0,
            "transitive": 0,
            "packages": [],
            "dev_packages": [],
            "message": f"Project '{display_project or 'none'}' not found. Please ingest a repository first.",
        }

    packages = []
    dev_packages = []
    seen_manifests = set()

    manifest_roots = []
    for repo_path in roots:
        manifest_roots.append(repo_path)
        for sub in sorted(repo_path.iterdir()):
            if sub.is_dir() and not sub.name.startswith(".") and sub.name not in {"node_modules", ".git", "venv", ".venv", "dist", "build"}:
                manifest_roots.append(sub)

    for repo_path in manifest_roots:
        package_json = (repo_path / "package.json").resolve()
        if package_json.exists() and str(package_json) not in seen_manifests:
            seen_manifests.add(str(package_json))
            try:
                data = json.loads(package_json.read_text(encoding="utf-8"))
                deps = data.get("dependencies", {})
                dev_deps = data.get("devDependencies", {})
                packages.extend(
                    {"name": k, "version": v, "type": "production"} for k, v in deps.items()
                )
                dev_packages.extend(
                    {"name": k, "version": v, "type": "development"} for k, v in dev_deps.items()
                )
            except Exception as exc:
                print(f"Error reading package.json: {exc}")

        requirements_txt = (repo_path / "requirements.txt").resolve()
        if requirements_txt.exists() and str(requirements_txt) not in seen_manifests:
            seen_manifests.add(str(requirements_txt))
            try:
                lines = [
                    line.strip()
                    for line in requirements_txt.read_text(encoding="utf-8").splitlines()
                    if line.strip() and not line.startswith("#")
                ]
                packages.extend(
                    {
                        "name": line.split("==")[0].split(">=")[0].split("<=")[0],
                        "version": "python",
                        "type": "production",
                    }
                    for line in lines
                )
            except Exception as exc:
                print(f"Error reading requirements.txt: {exc}")

    direct = len(packages)
    total = len(packages) + len(dev_packages)
    return {
        "total": total,
        "direct": direct,
        "transitive": total * 3,
        "packages": packages,
        "dev_packages": dev_packages,
    }


@app.get("/file-tree")
def get_file_tree(
    project_name: str = config.DEFAULT_PROJECT_NAME,
    authorization: Optional[str] = Header(default=None),
):
    """Get the file tree structure of an ingested repo or (in local mode) the local DevSense project."""
    user = _optional_user_from_header(authorization)
    display_project = (project_name or "").strip() if user else (project_name or config.DEFAULT_PROJECT_NAME)
    storage_project = _scoped_project_name(user, display_project)
    roots = _resolve_project_roots(storage_project, allow_local_workspace=(user is None))
    if not roots:
        return {
            "tree": [],
            "message": f"Project '{display_project or 'none'}' not found. Please ingest a repository first.",
        }

    ignore_patterns = {
        ".git", "__pycache__", "node_modules", ".venv", "venv",
        "dist", "build", ".next", "data",
    }

    def build_tree(path: Path, base_root: Path, depth: int = 0, max_depth: int = 3):
        if depth > max_depth:
            return []

        items = []
        try:
            for item in sorted(path.iterdir()):
                if item.name.startswith(".") and item.name not in {".gitignore", ".env.example"}:
                    continue
                if item.name in ignore_patterns:
                    continue

                if item.is_dir():
                    items.append(
                        {
                            "name": item.name + "/",
                            "type": "folder",
                            "depth": depth,
                            "path": str(item.relative_to(base_root)),
                        }
                    )
                    items.extend(build_tree(item, base_root, depth + 1, max_depth))
                else:
                    items.append(
                        {
                            "name": item.name,
                            "type": "file",
                            "depth": depth,
                            "path": str(item.relative_to(base_root)),
                        }
                    )
        except PermissionError:
            pass
        except Exception as exc:
            print(f"Error building tree: {exc}")

        return items

    tree = []
    if len(roots) == 1:
        tree = build_tree(roots[0], roots[0])
    else:
        for root in roots:
            tree.append(
                {
                    "name": root.name + "/",
                    "type": "folder",
                    "depth": 0,
                    "path": root.name,
                }
            )
            tree.extend(build_tree(root, config.WORKSPACE_DIR, depth=1, max_depth=3))

    return {"tree": tree}


@app.post("/feedback")
def submit_feedback(
    request: FeedbackRequest,
    authorization: Optional[str] = Header(default=None),
):
    """Store user feedback."""
    user = _optional_user_from_header(authorization)
    storage_project = _scoped_project_name(user, request.project_name) or "general"
    config.FEEDBACK_DIR.mkdir(parents=True, exist_ok=True)
    feedback_file = config.FEEDBACK_DIR / f"{storage_project}_feedback.jsonl"

    feedback_entry = {
        "timestamp": datetime.now().isoformat(),
        "project_name": request.project_name,
        "rating": request.rating,
        "feedback_text": request.feedback_text,
        "category": request.category,
    }

    with open(feedback_file, "a", encoding="utf-8") as f:
        f.write(json.dumps(feedback_entry) + "\n")

    return {"message": "Feedback submitted successfully", "feedback_id": feedback_entry["timestamp"]}


@app.get("/settings")
def get_settings():
    """Get current backend settings including Gemini, local ML/LLM/RL, and port."""
    return {
        "port": config.PORT,
        "use_bedrock": config.USE_BEDROCK,
        "llm_provider": LLM_PROVIDER,
        "gemini_configured": is_gemini_configured(),
        "gemini_model": config.GEMINI_MODEL,
        "local_llm_backend": config.LOCAL_LLM_BACKEND,
        "local_model_name": config.OLLAMA_MODEL if config.LOCAL_LLM_BACKEND == "ollama" else config.LOCAL_MODEL_NAME,
        "local_embed_model": config.LOCAL_EMBED_MODEL,
        "ml_trained": INTENT_MODEL_PATH.exists(),
        "max_chunks": config.MAX_CHUNKS,
        "max_file_size_kb": config.MAX_FILE_SIZE_KB,
        "backend_version": "2.2.0",
        "status": "connected",
    }


@app.get("/logs")
def get_logs(
    project_name: str = config.DEFAULT_PROJECT_NAME,
    limit: int = 100,
    authorization: Optional[str] = Header(default=None),
):
    """Get recent activity logs scoped to the current user's project."""
    user = _optional_user_from_header(authorization)
    storage_project = _scoped_project_name(user, project_name)
    if not storage_project:
        return {"logs": [], "message": "No project selected"}
    config.LOGS_DIR.mkdir(parents=True, exist_ok=True)
    log_file = config.LOGS_DIR / f"{storage_project}_logs.jsonl"

    if not log_file.exists():
        return {"logs": [], "message": "No logs found"}

    logs = []
    try:
        with open(log_file, "r", encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    logs.append(json.loads(line))
        logs = logs[-limit:][::-1]
    except Exception as exc:
        print(f"Error reading logs: {exc}")
        return {"logs": [], "error": str(exc)}

    return {"logs": logs, "total": len(logs)}


def log_activity(project_name: str, action: str, details: dict = None):
    """Helper function to log activities."""
    config.LOGS_DIR.mkdir(parents=True, exist_ok=True)
    log_file = config.LOGS_DIR / f"{project_name}_logs.jsonl"

    log_entry = {
        "timestamp": datetime.now().isoformat(),
        "action": action,
        "details": details or {},
    }

    try:
        with open(log_file, "a", encoding="utf-8") as f:
            f.write(json.dumps(log_entry) + "\n")
    except Exception as exc:
        print(f"Error writing log: {exc}")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app.main:app", host="0.0.0.0", port=config.PORT, reload=True)
