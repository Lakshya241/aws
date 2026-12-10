"""Local open-source LLM service using Hugging Face Transformers (default) or Ollama."""
import os
import threading
from typing import Dict, List, Optional, Tuple

import requests

from app.config import (
    LOCAL_LLM_BACKEND,
    LOCAL_MODEL_NAME,
    LOCAL_QUANTIZE_INT8,
    MAX_CONTEXT_CHARS,
    OLLAMA_BASE_URL,
    OLLAMA_MODEL,
)

_TOKENIZER = None
_MODEL = None
_LOADED_MODEL_ID: Optional[str] = None
_MODEL_LOAD_ERROR: Optional[str] = None
_MODEL_LOCK = threading.RLock()


def build_prompt(query: str, retrieved_chunks: List[dict]) -> str:
    """Build a concise grounded prompt referencing file paths and line numbers."""
    context_parts: List[str] = []
    total_chars = 0

    for chunk in retrieved_chunks:
        file_path = chunk.get("file_path") or chunk.get("file") or "unknown"
        start_line = chunk.get("start_line")
        end_line = chunk.get("end_line")
        line_info = f" (Lines {start_line}-{end_line})" if start_line and end_line else ""
        block = f"\nFile: {file_path}{line_info}\n{chunk.get('content', '').strip()}\n"
        if total_chars + len(block) > MAX_CONTEXT_CHARS:
            remaining = MAX_CONTEXT_CHARS - total_chars
            if remaining > 150:
                context_parts.append(block[:remaining])
            break
        context_parts.append(block)
        total_chars += len(block)

    context_text = "".join(context_parts).strip()
    return (
        "You are DevSense, an AI software engineer explaining this codebase and its webpages.\n"
        "Answer using ONLY the provided context. Cite exact file paths, endpoints, or UI sections.\n"
        "If the context does not cover something, clearly state what is missing.\n\n"
        f"Project Context:\n{context_text}\n\n"
        f"Question:\n{query}\n"
    )


def _apply_int8_quantization(model):
    """Apply PyTorch dynamic int8 quantization on Linear layers for CPU efficiency."""
    import torch

    try:
        quant_mod = getattr(torch, "ao", None)
        if quant_mod is not None and hasattr(quant_mod, "quantization"):
            return quant_mod.quantization.quantize_dynamic(model, {torch.nn.Linear}, dtype=torch.qint8)
        return torch.quantization.quantize_dynamic(model, {torch.nn.Linear}, dtype=torch.qint8)
    except Exception as exc:
        print(f"Warning: Skipping dynamic int8 quantization ({exc}); using float32.")
        return model


def _load_transformers_model() -> Tuple[Optional[object], Optional[object]]:
    """Lazy-load and cache the local Hugging Face tokenizer and causal LM."""
    global _TOKENIZER, _MODEL, _LOADED_MODEL_ID, _MODEL_LOAD_ERROR

    if _MODEL is not None and _TOKENIZER is not None and _LOADED_MODEL_ID == LOCAL_MODEL_NAME:
        return _TOKENIZER, _MODEL

    try:
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        torch.set_num_threads(min(6, os.cpu_count() or 4))
        tokenizer = AutoTokenizer.from_pretrained(LOCAL_MODEL_NAME)
        model = AutoModelForCausalLM.from_pretrained(
            LOCAL_MODEL_NAME,
            torch_dtype=torch.float32,
            low_cpu_mem_usage=True,
        )
        if LOCAL_QUANTIZE_INT8:
            model = _apply_int8_quantization(model)
        if hasattr(model, "generation_config"):
            model.generation_config.temperature = None
            model.generation_config.top_p = None
            model.generation_config.top_k = None
        model.eval()

        _TOKENIZER = tokenizer
        _MODEL = model
        _LOADED_MODEL_ID = LOCAL_MODEL_NAME
        _MODEL_LOAD_ERROR = None
        return _TOKENIZER, _MODEL
    except Exception as exc:
        _MODEL_LOAD_ERROR = str(exc)
        print(f"Warning: Local Transformers model '{LOCAL_MODEL_NAME}' failed to load: {exc}")
        return None, None


