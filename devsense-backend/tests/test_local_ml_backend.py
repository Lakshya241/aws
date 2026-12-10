"""Integration tests for DevSense expanded dataset, RL mistake-learning, and FastAPI endpoints."""
from pathlib import Path
import sys

from fastapi.testclient import TestClient

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

import app.config as config  # noqa: E402
import app.auth_mongo as auth_mongo  # noqa: E402
from app.local_extractor import extract_html_webpage, extract_jsx_webpage_summary  # noqa: E402
from app.local_ml import predict_query_intent, train_local_ml_and_index  # noqa: E402
from app.main import app  # noqa: E402
import app.rl_engine as rl_engine  # noqa: E402


def test_html_and_jsx_webpage_extraction():
    html = """
    <html>
      <head><title>DevSense Local Page</title></head>
      <body>
        <h1>Welcome to DevSense</h1>
        <button>Analyze Code</button>
        <input placeholder="Enter repo URL" />
      </body>
    </html>
    """
    extracted = extract_html_webpage(html, "index.html")
    assert extracted["title"] == "DevSense Local Page"
    assert "Welcome to DevSense" in extracted["summary"]
    assert "button:Analyze Code" in extracted["summary"]

    jsx = """
    import Navbar from "../components/Navbar";
    export default function SamplePage() {
      return (
        <div>
          <h1>Dashboard Overview</h1>
          <input placeholder="Search codebase..." />
        </div>
      );
    }
    """
    jsx_summary = extract_jsx_webpage_summary(jsx, "src/pages/Sample.jsx")
    assert "SamplePage" in jsx_summary
    assert "Dashboard Overview" in jsx_summary
    assert "Search codebase..." in jsx_summary


def test_expanded_dataset_and_ml_training():
    report = train_local_ml_and_index(
        project_name="devsense-local",
        include_hf_dataset=True,
        hf_sample_size=800,
    )
    assert report["file_count"] > 0
    assert report["chunk_count"] > 200
    assert report["knowledge_card_count"] > 10
    assert report["webpage_and_ui_chunks"] > 50
    assert report["dataset_total_rows"] >= 1000
    assert report["intent_eval_accuracy"] >= 0.75

    intent_ui, conf_ui = predict_query_intent("Explain the Dashboard webpage and Landing page in React")
    assert intent_ui == "frontend_ui"
    assert conf_ui > 0.2

    intent_api, conf_api = predict_query_intent("What FastAPI endpoints are defined in main.py?")
    assert intent_api == "backend_api"
    assert conf_api > 0.2


def test_rl_mistake_learning_loop(tmp_path, monkeypatch):
    # Isolate RL state files in tmp_path so production data/rl stays clean.
    monkeypatch.setattr(rl_engine, "RL_STATE_PATH", tmp_path / "rl_state.json")
    monkeypatch.setattr(rl_engine, "EXPERIENCE_REPLAY_PATH", tmp_path / "experience_replay.jsonl")
    monkeypatch.setattr(rl_engine, "CORRECTIONS_META_PATH", tmp_path / "corrections.json")
    monkeypatch.setattr(rl_engine, "CORRECTIONS_INDEX_PATH", tmp_path / "corrections.index")
    monkeypatch.setattr(rl_engine, "EPISODES_CACHE_PATH", tmp_path / "recent_episodes.json")

    client = TestClient(app)
    unique_query = "What is the exact port and route for DevSense Landing page?"

    first_res = client.post(
        "/query",
        json={
            "project_name": "devsense-local",
            "session_id": "rl-test-session",
            "query": unique_query,
        },
    )
    assert first_res.status_code == 200
    ep = first_res.json()
    assert ep["episode_id"]
    assert ep["rl_policy"] in rl_engine.POLICIES

    # Simulate user flagging a mistake (-1 reward) and teaching the exact correction.
    learned_fact = "DevSense Landing page runs at route '/' on Vite port 5173 (Landing.jsx) and Dashboard runs at '/app'."
    fb_res = client.post(
        "/rl-feedback",
        json={
            "project_name": "devsense-local",
            "query": unique_query,
            "reward": -1.0,
            "episode_id": ep["episode_id"],
            "predicted_intent": ep["predicted_intent"],
            "correct_intent": "frontend_ui",
            "policy": ep["rl_policy"],
            "chunk_keys": ep["chunk_keys"],
            "model_answer": ep["response"],
            "correction_text": learned_fact,
        },
    )
    assert fb_res.status_code == 200
    fb_data = fb_res.json()
    assert fb_data["correction_stored"] is True
    assert fb_data["online_classifier_updated"] is True
    assert fb_data["rl_stats"]["negative_feedback"] == 1
    assert fb_data["rl_stats"]["learned_corrections_count"] == 1
    assert fb_data["rl_stats"]["tracked_chunk_q_values"] > 0

    # Verify the policy Q-value shifted negative after the -1 penalty.
    stats = client.get("/rl-stats").json()
    assert stats["policy_q"][ep["predicted_intent"]][ep["rl_policy"]] < 0

    # Re-query the same question and verify RL applies the learned correction lesson!
    second_res = client.post(
        "/query",
        json={
            "project_name": "devsense-local",
            "session_id": "rl-test-session",
            "query": unique_query,
        },
    )
    assert second_res.status_code == 200
    second_data = second_res.json()
    assert second_data["applied_lessons"] >= 1
    assert "Landing.jsx" in second_data["response"]
    assert "5173" in second_data["response"]


