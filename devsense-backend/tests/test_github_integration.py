"""Integration tests for GitHub OAuth, PAT connect, encrypted storage, and repo listing."""
import base64
import json
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient

import app.auth_mongo as auth_mongo
from app.ingestion import _build_git_env, _scrub_secret
from app.main import app


def _isolate_local_auth(tmp_path, monkeypatch):
    monkeypatch.delenv("MONGO_URI", raising=False)
    monkeypatch.delenv("MONGODB_URI", raising=False)
    monkeypatch.delenv("MONGO_API_KEY", raising=False)
    monkeypatch.setattr(auth_mongo, "LOCAL_USERS_FILE", tmp_path / "users.json")


def test_github_oauth_flow_and_token_encryption(tmp_path, monkeypatch):
    _isolate_local_auth(tmp_path, monkeypatch)
    monkeypatch.setenv("GITHUB_CLIENT_ID", "test-client-id")
    monkeypatch.setenv("GITHUB_CLIENT_SECRET", "test-client-secret")
    monkeypatch.setenv("FRONTEND_URL", "http://localhost:5173")

    import app.main as main_mod

    secret_token = "gho_super_secret_oauth_token_12345"

    monkeypatch.setattr(main_mod, "exchange_oauth_code_for_token", lambda code: (secret_token, "repo,read:user"))
    monkeypatch.setattr(
        main_mod,
        "fetch_github_user_profile",
        lambda token: (
            {
                "id": 987654,
                "login": "octo-dev",
                "name": "Octo Developer",
                "avatar_url": "https://avatars.githubusercontent.com/u/987654",
                "email": "octo@example.com",
            },
            "repo,read:user,user:email",
        ),
    )

    client = TestClient(app)
    st = client.get("/auth/github/status")
    assert st.status_code == 200
    assert st.json()["oauth_configured"] is True

    login_url_res = client.get("/auth/github/login", params={"mode": "signin"})
    assert login_url_res.status_code == 200
    authorize_url = login_url_res.json()["authorize_url"]
    state = parse_qs(urlparse(authorize_url).query)["state"][0]

    cb = client.get(
        "/auth/github/callback",
        params={"code": "mock-gh-code", "state": state},
        follow_redirects=False,
    )
    assert cb.status_code in (302, 307)
    location = cb.headers["location"]
    oauth_code = parse_qs(urlparse(location).query)["oauth_code"][0]

    ex = client.post("/auth/github/exchange", json={"oauth_code": oauth_code})
    assert ex.status_code == 200
    data = ex.json()
    assert data["token"]
    assert data["user"]["github_connected"] is True
    assert data["user"]["github_username"] == "octo-dev"

    # Single-use oauth_code cannot be replayed.
    replay = client.post("/auth/github/exchange", json={"oauth_code": oauth_code})
    assert replay.status_code == 400

    # Raw token must never appear in persisted user JSON or /auth/me.
    raw_store = (tmp_path / "users.json").read_text(encoding="utf-8")
    assert secret_token not in raw_store
    stored = json.loads(raw_store)
    assert stored[0]["github_token_enc"].startswith("gAAAA")
    assert auth_mongo.get_user_github_token(data["user"]["id"]) == secret_token

    me = client.get("/auth/me", headers={"Authorization": f"Bearer {data['token']}"})
    assert me.status_code == 200
    assert me.json()["user"]["github_username"] == "octo-dev"


