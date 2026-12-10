"""Reinforcement Learning engine: contextual bandit policy, chunk Q-learning, mistake FAISS memory, and grounding critic."""
from datetime import datetime
import json
import math
import re
import uuid
from typing import Dict, List, Optional, Tuple

import faiss
import numpy as np

from app.config import EMBED_DIM, RL_DIR
from app.embeddings import generate_embedding, generate_embeddings_batch

RL_STATE_PATH = RL_DIR / "rl_state.json"
EXPERIENCE_REPLAY_PATH = RL_DIR / "experience_replay.jsonl"
CORRECTIONS_META_PATH = RL_DIR / "corrections.json"
CORRECTIONS_INDEX_PATH = RL_DIR / "corrections.index"
EPISODES_CACHE_PATH = RL_DIR / "recent_episodes.json"

_INTENT_UPDATER = None


def register_intent_updater(updater_fn) -> None:
    """Register an online classifier update hook to avoid circular imports."""
    global _INTENT_UPDATER
    _INTENT_UPDATER = updater_fn

# Contextual Bandit retrieval weighting policies.
POLICIES: Dict[str, Dict[str, float]] = {
    "balanced": {"dense": 0.50, "tfidf": 0.40, "intent": 0.10, "summary": 0.08},
    "dense_semantic": {"dense": 0.68, "tfidf": 0.22, "intent": 0.10, "summary": 0.06},
    "lexical_exact": {"dense": 0.30, "tfidf": 0.55, "intent": 0.15, "summary": 0.05},
    "summary_first": {"dense": 0.40, "tfidf": 0.28, "intent": 0.12, "summary": 0.24},
}


def _default_rl_state() -> Dict:
    return {
        "total_episodes": 0,
        "positive_feedback": 0,
        "negative_feedback": 0,
        "cumulative_reward": 0.0,
        "critic_episodes": 0,
        "critic_reward_sum": 0.0,
        "policy_q": {},
        "policy_counts": {},
        "chunk_q": {},
        "updated_at": None,
    }


def load_rl_state() -> Dict:
    """Load persisted RL bandit & Q-table state from disk."""
    RL_DIR.mkdir(parents=True, exist_ok=True)
    if RL_STATE_PATH.exists():
        try:
            data = json.loads(RL_STATE_PATH.read_text(encoding="utf-8"))
            base = _default_rl_state()
            base.update(data)
            return base
        except Exception:
            pass
    return _default_rl_state()


def save_rl_state(state: Dict):
    """Persist RL state to disk."""
    RL_DIR.mkdir(parents=True, exist_ok=True)
    state["updated_at"] = datetime.now().isoformat()
    RL_STATE_PATH.write_text(json.dumps(state, indent=2), encoding="utf-8")