def test_fastapi_endpoints_and_gemini_fallback(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    client = TestClient(app)

    health = client.get("/")
    assert health.status_code == 200
    assert health.json()["llm_provider"] in {"gemini", "local"}

    settings = client.get("/settings")
    assert settings.status_code == 200
    assert settings.json()["port"] == 5000
    assert settings.json()["ml_trained"] is True

    ml_status = client.get("/ml-status")
    assert ml_status.status_code == 200
    ml_data = ml_status.json()
    assert ml_data["ml_model_trained"] is True
    assert ml_data["training_report"]["dataset_total_rows"] >= 1000
    assert "rl_stats" in ml_data
    assert "devsense-local" in ml_data["indexed_projects"]

    deps = client.get("/dependencies", params={"project_name": "devsense-local"})
    assert deps.status_code == 200
    dep_names = {p["name"] for p in deps.json()["packages"]}
    assert "react" in dep_names
    assert "fastapi" in dep_names

    tree = client.get("/file-tree", params={"project_name": "devsense-local"})
    assert tree.status_code == 200
    assert len(tree.json()["tree"]) > 0

    impact = client.post("/impact-analysis", json={"file_path": "embeddings.py"})
    assert impact.status_code == 200
    assert impact.json()["impact_score"] >= 0

    arch = client.get("/generate-architecture", params={"project_name": "devsense-local"})
    assert arch.status_code == 200
    assert len(arch.json()["architecture_overview"]) > 20

    logs = client.get("/logs", params={"project_name": "devsense-local"})
    assert logs.status_code == 200
    assert logs.json()["total"] >= 1


def test_mongo_auth_endpoints(tmp_path, monkeypatch):
    # Isolate tests from real MongoDB Atlas .env so test accounts never touch production DB.
    monkeypatch.delenv("MONGO_URI", raising=False)
    monkeypatch.delenv("MONGODB_URI", raising=False)
    monkeypatch.delenv("MONGO_API_KEY", raising=False)
    monkeypatch.setattr(auth_mongo, "LOCAL_USERS_FILE", tmp_path / "users.json")
    client = TestClient(app)

    status = client.get("/auth/status")
    assert status.status_code == 200
    assert "mode" in status.json()

    reg = client.post(
        "/auth/register",
        json={"name": "Test Dev", "email": "dev@example.com", "password": "secret123"},
    )
    assert reg.status_code == 200
    reg_data = reg.json()
    assert reg_data["user"]["email"] == "dev@example.com"
    token = reg_data["token"]

    dup = client.post(
        "/auth/register",
        json={"name": "Test Dev", "email": "dev@example.com", "password": "secret123"},
    )
    assert dup.status_code == 400

    bad_login = client.post(
        "/auth/login",
        json={"email": "dev@example.com", "password": "wrongpassword"},
    )
    assert bad_login.status_code == 401

    good_login = client.post(
        "/auth/login",
        json={"email": "dev@example.com", "password": "secret123"},
    )
    assert good_login.status_code == 200
    assert good_login.json()["user"]["name"] == "Test Dev"

    me = client.get("/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["user"]["email"] == "dev@example.com"


def test_gemini_service_routing_and_mock_response(monkeypatch):
    import app.llm_service_gemini as gem

    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    assert gem.is_gemini_configured() is False
    assert gem.is_gemini_configured("your_gemini_api_key_here") is False
    assert gem.is_gemini_configured("AIzaFakeTestKey123") is True

    class _FakeResp:
        text = "Gemini explained Landing.jsx and main.py cleanly."

    class _FakeModels:
        def generate_content(self, model, contents, config):
            assert model
            assert "Question" in contents or "test prompt" in contents
            return _FakeResp()

    class _FakeClient:
        def __init__(self, api_key):
            assert api_key == "AIzaFakeTestKey123"
            self.models = _FakeModels()

    import google.genai as google_genai

    monkeypatch.setattr(google_genai, "Client", _FakeClient)
    ans = gem.generate_response(
        "test prompt",
        retrieved_chunks=[{"file_path": "devsense-backend/app/main.py", "start_line": 1, "end_line": 10}],
        api_key="AIzaFakeTestKey123",
    )
    assert "Gemini explained Landing.jsx" in ans
    assert "Sources: devsense-backend/app/main.py:1-10" in ans