def test_github_token_connect_repos_and_private_clone_env(tmp_path, monkeypatch):
    _isolate_local_auth(tmp_path, monkeypatch)
    client = TestClient(app)

    reg = client.post(
        "/auth/register",
        json={"name": "Repo User", "email": "repouser@example.com", "password": "password123"},
    )
    assert reg.status_code == 200
    jwt_token = reg.json()["token"]
    headers = {"Authorization": f"Bearer {jwt_token}"}

    pat_token = "ghp_private_repo_test_token_999"

    class _FakeResp:
        def __init__(self, status_code, payload, resp_headers=None):
            self.status_code = status_code
            self._payload = payload
            self.headers = resp_headers or {}

        def raise_for_status(self):
            if self.status_code >= 400:
                raise RuntimeError(f"HTTP {self.status_code}")

        def json(self):
            return self._payload

    def _fake_get(url, headers=None, params=None, timeout=15):
        if url.endswith("/user"):
            assert headers["Authorization"] == f"Bearer {pat_token}"
            return _FakeResp(
                200,
                {
                    "id": 555,
                    "login": "private-owner",
                    "name": "Private Owner",
                    "avatar_url": "https://avatars.githubusercontent.com/u/555",
                    "email": "owner@example.com",
                },
                {"X-OAuth-Scopes": "repo, read:user"},
            )
        if url.endswith("/user/repos"):
            assert headers["Authorization"] == f"Bearer {pat_token}"
            return _FakeResp(
                200,
                [
                    {
                        "id": 101,
                        "name": "secret-backend",
                        "full_name": "private-owner/secret-backend",
                        "owner": {"login": "private-owner", "avatar_url": ""},
                        "private": True,
                        "description": "Private fintech API",
                        "language": "Python",
                        "stargazers_count": 4,
                        "forks_count": 1,
                        "default_branch": "main",
                        "clone_url": "https://github.com/private-owner/secret-backend.git",
                        "html_url": "https://github.com/private-owner/secret-backend",
                        "updated_at": "2026-12-01T10:00:00Z",
                    },
                    {
                        "id": 102,
                        "name": "open-ui",
                        "full_name": "private-owner/open-ui",
                        "owner": {"login": "private-owner", "avatar_url": ""},
                        "private": False,
                        "description": "Public React UI",
                        "language": "JavaScript",
                        "stargazers_count": 12,
                        "forks_count": 3,
                        "default_branch": "main",
                        "clone_url": "https://github.com/private-owner/open-ui.git",
                        "html_url": "https://github.com/private-owner/open-ui",
                        "updated_at": "2026-11-28T08:00:00Z",
                    },
                ],
            )
        raise AssertionError(f"Unexpected URL {url}")

    import app.github_service as gh_mod

    monkeypatch.setattr(gh_mod.requests, "get", _fake_get)

    connect = client.post("/github/connect-token", headers=headers, json={"access_token": pat_token})
    assert connect.status_code == 200
    assert connect.json()["user"]["github_connected"] is True
    assert connect.json()["user"]["github_username"] == "private-owner"

    repos_res = client.get("/github/repos", headers=headers)
    assert repos_res.status_code == 200
    repos_data = repos_res.json()
    assert repos_data["total"] == 2
    assert repos_data["private_count"] == 1
    assert repos_data["public_count"] == 1
    assert repos_data["repos"][0]["full_name"] == "private-owner/secret-backend"

    # Verify private clone env injects header safely without leaving secret in URL/error messages.
    git_env = _build_git_env("https://github.com/private-owner/secret-backend.git", pat_token)
    assert git_env["GIT_TERMINAL_PROMPT"] == "0"
    assert git_env["GIT_CONFIG_COUNT"] == "1"
    expected_basic = base64.b64encode(f"x-access-token:{pat_token}".encode("utf-8")).decode("ascii")
    assert git_env["GIT_CONFIG_VALUE_0"] == f"Authorization: Basic {expected_basic}"
    assert pat_token not in _scrub_secret(f"error with {pat_token}", pat_token)

    disc = client.post("/github/disconnect", headers=headers)
    assert disc.status_code == 200
    assert disc.json()["user"]["github_connected"] is False
    assert auth_mongo.get_user_github_token(reg.json()["user"]["id"]) is None