def _load_recent_episodes() -> Dict[str, Dict]:
    if EPISODES_CACHE_PATH.exists():
        try:
            return json.loads(EPISODES_CACHE_PATH.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


def _save_recent_episodes(episodes: Dict[str, Dict]):
    RL_DIR.mkdir(parents=True, exist_ok=True)
    # Keep at most the latest 100 episodes in the quick-lookup cache.
    if len(episodes) > 100:
        keys = list(episodes.keys())[-100:]
        episodes = {k: episodes[k] for k in keys}
    EPISODES_CACHE_PATH.write_text(json.dumps(episodes, indent=2), encoding="utf-8")


def make_chunk_key(chunk: dict) -> str:
    """Build a stable identifier for a chunk used in chunk-level Q-learning."""
    path = chunk.get("file_path") or chunk.get("file") or "unknown"
    start = chunk.get("start_line", 0)
    end = chunk.get("end_line", 0)
    return f"{path}:{start}-{end}"


def select_retrieval_policy(intent: str, exploration_c: float = 0.25) -> Tuple[str, Dict[str, float]]:
    """Select a retrieval weighting policy using UCB1 over the intent context."""
    state = load_rl_state()
    q_map = state["policy_q"].get(intent, {})
    c_map = state["policy_counts"].get(intent, {})
    total_pulls = sum(c_map.values())

    # Prefer untested actions first so all policies get initial signal, then use UCB1.
    best_action = "balanced"
    best_score = -1e9
    for action in POLICIES:
        count = c_map.get(action, 0)
        if count == 0:
            return action, POLICIES[action]
        q_val = q_map.get(action, 0.0)
        ucb = q_val + exploration_c * math.sqrt(math.log(max(1, total_pulls)) / count)
        if ucb > best_score:
            best_score = ucb
            best_action = action

    return best_action, POLICIES[best_action]


def get_chunk_q_bonus(intent: str, chunk: dict, state: Optional[Dict] = None) -> float:
    """Return learned Q-value adjustment in [-0.30, +0.30] for a chunk under an intent."""
    rl_state = state or load_rl_state()
    key = f"{intent}::{make_chunk_key(chunk)}"
    q_val = float(rl_state["chunk_q"].get(key, 0.0))
    return max(-0.30, min(0.30, 0.25 * q_val))


def start_episode(
    query: str,
    predicted_intent: str,
    policy_name: str,
    ranked_chunks: List[dict],
    answer: str,
) -> Tuple[str, float]:
    """Record a query episode and evaluate an automatic grounding critic reward."""
    episode_id = str(uuid.uuid4())
    chunk_keys = [make_chunk_key(c) for c in ranked_chunks[:6]]
    critic_reward = compute_grounding_reward(answer, ranked_chunks)

    # Apply mild automatic critic update to the policy (human feedback overrides strongly later).
    state = load_rl_state()
    _update_policy_q(state, predicted_intent, policy_name, critic_reward, lr=0.10)
    state["critic_episodes"] = int(state.get("critic_episodes", 0)) + 1
    state["critic_reward_sum"] = float(state.get("critic_reward_sum", 0.0)) + critic_reward
    save_rl_state(state)

    episodes = _load_recent_episodes()
    episodes[episode_id] = {
        "episode_id": episode_id,
        "timestamp": datetime.now().isoformat(),
        "query": query,
        "predicted_intent": predicted_intent,
        "policy": policy_name,
        "chunk_keys": chunk_keys,
        "answer": answer,
        "critic_reward": critic_reward,
    }
    _save_recent_episodes(episodes)
    return episode_id, critic_reward


def compute_grounding_reward(answer: str, retrieved_chunks: List[dict]) -> float:
    """Estimate grounding reward in [-0.4, +0.3] by comparing cited files/routes against context."""
    if not answer or not retrieved_chunks:
        return -0.2

    context_blob = " ".join(
        f"{c.get('file_path', '')} {c.get('content', '')}" for c in retrieved_chunks
    ).lower()

    # Check referenced endpoints like /something and filenames like foo.py / Foo.jsx.
    cited_routes = set(re.findall(r"(?<![\w.])/[a-z][a-z0-9\-_/]{1,35}", answer.lower()))
    cited_files = set(re.findall(r"\b[a-z0-9_\-]+\.(?:py|jsx|js|tsx|ts|html|json|md)\b", answer.lower()))

    if not cited_routes and not cited_files:
        return 0.05 if len(answer) > 30 else -0.1

    hits = 0
    misses = 0
    for token in cited_routes | cited_files:
        if token in context_blob:
            hits += 1
        else:
            misses += 1

    if hits + misses == 0:
        return 0.0
    score = (0.30 * hits - 0.35 * misses) / (hits + misses)
    return round(max(-0.4, min(0.3, score)), 4)


def _update_policy_q(state: Dict, intent: str, action: str, reward: float, lr: float = 0.25):
    """Incremental Q-value update for contextual bandit action under an intent."""
    q_map = state["policy_q"].setdefault(intent, {})
    c_map = state["policy_counts"].setdefault(intent, {})

    old_q = float(q_map.get(action, 0.0))
    new_q = old_q + lr * (reward - old_q)
    q_map[action] = round(new_q, 4)
    c_map[action] = int(c_map.get(action, 0)) + 1


def _update_chunk_q(state: Dict, intent: str, chunk_keys: List[str], reward: float):
    """Update per-chunk Q-values so mistake chunks drop and helpful chunks rise."""
    lr = 0.35 if reward < 0 else 0.25
    for key in chunk_keys:
        full_key = f"{intent}::{key}"
        old_q = float(state["chunk_q"].get(full_key, 0.0))
        new_q = max(-1.0, min(1.0, old_q + lr * (reward - old_q)))
        state["chunk_q"][full_key] = round(new_q, 4)


def _add_correction_lesson(
    query: str,
    wrong_answer: str,
    correction_text: str,
    correct_intent: str,
    reward: float,
    project_name: Optional[str] = None,
):
    """Persist a mistake/correction lesson and rebuild the correction FAISS index."""
    RL_DIR.mkdir(parents=True, exist_ok=True)
    lessons: List[Dict] = []
    if CORRECTIONS_META_PATH.exists():
        try:
            lessons = json.loads(CORRECTIONS_META_PATH.read_text(encoding="utf-8"))
        except Exception:
            lessons = []

    lessons.append({
        "id": str(uuid.uuid4()),
        "timestamp": datetime.now().isoformat(),
        "project_name": project_name or "",
        "query": query,
        "wrong_answer": wrong_answer[:600],
        "correction_text": correction_text.strip(),
        "correct_intent": correct_intent,
        "reward": reward,
    })

    CORRECTIONS_META_PATH.write_text(json.dumps(lessons, indent=2, ensure_ascii=False), encoding="utf-8")

    queries = [item["query"] for item in lessons]
    vectors = generate_embeddings_batch(queries)
    if vectors.shape[0] > 0:
        index = faiss.IndexFlatL2(int(vectors.shape[1]))
        index.add(vectors.astype("float32"))
        faiss.write_index(index, str(CORRECTIONS_INDEX_PATH))


def retrieve_mistake_lessons(
    query: str,
    top_k: int = 2,
    project_name: Optional[str] = None,
) -> List[Dict]:
    """Retrieve semantically similar past mistake corrections scoped to a project."""
    if not CORRECTIONS_INDEX_PATH.exists() or not CORRECTIONS_META_PATH.exists():
        return []

    try:
        index = faiss.read_index(str(CORRECTIONS_INDEX_PATH))
        lessons = json.loads(CORRECTIONS_META_PATH.read_text(encoding="utf-8"))
        if index.ntotal == 0 or not lessons:
            return []

        q_vec = generate_embedding(query).astype("float32").reshape(1, -1)
        if q_vec.shape[1] != index.d:
            return []

        k = min(max(top_k * 5, 10), index.ntotal)
        distances, indices = index.search(q_vec, k)
        matched: List[Dict] = []
        for idx, dist in zip(indices[0], distances[0]):
            if 0 <= idx < len(lessons):
                entry = lessons[idx]
                entry_project = entry.get("project_name")
                if project_name and entry_project and entry_project != project_name:
                    continue
                if project_name and not entry_project and project_name not in {"default", "devsense-local"}:
                    continue
                # Normalized embeddings: L2^2 = 2 - 2*cos_sim -> cos_sim = 1 - dist/2.
                similarity = max(0.0, 1.0 - float(dist) / 2.0)
                if similarity >= 0.50:
                    copy_entry = dict(entry)
                    copy_entry["similarity"] = round(similarity, 4)
                    matched.append(copy_entry)
                    if len(matched) >= top_k:
                        break
        return matched
    except Exception:
        return []


def record_rl_feedback(
    query: str,
    reward: float,
    episode_id: Optional[str] = None,
    predicted_intent: Optional[str] = None,
    correct_intent: Optional[str] = None,
    policy: Optional[str] = None,
    chunk_keys: Optional[List[str]] = None,
    model_answer: str = "",
    correction_text: str = "",
    project_name: Optional[str] = None,
) -> Dict:
    """Process positive/negative user reward, update Q-tables, store corrections, and trigger online ML learning."""
    RL_DIR.mkdir(parents=True, exist_ok=True)
    episodes = _load_recent_episodes()
    ep = episodes.get(episode_id, {}) if episode_id else {}

    eff_query = query or ep.get("query", "")
    eff_intent = predicted_intent or ep.get("predicted_intent", "architecture")
    eff_policy = policy or ep.get("policy", "balanced")
    eff_chunks = chunk_keys if chunk_keys is not None else ep.get("chunk_keys", [])
    eff_answer = model_answer or ep.get("answer", "")
    bounded_reward = max(-1.0, min(1.0, float(reward)))

    state = load_rl_state()
    state["total_episodes"] += 1
    state["cumulative_reward"] = round(float(state["cumulative_reward"]) + bounded_reward, 4)
    if bounded_reward >= 0:
        state["positive_feedback"] += 1
    else:
        state["negative_feedback"] += 1

    _update_policy_q(state, eff_intent, eff_policy, bounded_reward, lr=0.30)
    if eff_chunks:
        _update_chunk_q(state, eff_intent, eff_chunks, bounded_reward)
    save_rl_state(state)

    replay_entry = {
        "timestamp": datetime.now().isoformat(),
        "project_name": project_name or "",
        "episode_id": episode_id,
        "query": eff_query,
        "predicted_intent": eff_intent,
        "correct_intent": correct_intent or (eff_intent if bounded_reward > 0 else ""),
        "policy": eff_policy,
        "chunk_keys": eff_chunks,
        "model_answer": eff_answer[:600],
        "correction_text": correction_text.strip(),
        "reward": bounded_reward,
    }
    with open(EXPERIENCE_REPLAY_PATH, "a", encoding="utf-8") as f:
        f.write(json.dumps(replay_entry, ensure_ascii=False) + "\n")

    if correction_text.strip() and eff_query:
        _add_correction_lesson(
            query=eff_query,
            wrong_answer=eff_answer,
            correction_text=correction_text,
            correct_intent=correct_intent or eff_intent,
            reward=bounded_reward,
            project_name=project_name,
        )

    # Trigger immediate online update on the ML intent classifier when intent is confirmed/corrected.
    online_updated = False
    target_intent = correct_intent or (eff_intent if bounded_reward > 0 else None)
    if target_intent and eff_query and _INTENT_UPDATER is not None:
        online_updated = _INTENT_UPDATER(
            query=eff_query,
            target_intent=target_intent,
            sample_weight=3.0 if bounded_reward < 0 else 1.5,
        )

    return {
        "status": "rl_updated",
        "reward": bounded_reward,
        "policy_updated": eff_policy,
        "online_classifier_updated": online_updated,
        "correction_stored": bool(correction_text.strip()),
        "rl_stats": get_rl_stats(),
    }


def get_rl_stats() -> Dict:
    """Return summarized reinforcement learning metrics and policy statistics."""
    state = load_rl_state()
    total = state["total_episodes"]
    avg_reward = round(state["cumulative_reward"] / total, 4) if total > 0 else 0.0

    corrections_count = 0
    if CORRECTIONS_META_PATH.exists():
        try:
            corrections_count = len(json.loads(CORRECTIONS_META_PATH.read_text(encoding="utf-8")))
        except Exception:
            pass

    replay_count = 0
    if EXPERIENCE_REPLAY_PATH.exists():
        try:
            replay_count = sum(1 for line in EXPERIENCE_REPLAY_PATH.read_text(encoding="utf-8").splitlines() if line.strip())
        except Exception:
            pass

    critic_eps = state.get("critic_episodes", 0)
    avg_critic = round(state.get("critic_reward_sum", 0.0) / critic_eps, 4) if critic_eps > 0 else 0.0

    return {
        "total_feedback_episodes": total,
        "positive_feedback": state["positive_feedback"],
        "negative_feedback": state["negative_feedback"],
        "average_reward": avg_reward,
        "critic_episodes": critic_eps,
        "average_grounding_reward": avg_critic,
        "learned_corrections_count": corrections_count,
        "replay_buffer_size": replay_count,
        "tracked_chunk_q_values": len(state["chunk_q"]),
        "policy_q": state["policy_q"],
        "policy_counts": state["policy_counts"],
        "updated_at": state["updated_at"],
    }
