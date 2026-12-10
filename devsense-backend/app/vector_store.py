"""FAISS vector store wrapper with dynamic embedding dimensions and workspace-safe paths."""
import json
import os
from typing import List, Optional, Tuple

import faiss
import numpy as np

from app.config import EMBED_DIM, INDEXES_DIR, METADATA_DIR


def _make_paths(project_name: str) -> Tuple[str, str]:
    """Return absolute (index_path, metadata_path) for a given project name."""
    name = project_name or "default"
    index_path = str(INDEXES_DIR / f"{name}.index")
    metadata_path = str(METADATA_DIR / f"{name}.json")
    return index_path, metadata_path


class VectorStore:
    """Per-project FAISS IndexFlatL2 store paired with JSON chunk metadata."""

    def __init__(self, project_name: Optional[str] = None, embed_dim: int = EMBED_DIM):
        self.project_name = project_name or "default"
        self.embed_dim = embed_dim
        self.index = faiss.IndexFlatL2(embed_dim)
        self.metadata: List[dict] = []

    def add_embeddings(self, embeddings, chunks: List[dict]):
        """Replace stored vectors and metadata with the provided batch."""
        if embeddings is None or len(embeddings) == 0:
            raise ValueError("No embeddings provided.")

        vectors = np.asarray(embeddings, dtype="float32")
        if vectors.ndim == 1:
            vectors = np.expand_dims(vectors, 0)

        self.embed_dim = int(vectors.shape[1])
        self.index = faiss.IndexFlatL2(self.embed_dim)
        self.metadata = []

        self.index.add(vectors)
        self.metadata.extend(chunks)

    def save(self):
        """Persist FAISS index and JSON metadata to disk."""
        INDEXES_DIR.mkdir(parents=True, exist_ok=True)
        METADATA_DIR.mkdir(parents=True, exist_ok=True)

        idx_path, meta_path = _make_paths(self.project_name)
        faiss.write_index(self.index, idx_path)
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump(self.metadata, f, ensure_ascii=False)

    def load(self):
        """Load FAISS index and JSON metadata from disk if present."""
        idx_path, meta_path = _make_paths(self.project_name)

        if os.path.exists(idx_path):
            self.index = faiss.read_index(idx_path)
            self.embed_dim = int(self.index.d)

        if os.path.exists(meta_path):
            with open(meta_path, "r", encoding="utf-8") as f:
                self.metadata = json.load(f)

    def search_with_scores(self, query_embedding, top_k: int = 8) -> Tuple[List[int], List[float]]:
        """Return matching chunk indices and L2 distances for a query embedding."""
        if self.index.ntotal == 0:
            return [], []

        query_vector = np.asarray(query_embedding, dtype="float32")
        if query_vector.ndim == 1:
            query_vector = np.expand_dims(query_vector, 0)

        if query_vector.shape[1] != self.index.d:
            raise ValueError(
                f"Query embedding dimension {query_vector.shape[1]} "
                f"does not match index dimension {self.index.d}"
            )

        k = min(top_k, self.index.ntotal)
        distances, indices = self.index.search(query_vector, k)
        return [int(i) for i in indices[0] if i >= 0], [float(d) for d in distances[0]]

    def search(self, query_embedding, top_k: int = 4) -> List[dict]:
        """Return matching chunk metadata dicts for a query embedding."""
        indices, _ = self.search_with_scores(query_embedding, top_k=top_k)
        return [self.metadata[idx] for idx in indices if 0 <= idx < len(self.metadata)]