def test_project_scoping_isolation(tmp_path, monkeypatch):
    import app.dependency_analyzer as dep_mod
    import app.rl_engine as rl_mod
    import app.query_engine as qe_mod

    monkeypatch.setattr(dep_mod, "METADATA_DIR", tmp_path)
    monkeypatch.setattr(dep_mod, "DEPENDENCY_PATH", str(tmp_path / "dependencies.json"))
    monkeypatch.setattr(rl_mod, "RL_DIR", tmp_path / "rl")
    monkeypatch.setattr(rl_mod, "RL_STATE_PATH", tmp_path / "rl" / "rl_state.json")
    monkeypatch.setattr(rl_mod, "EXPERIENCE_REPLAY_PATH", tmp_path / "rl" / "replay.jsonl")
    monkeypatch.setattr(rl_mod, "CORRECTIONS_META_PATH", tmp_path / "rl" / "corrections.json")
    monkeypatch.setattr(rl_mod, "CORRECTIONS_INDEX_PATH", tmp_path / "rl" / "corrections.index")
    monkeypatch.setattr(rl_mod, "EPISODES_CACHE_PATH", tmp_path / "rl" / "episodes.json")

    file_a = tmp_path / "alpha_app.py"
    file_b = tmp_path / "beta_app.py"
    file_a.write_text("import requests\n", encoding="utf-8")
    file_b.write_text("import flask\n", encoding="utf-8")

    dep_mod.build_dependency_graph([str(file_a)], project_name="repo-alpha")
    dep_mod.build_dependency_graph([str(file_b)], project_name="repo-beta")

    alpha_graph = dep_mod.load_dependency_map("repo-alpha")
    beta_graph = dep_mod.load_dependency_map("repo-beta")
    assert str(file_a) in alpha_graph["nodes"] and str(file_b) not in alpha_graph["nodes"]
    assert str(file_b) in beta_graph["nodes"] and str(file_a) not in beta_graph["nodes"]
    assert dep_mod.load_dependency_map("unindexed-repo") == {}

    # Mistake lessons stored under repo-alpha must not leak into repo-beta.
    rl_mod.record_rl_feedback(
        query="How does authentication work?",
        reward=-1.0,
        predicted_intent="backend_api",
        correction_text="alpha uses custom OAuth token exchange",
        project_name="repo-alpha",
    )
    assert len(rl_mod.retrieve_mistake_lessons("How does authentication work?", project_name="repo-alpha")) == 1
    assert rl_mod.retrieve_mistake_lessons("How does authentication work?", project_name="repo-beta") == []

    # Chat session memory keys must isolate project A from project B for identical session_id.
    qe_mod.chat_sessions.clear()
    monkeypatch.setattr(qe_mod, "generate_response", lambda *a, **kw: "Grounded reply")
    qe_mod._ask_llm("shared-sid", "q1", [{"file_path": "a.py", "content": "x"}], "architecture", 0.9, [], project_name="repo-alpha")
    qe_mod._ask_llm("shared-sid", "q2", [{"file_path": "b.py", "content": "y"}], "architecture", 0.9, [], project_name="repo-beta")
    assert "repo-alpha::shared-sid" in qe_mod.chat_sessions
    assert "repo-beta::shared-sid" in qe_mod.chat_sessions
    assert qe_mod.chat_sessions["repo-alpha::shared-sid"][0]["content"] == "q1"
    assert qe_mod.chat_sessions["repo-beta::shared-sid"][0]["content"] == "q2"


def test_mongo_timeout_graceful_fallback(tmp_path, monkeypatch):
    from pymongo.errors import ServerSelectionTimeoutError

    monkeypatch.setenv("MONGO_URI", "mongodb+srv://unreachable.example.net/testdb")
    monkeypatch.setenv("ALLOW_LOCAL_AUTH_FALLBACK", "true")
    monkeypatch.setattr(auth_mongo, "LOCAL_USERS_FILE", tmp_path / "users.json")
    monkeypatch.setattr(
        auth_mongo,
        "_open_mongo_collection",
        lambda cfg: (_ for _ in ()).throw(ServerSelectionTimeoutError("No replica set members found yet")),
    )

    client = TestClient(app)

    # Unknown email gives a clean actionable error instead of raw TopologyDescription dump.
    bad_login = client.post(
        "/auth/login",
        json={"email": "missing@example.com", "password": "password123"},
    )
    assert bad_login.status_code == 401
    assert "TCP port 27017 timed out" in bad_login.json()["detail"]
    assert "TopologyDescription" not in bad_login.json()["detail"]

    # Registration falls back cleanly to local storage when Atlas port 27017 is blocked.
    reg = client.post(
        "/auth/register",
        json={"name": "Offline User", "email": "offline@example.com", "password": "password123"},
    )
    assert reg.status_code == 200
    assert reg.json()["auth_backend"] == "local_dev_fallback_offline"

    good_login = client.post(
        "/auth/login",
        json={"email": "offline@example.com", "password": "password123"},
    )
    assert good_login.status_code == 200
    assert good_login.json()["user"]["email"] == "offline@example.com"


