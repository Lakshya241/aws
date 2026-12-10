"""Local semantic embeddings via sentence-transformers (with pre-warm & fast CPU batching)."""
import json
import os
import threading
from typing import List

import boto3
import numpy as np
from sklearn.feature_extraction.text import HashingVectorizer

from app.config import EMBED_DIM, LOCAL_EMBED_MODEL, USE_BEDROCK

REGION = "us-east-1"
EMBED_MODEL_ID = "amazon.titan-embed-text-v1"

_bedrock_client = boto3.client("bedrock-runtime", region_name=REGION) if USE_BEDROCK else None
_local_embedder = None
_embedder_failed = False
_embedder_lock = threading.Lock()


def _get_local_embedder():
    """Thread-safe lazy-load and cache of the SentenceTransformer embedding model."""
    global _local_embedder, _embedder_failed
    if _local_embedder is not None:
        return _local_embedder
    if _embedder_failed:
        return None

    with _embedder_lock:
        if _local_embedder is not None:
            return _local_embedder
        if _embedder_failed:
            return None
        try:
            import torch
            from sentence_transformers import SentenceTransformer

            torch.set_num_threads(min(6, os.cpu_count() or 4))
            try:
                # Prefer cached local model weights so startup/requests skip HuggingFace Hub checks.
                _local_embedder = SentenceTransformer(
                    LOCAL_EMBED_MODEL,
                    device="cpu",
                    local_files_only=True,
                )
            except Exception:
                _local_embedder = SentenceTransformer(LOCAL_EMBED_MODEL, device="cpu")
            return _local_embedder
        except Exception as exc:
            print(f"Warning: Could not load SentenceTransformer '{LOCAL_EMBED_MODEL}': {exc}")
            _embedder_failed = True
            return None


def warmup_embedder_async():
    """Pre-load the local embedding model in a daemon thread so first ingest is fast."""
    if USE_BEDROCK or _local_embedder is not None or _embedder_failed:
        return
    threading.Thread(target=_get_local_embedder, daemon=True).start()


def _hash_fallback_embeddings(texts: List[str], dim: int = EMBED_DIM) -> np.ndarray:
    """Deterministic feature-hashing fallback when no neural embedder is available."""
    vectorizer = HashingVectorizer(n_features=dim, alternate_sign=False, norm="l2")
    return vectorizer.transform(texts).toarray().astype("float32")


def _bedrock_embed(text: str) -> np.ndarray:
    body = json.dumps({"inputText": text})
    response = _bedrock_client.invoke_model(
        modelId=EMBED_MODEL_ID,
        body=body,
        contentType="application/json",
        accept="application/json",
    )
    response_body = json.loads(response["body"].read())
    embedding = response_body.get("embedding", response_body.get("embeddings", []))
    return np.array(embedding, dtype="float32")


def generate_embeddings_batch(texts: List[str], dim: int = EMBED_DIM, batch_size: int = 64) -> np.ndarray:
    """Generate a 2D float32 embedding matrix for a list of text chunks."""
    if not texts:
        return np.empty((0, dim), dtype="float32")

    # all-MiniLM-L6-v2 has a 256-token window (~1000 chars); truncating avoids wasted CPU tokenization.
    trimmed = [t[:1000] if isinstance(t, str) else str(t)[:1000] for t in texts]

    if USE_BEDROCK and _bedrock_client is not None:
        vectors = [_bedrock_embed(t) for t in trimmed]
        return np.vstack(vectors).astype("float32")

    embedder = _get_local_embedder()
    if embedder is not None:
        vectors = embedder.encode(
            trimmed,
            batch_size=batch_size,
            show_progress_bar=False,
            normalize_embeddings=True,
        )
        return np.asarray(vectors, dtype="float32")

    return _hash_fallback_embeddings(trimmed, dim=dim)


def generate_embedding(text: str, dim: int = EMBED_DIM) -> np.ndarray:
    """Generate a 1D float32 embedding vector for a single query or chunk."""
    matrix = generate_embeddings_batch([text], dim=dim)
    return matrix[0]


def get_embedding_backend_info() -> dict:
    """Return metadata describing the active embedding backend."""
    if USE_BEDROCK:
        return {"backend": "aws_bedrock", "model": EMBED_MODEL_ID, "dim": 1536}
    embedder = _get_local_embedder()
    if embedder is not None:
        dim = embedder.get_sentence_embedding_dimension() or EMBED_DIM
        return {"backend": "sentence_transformers", "model": LOCAL_EMBED_MODEL, "dim": int(dim)}
    return {"backend": "hashing_fallback", "model": "sklearn-HashingVectorizer", "dim": EMBED_DIM}