def _generate_with_transformers(prompt: str, max_new_tokens: int = 180) -> str:
    """Run local CPU generation using the cached Hugging Face causal LM."""
    import torch

    with _MODEL_LOCK:
        tokenizer, model = _load_transformers_model()
        if tokenizer is None or model is None:
            raise RuntimeError(_MODEL_LOAD_ERROR or f"Could not load local model '{LOCAL_MODEL_NAME}'")

        messages = [
            {
                "role": "system",
                "content": (
                    "You are DevSense, a senior developer assistant. Explain code and local webpages "
                    "accurately in clear bullet points based strictly on the provided context."
                ),
            },
            {"role": "user", "content": prompt},
        ]

        if hasattr(tokenizer, "apply_chat_template") and getattr(tokenizer, "chat_template", None):
            formatted = tokenizer.apply_chat_template(
                messages, tokenize=False, add_generation_prompt=True
            )
        else:
            formatted = f"{messages[0]['content']}\n\n{prompt}\n\nAnswer:"

        inputs = tokenizer(
            formatted,
            return_tensors="pt",
            truncation=True,
            max_length=900,
        )
        prompt_len = inputs["input_ids"].shape[1]

        with torch.no_grad():
            output_ids = model.generate(
                **inputs,
                max_new_tokens=min(max_new_tokens, 150),
                do_sample=False,
                repetition_penalty=1.12,
                no_repeat_ngram_size=3,
                pad_token_id=tokenizer.eos_token_id,
            )

        generated = output_ids[0][prompt_len:]
        return tokenizer.decode(generated, skip_special_tokens=True).strip()


def _generate_with_ollama(prompt: str) -> str:
    """Send prompt to a running local Ollama instance."""
    url = f"{OLLAMA_BASE_URL.rstrip('/')}/api/chat"
    payload = {
        "model": OLLAMA_MODEL,
        "messages": [
            {
                "role": "system",
                "content": (
                    "You are DevSense, a senior developer assistant. Explain code and local webpages "
                    "concisely using only the provided context."
                ),
            },
            {"role": "user", "content": prompt},
        ],
        "stream": False,
        "options": {"temperature": 0.2},
    }
    response = requests.post(url, json=payload, timeout=120)
    response.raise_for_status()
    data = response.json()
    return data.get("message", {}).get("content", "").strip()


def _extractive_fallback(retrieved_chunks: Optional[List[dict]], intent_info: Optional[Dict]) -> str:
    """Produce a grounded fallback summary from retrieved chunks if generation fails."""
    if not retrieved_chunks:
        return "No matching webpage or codebase context was found. Please train/ingest the local project first."

    lines = []
    if intent_info:
        lines.append(
            f"[Local ML Intent: {intent_info.get('intent', 'general')} "
            f"({intent_info.get('confidence', 0.0):.0%})]"
        )
    lines.append("Relevant sections found in the local project:")
    for chunk in retrieved_chunks[:4]:
        path = chunk.get("file_path") or chunk.get("file") or "unknown"
        start = chunk.get("start_line")
        end = chunk.get("end_line")
        loc = f":{start}-{end}" if start and end else ""
        preview = chunk.get("content", "").strip().splitlines()[:4]
        lines.append(f"- {path}{loc}\n  " + " | ".join(p.strip() for p in preview if p.strip()))
    return "\n".join(lines)


def generate_response(
    prompt: str,
    retrieved_chunks: Optional[List[dict]] = None,
    intent_info: Optional[Dict] = None,
) -> str:
    """Generate a response via local Ollama or Hugging Face Transformers with grounded citations."""
    answer = ""
    error_note = None

    if LOCAL_LLM_BACKEND == "ollama":
        try:
            answer = _generate_with_ollama(prompt)
        except Exception as exc:
            error_note = f"Ollama error ({exc})"
    else:
        try:
            answer = _generate_with_transformers(prompt)
        except Exception as exc:
            error_note = f"Local model error ({exc})"

    if not answer:
        fallback = _extractive_fallback(retrieved_chunks, intent_info)
        return f"{error_note}\n\n{fallback}" if error_note else fallback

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


def get_local_llm_status() -> Dict:
    """Report active local LLM configuration and load status."""
    return {
        "backend": LOCAL_LLM_BACKEND,
        "model": OLLAMA_MODEL if LOCAL_LLM_BACKEND == "ollama" else LOCAL_MODEL_NAME,
        "quantize_int8": LOCAL_QUANTIZE_INT8 if LOCAL_LLM_BACKEND == "transformers" else False,
        "loaded": _MODEL is not None,
        "load_error": _MODEL_LOAD_ERROR,
    }