def test_multi_user_project_isolation(tmp_path, monkeypatch):
    import app.config as cfg_mod
    import app.main as main_mod
    import app.vector_store as vs_mod
    import app.ingestion as ing_mod

    _isolate_local_auth(tmp_path, monkeypatch)
    monkeypatch.setattr(cfg_mod, "INDEXES_DIR", tmp_path / "indexes")
    monkeypatch.setattr(cfg_mod, "METADATA_DIR", tmp_path / "metadata")
    monkeypatch.setattr(cfg_mod, "REPOS_DIR", tmp_path / "repos")
    monkeypatch.setattr(cfg_mod, "LOGS_DIR", tmp_path / "logs")
    monkeypatch.setattr(vs_mod, "INDEXES_DIR", tmp_path / "indexes")
    monkeypatch.setattr(vs_mod, "METADATA_DIR", tmp_path / "metadata")
    monkeypatch.setattr(ing_mod, "REPOS_DIR", tmp_path / "repos")

    # Seed a legacy global devsense-local index that authenticated users MUST NOT see.
    (tmp_path / "indexes").mkdir(parents=True, exist_ok=True)
    (tmp_path / "indexes" / "devsense-local.index").write_bytes(b"legacy")

    client = TestClient(app)

    reg_a = client.post(
        "/auth/register",
        json={"name": "User A", "email": "usera@example.com", "password": "password123"},
    )
    reg_b = client.post(
        "/auth/register",
        json={"name": "User B", "email": "userb@example.com", "password": "password123"},
    )
    tok_a = {"Authorization": f"Bearer {reg_a.json()['token']}"}
    tok_b = {"Authorization": f"Bearer {reg_b.json()['token']}"}

    # Neither authenticated user should see global devsense-local or each other's projects.
    assert client.get("/ml-status", headers=tok_a).json()["indexed_projects"] == []
    assert client.get("/ml-status", headers=tok_b).json()["indexed_projects"] == []
    assert client.get("/file-tree", params={"project_name": "devsense-local"}, headers=tok_b).json()["tree"] == []
    assert "No repository indexed" in client.get("/generate-architecture", params={"project_name": "devsense-local"}, headers=tok_b).json()["message"]

    # Create a project index ONLY for User A and verify User B still cannot see or read it.
    user_a = reg_a.json()["user"]
    scoped_a = main_mod._scoped_project_name(user_a, "shared-name")
    (tmp_path / "indexes" / f"{scoped_a}.index").write_bytes(b"a-index")

    assert client.get("/ml-status", headers=tok_a).json()["indexed_projects"] == ["shared-name"]
    assert client.get("/ml-status", headers=tok_b).json()["indexed_projects"] == []

    # Authenticated user cannot ingest local host workspace shortcut.
    bad_ingest = client.post(
        "/ingest",
        headers=tok_b,
        json={"repo_url": "local", "project_name": "devsense-local"},
    )
    assert bad_ingest.status_code == 400


