"""Gemini chatbot & repository Q&A service with seamless local open-source LLM fallback."""
import os
from typing import Dict, List, Optional

from app.config import MAX_CONTEXT_CHARS
from app.llm_service_local import (
    build_prompt as build_local_prompt,
    generate_response as generate_local_response,
)


def get_gemini_api_key(override_key: Optional[str] = None) -> str:
    """Return configured Gemini API key from request override or environment."""
    raw = (override_key if override_key is not None else os.getenv("GEMINI_API_KEY", "")).strip()
    if not raw or raw.startswith("your_"):
        return ""
    return raw


def is_gemini_configured(override_key: Optional[str] = None) -> bool:
    """Return True when a non-placeholder Gemini API key is configured."""
    return bool(get_gemini_api_key(override_key))


def build_prompt(query: str, retrieved_chunks: List[dict]) -> str:
    """Build a repository Q&A prompt using retrieved webpage and code chunks."""
    if not is_gemini_configured():
        return build_local_prompt(query, retrieved_chunks)

    context_parts: List[str] = []
    total_chars = 0
    max_chars = max(MAX_CONTEXT_CHARS, 12000)

    for chunk in retrieved_chunks:
        file_path = chunk.get("file_path") or chunk.get("file") or "unknown"
        start_line = chunk.get("start_line")
        end_line = chunk.get("end_line")
        line_info = f" (Lines {start_line}-{end_line})" if start_line and end_line else ""
        block = f"\nFile: {file_path}{line_info}\n{chunk.get('content', '').strip()}\n"
        if total_chars + len(block) > max_chars:
            break
        context_parts.append(block)
        total_chars += len(block)

    context_text = "".join(context_parts).strip()
    return (
        "You are DevSense, an AI developer assistant answering questions about a repository and its webpages.\n"
        "Use ONLY the provided Project Context and Learned Corrections.\n"
        "Provide clear explanations, cite exact file paths and line numbers, and avoid hallucination.\n\n"
        f"Project Context:\n{context_text}\n\n"
        f"Question:\n{query}\n"
    )


DEPRECATED_GEMINI_MODELS = {"gemini-2.5-flash", "gemini-2.5-flash-lite"}
FALLBACK_GEMINI_MODELS = [
    "gemini-flash-lite-latest",
    "gemini-3-flash-preview",
    "gemini-3.1-flash-lite-preview",
    "gemini-flash-latest",
    "gemini-3.8-flash",
]


def _candidate_gemini_models() -> List[str]:
    """Return ordered Gemini model IDs starting with active configured model."""
    configured = os.getenv("GEMINI_MODEL", "gemini-flash-lite-latest").strip()
    candidates: List[str] = []
    if configured and configured not in DEPRECATED_GEMINI_MODELS:
        candidates.append(configured)
    for model_id in FALLBACK_GEMINI_MODELS:
        if model_id not in candidates:
            candidates.append(model_id)
    return candidates


def generate_response(
    prompt: str,
    retrieved_chunks: Optional[List[dict]] = None,
    intent_info: Optional[Dict] = None,
    api_key: Optional[str] = None,
) -> str:
    """Generate a chatbot answer via Gemini API when configured, falling back to local LLM."""
    key = get_gemini_api_key(api_key)

    if not key:
        return generate_local_response(
            prompt,
            retrieved_chunks=retrieved_chunks,
            intent_info=intent_info,
        )

    try:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=key)
        last_exc = None
        for model_name in _candidate_gemini_models():
            try:
                response = client.models.generate_content(
                    model=model_name,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        temperature=0.2,
                        max_output_tokens=2000,
                    ),
                )
                answer = (response.text or "").strip()
                if answer:
                    if retrieved_chunks:
                        refs = []
                        for chunk in retrieved_chunks[:4]:
                            path = chunk.get("file_path") or chunk.get("file")
                            start = chunk.get("start_line")
                            end = chunk.get("end_line")
                            if path:
                                refs.append(f"{path}:{start}-{end}" if start and end else path)
                        unique_refs = list(dict.fromkeys(refs))
                        if unique_refs:
                            answer = f"{answer}\n\nSources: {', '.join(unique_refs)}"
                    return answer
            except Exception as model_exc:
                last_exc = model_exc
                err_msg = str(model_exc).lower()
                if any(
                    tok in err_msg
                    for tok in ("404", "not_found", "503", "unavailable", "high demand", "429", "resource_exhausted")
                ):
                    continue
                raise

        if last_exc is not None:
            raise last_exc
    except Exception as exc:
        print(f"Warning: Gemini API call failed ({exc}); falling back to local open-source LLM.")

    return generate_local_response(
        prompt,
        retrieved_chunks=retrieved_chunks,
        intent_info=intent_info,
    )
