"""Hybrid ML + RL retrieval, mistake-lesson injection, and Gemini/local LLM query orchestration."""
import os
from typing import Optional

from app.config import DEFAULT_PROJECT_NAME, MAX_CONTEXT_CHARS, TOP_K_DEFAULT
from app.embeddings import generate_embedding
from app.llm_service import LLM_PROVIDER, build_prompt, generate_response
from app.llm_service_gemini import is_gemini_configured
from app.local_ml import hybrid_rank_chunks, train_local_ml_and_index
from app.rl_engine import (
    make_chunk_key,
    retrieve_mistake_lessons,
    start_episode,
)
from app.vector_store import VectorStore, _make_paths

MAX_HISTORY = 10
chat_sessions = {}


def get_index_path(project_name: str) -> str:
    idx_path, _ = _make_paths(project_name)
    return idx_path


def get_chunks_path(project_name: str) -> str:
    _, meta_path = _make_paths(project_name)
    return meta_path


def embed_text(text: str):
    """Generate a float32 embedding vector for text."""
    return generate_embedding(text).astype("float32")


def _ask_llm(
    session_id: str,
    question: str,
    retrieved_chunks: list,
    intent: str,
    intent_confidence: float,
    lessons: list,
    gemini_api_key: Optional[str] = None,
    project_name: str = DEFAULT_PROJECT_NAME,
) -> str:
    """Format context, past RL mistake lessons, and project-scoped chat history for Gemini or local LLM."""
    session_key = f"{project_name or DEFAULT_PROJECT_NAME}::{session_id}"
    if session_key not in chat_sessions:
        chat_sessions[session_key] = []

    history = chat_sessions[session_key]
    base_prompt = build_prompt(question, retrieved_chunks)

    lesson_text = ""
    if lessons:
        lesson_lines = []
        for item in lessons:
            corr = item.get("correction_text", "")
            wrong = item.get("wrong_answer", "")[:180]
            if corr:
                lesson_lines.append(
                    f"- Similar past query ({item.get('similarity', 0):.0%} match): \"{item.get('query', '')}\"\n"
                    f"  Avoid wrong claim: {wrong}\n"
                    f"  Learned correction: {corr}"
                )
        if lesson_lines:
            lesson_text = "LEARNED CORRECTIONS FROM PAST MISTAKES (Follow strictly!):\n" + "\n".join(lesson_lines) + "\n\n"

    history_text = ""
    for msg in history[-4:]:
        prefix = "User" if msg["role"] == "user" else "Assistant"
        history_text += f"\n{prefix}: {msg['content'][:400]}\n"

    full_prompt = (
        f"Predicted Topic: {intent} ({intent_confidence:.0%})\n"
        + lesson_text
        + (f"Recent Conversation:\n{history_text}\n" if history_text else "")
        + base_prompt
    )
    max_limit = 14000 if (LLM_PROVIDER == "gemini" and is_gemini_configured(gemini_api_key)) else MAX_CONTEXT_CHARS + 1800
    full_prompt = full_prompt[:max_limit]

    try:
        if LLM_PROVIDER == "gemini":
            answer = generate_response(
                full_prompt,
                retrieved_chunks=retrieved_chunks,
                intent_info={"intent": intent, "confidence": intent_confidence},
                api_key=gemini_api_key,
            )
        elif LLM_PROVIDER == "local":
            answer = generate_response(
                full_prompt,
                retrieved_chunks=retrieved_chunks,
                intent_info={"intent": intent, "confidence": intent_confidence},
            )
        else:
            answer = generate_response(full_prompt)

        strong_lessons = [
            item for item in lessons
            if item.get("similarity", 0.0) >= 0.85 and item.get("correction_text")
        ]
        if strong_lessons:
            top_corr = strong_lessons[0]["correction_text"]
            if top_corr.lower()[:40] not in answer.lower():
                answer = f"Learned Correction (RL Verified): {top_corr}\n\n{answer}"

        history.append({"role": "user", "content": question})
        history.append({"role": "assistant", "content": answer})
        chat_sessions[session_key] = history[-MAX_HISTORY:]
        return answer
    except Exception as exc:
        return f"Error: {str(exc)}"


def query_codebase(
    project_name: str,
    session_id: str,
    query: str,
    top_k: int = TOP_K_DEFAULT,
    return_metadata: bool = False,
    gemini_api_key: Optional[str] = None,
):
    """Retrieve webpage/code context with RL bandit ranking, apply mistake memory, and answer."""
    target_project = project_name or DEFAULT_PROJECT_NAME
    index_path = get_index_path(target_project)

    if (
        not os.path.exists(index_path)
        and not target_project.startswith("u_")
        and target_project in {"default", DEFAULT_PROJECT_NAME}
    ):
        train_local_ml_and_index(project_name=DEFAULT_PROJECT_NAME)
        index_path = get_index_path(target_project)

    if not os.path.exists(index_path):
        display = target_project.split("__", 1)[1] if target_project.startswith("u_") and "__" in target_project else target_project
        msg = f"Index not found for project '{display}'. Please ingest one of your repositories first."
        return {"response": msg} if return_metadata else msg

    store = VectorStore(target_project)
    store.load()
    if store.index.ntotal == 0 or not store.metadata:
        msg = "No relevant code or webpage data indexed yet."
        return {"response": msg} if return_metadata else msg

    query_vector = embed_text(query)
    candidate_k = min(max(25, top_k * 4), store.index.ntotal)
    dense_indices, dense_distances = store.search_with_scores(query_vector, top_k=candidate_k)

    ranked_chunks, intent, confidence, policy_name = hybrid_rank_chunks(
        query=query,
        chunks=store.metadata,
        dense_indices=dense_indices,
        dense_distances=dense_distances,
        top_k=top_k,
        project_name=target_project,
        return_policy=True,
    )

    if not ranked_chunks:
        ranked_chunks = [store.metadata[i] for i in dense_indices[:top_k] if 0 <= i < len(store.metadata)]

    if not ranked_chunks:
        msg = "No relevant code found."
        return {"response": msg} if return_metadata else msg

    lessons = retrieve_mistake_lessons(query, project_name=target_project)
    answer = _ask_llm(
        session_id,
        query,
        ranked_chunks,
        intent,
        confidence,
        lessons,
        gemini_api_key=gemini_api_key,
        project_name=target_project,
    )
    episode_id, critic_reward = start_episode(
        query=query,
        predicted_intent=intent,
        policy_name=policy_name,
        ranked_chunks=ranked_chunks,
        answer=answer,
    )

    llm_used = (
        "gemini"
        if (LLM_PROVIDER == "gemini" and is_gemini_configured(gemini_api_key))
        else ("local" if LLM_PROVIDER in {"gemini", "local"} else LLM_PROVIDER)
    )

    if return_metadata:
        sources = [
            {
                "file": c.get("file_path") or c.get("file"),
                "start_line": c.get("start_line"),
                "end_line": c.get("end_line"),
                "source_type": c.get("source_type"),
            }
            for c in ranked_chunks[:5]
        ]
        return {
            "response": answer,
            "episode_id": episode_id,
            "predicted_intent": intent,
            "intent_confidence": round(confidence, 4),
            "rl_policy": policy_name,
            "grounding_reward": critic_reward,
            "applied_lessons": len(lessons),
            "llm_used": llm_used,
            "chunk_keys": [make_chunk_key(c) for c in ranked_chunks[:6]],
            "sources": sources,
        }
    return answer