def test_fast_github_zipball_async_ingest_and_arch_cache(tmp_path, monkeypatch):
    import io
    import time
    import zipfile

    import app.config as cfg_mod
    import app.dependency_analyzer as da_mod
    import app.ingestion as ing_mod
    import app.main as main_mod
    import app.vector_store as vs_mod

    _isolate_local_auth(tmp_path, monkeypatch)
    monkeypatch.setattr(cfg_mod, "INDEXES_DIR", tmp_path / "indexes")
    monkeypatch.setattr(cfg_mod, "METADATA_DIR", tmp_path / "metadata")
    monkeypatch.setattr(cfg_mod, "REPOS_DIR", tmp_path / "repos")
    monkeypatch.setattr(cfg_mod, "LOGS_DIR", tmp_path / "logs")
    monkeypatch.setattr(vs_mod, "INDEXES_DIR", tmp_path / "indexes")
    monkeypatch.setattr(vs_mod, "METADATA_DIR", tmp_path / "metadata")
    monkeypatch.setattr(ing_mod, "REPOS_DIR", tmp_path / "repos")
    monkeypatch.setattr(da_mod, "METADATA_DIR", tmp_path / "metadata")
    monkeypatch.setattr(da_mod, "DEPENDENCY_PATH", tmp_path / "metadata" / "dependencies.json")
    monkeypatch.setattr(main_mod, "INDEXES_DIR", tmp_path / "indexes", raising=False)

    # 1. Verify _download_github_zipball strips archive prefix, sends Bearer header, and skips node_modules.
    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("octo-demo-abc123/src/service.py", "def ping():\n    return 'pong'\n")
        zf.writestr("octo-demo-abc123/README.md", "# Demo\n")
        zf.writestr("octo-demo-abc123/node_modules/pkg/index.js", "module.exports = 1;\n")
    zip_bytes = zip_buf.getvalue()

    captured_headers = {}

    class _FakeZipResp:
        status_code = 200

        def raise_for_status(self):
            return None

        def iter_content(self, chunk_size=131072):
            yield zip_bytes

    def _fake_get(url, headers=None, stream=True, timeout=35):
        captured_headers.update(headers or {})
        return _FakeZipResp()

    monkeypatch.setattr(ing_mod.requests, "get", _fake_get)
    dest_dir = tmp_path / "extracted_repo"
    ok = ing_mod._download_github_zipball("octo", "demo", dest_dir, github_token="ghp_zip_secret")
    assert ok is True
    assert captured_headers.get("Authorization") == "Bearer ghp_zip_secret"
    assert (dest_dir / "src" / "service.py").exists()
    assert (dest_dir / "README.md").exists()
    assert not (dest_dir / "node_modules").exists()

    # 2. Verify linear-time dependency graph linking.
    mod_a = tmp_path / "sample_a.py"
    mod_b = tmp_path / "sample_b.py"
    mod_a.write_text("import sample_b\n", encoding="utf-8")
    mod_b.write_text("VALUE = 42\n", encoding="utf-8")
    graph = da_mod.build_dependency_graph([str(mod_a), str(mod_b)], project_name="dep-proj")
    assert {"source": str(mod_a), "target": str(mod_b)} in graph["edges"]

    # 3. Verify background /ingest/start -> /ingest/status/{job_id}, owner isolation, and cached architecture.
    client = TestClient(app)
    reg_a = client.post(
        "/auth/register",
        json={"name": "Fast User", "email": "fasta@example.com", "password": "password123"},
    )
    reg_b = client.post(
        "/auth/register",
        json={"name": "Other User", "email": "fastb@example.com", "password": "password123"},
    )
    tok_a = {"Authorization": f"Bearer {reg_a.json()['token']}"}
    tok_b = {"Authorization": f"Bearer {reg_b.json()['token']}"}

    class _FakeIndex:
        ntotal = 2

    class _FakeVectorStore:
        def __init__(self, project_name):
            self.project_name = project_name
            self.index = _FakeIndex()

        def load(self):
            return None

    arch_calls = []

    def _fake_ingest(repo_url, project_name, github_token=None, allow_local_workspace=True, progress_cb=None):
        if progress_cb:
            progress_cb("downloading", 25, "Downloading repository archive...")
            progress_cb("embedding", 65, "Generating local embeddings...")
        return {"project_name": project_name, "chunk_count": 12, "file_count": 3}

    def _fake_gen_arch(display_project, vector_store, gemini_api_key=None):
        arch_calls.append(display_project)
        return f"## Architecture for {display_project} (v{len(arch_calls)})"

    monkeypatch.setattr(main_mod, "VectorStore", _FakeVectorStore)
    monkeypatch.setattr(main_mod, "ingest_repository", _fake_ingest)
    monkeypatch.setattr(main_mod, "_generate_architecture_text", _fake_gen_arch)

    start_res = client.post(
        "/ingest/start",
        headers=tok_a,
        json={"repo_url": "https://github.com/octo/demo.git", "project_name": "fast-repo"},
    )
    assert start_res.status_code == 200
    job_id = start_res.json()["job_id"]

    # Cross-user access to another user's ingest job is forbidden.
    forbidden = client.get(f"/ingest/status/{job_id}", headers=tok_b)
    assert forbidden.status_code == 403

    final_status = None
    for _ in range(30):
        poll = client.get(f"/ingest/status/{job_id}", headers=tok_a)
        assert poll.status_code == 200
        body = poll.json()
        if body["status"] in ("completed", "failed"):
            final_status = body
            break
        time.sleep(0.05)

    assert final_status is not None
    assert final_status["status"] == "completed"
    assert final_status["progress"] == 100
    assert final_status["chunk_count"] == 12
    assert len(arch_calls) == 1

    # Immediate cached Architecture Overview hit without regenerating.
    cached_arch = client.get("/generate-architecture", params={"project_name": "fast-repo"}, headers=tok_a)
    assert cached_arch.status_code == 200
    assert cached_arch.json()["cached"] is True
    assert "v1" in cached_arch.json()["architecture_overview"]
    assert len(arch_calls) == 1

    # Explicit refresh=true bypasses cache and updates it.
    refreshed_arch = client.get(
        "/generate-architecture",
        params={"project_name": "fast-repo", "refresh": "true"},
        headers=tok_a,
    )
    assert refreshed_arch.status_code == 200
    assert refreshed_arch.json()["cached"] is False
    assert "v2" in refreshed_arch.json()["architecture_overview"]
    assert len(arch_calls) == 2


