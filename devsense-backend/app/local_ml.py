"""Ensemble local ML classifier (with online RL updates) and RL-weighted hybrid retriever."""
import json
from datetime import datetime
from typing import Dict, List, Optional, Tuple

import numpy as np
from scipy import sparse
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression, SGDClassifier
from sklearn.metrics import accuracy_score
from sklearn.metrics.pairwise import cosine_similarity
from sklearn.model_selection import train_test_split
from sklearn.pipeline import FeatureUnion

from app.config import DEFAULT_PROJECT_NAME, MODELS_DIR, REPOS_DIR
from app.dataset_builder import build_full_dataset
from app.dependency_analyzer import build_dependency_graph
from app.embeddings import generate_embeddings_batch
from app.rl_engine import (
    get_chunk_q_bonus,
    load_rl_state,
    register_intent_updater,
    select_retrieval_policy,
)
from app.vector_store import VectorStore

INTENT_MODEL_PATH = MODELS_DIR / "intent_model.json"
INTENT_WEIGHTS_PATH = MODELS_DIR / "intent_weights.npz"
TFIDF_INDEX_PATH = MODELS_DIR / "tfidf_index.json"
TFIDF_MATRIX_PATH = MODELS_DIR / "tfidf_matrix.npz"
TRAINING_REPORT_PATH = MODELS_DIR / "training_report.json"

_MODEL_CACHE: Optional[Dict] = None


def _restore_tfidf_vectorizer(params: Dict, vocabulary: Dict, idf_arr: np.ndarray) -> TfidfVectorizer:
    """Reconstruct a fitted TfidfVectorizer cleanly from JSON vocabulary + NumPy IDF weights."""
    vec_params = dict(params or {})
    if "ngram_range" in vec_params and isinstance(vec_params["ngram_range"], list):
        vec_params["ngram_range"] = tuple(vec_params["ngram_range"])
    vec = TfidfVectorizer(**vec_params)
    vec.vocabulary_ = {str(k): int(v) for k, v in (vocabulary or {}).items()}
    vec.idf_ = np.asarray(idf_arr, dtype=np.float64)
    return vec


def _save_intent_bundle(bundle: Dict) -> None:
    """Persist intent FeatureUnion + LogReg + SGD weights using safe JSON + NPZ (no pickle)."""
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    word_vec = bundle["vectorizer"].transformer_list[0][1]
    char_vec = bundle["vectorizer"].transformer_list[1][1]
    lr = bundle["lr_classifier"]
    sgd = bundle["sgd_classifier"]

    meta = {
        "classes": [str(c) for c in bundle.get("classes", [])],
        "word_vocab": {str(k): int(v) for k, v in (word_vec.vocabulary_ or {}).items()},
        "char_vocab": {str(k): int(v) for k, v in (char_vec.vocabulary_ or {}).items()},
        "sgd_t": float(getattr(sgd, "t_", 1.0)),
    }
    INTENT_MODEL_PATH.write_text(json.dumps(meta), encoding="utf-8")
    np.savez_compressed(
        INTENT_WEIGHTS_PATH,
        word_idf=np.asarray(word_vec.idf_, dtype=np.float64),
        char_idf=np.asarray(char_vec.idf_, dtype=np.float64),
        lr_coef=np.asarray(lr.coef_, dtype=np.float64),
        lr_intercept=np.asarray(lr.intercept_, dtype=np.float64),
        sgd_coef=np.asarray(sgd.coef_, dtype=np.float64),
        sgd_intercept=np.asarray(sgd.intercept_, dtype=np.float64),
    )


def _load_intent_bundle() -> Optional[Dict]:
    """Load saved intent classifiers from JSON + NPZ with allow_pickle=False."""
    if not INTENT_MODEL_PATH.exists() or not INTENT_WEIGHTS_PATH.exists():
        return None
    meta = json.loads(INTENT_MODEL_PATH.read_text(encoding="utf-8"))
    classes = [str(c) for c in meta.get("classes", [])]
    if not classes:
        return None

    with np.load(INTENT_WEIGHTS_PATH, allow_pickle=False) as weights:
        word_vec = _restore_tfidf_vectorizer(
            {"ngram_range": (1, 2), "max_features": 12000, "sublinear_tf": True, "stop_words": "english"},
            meta.get("word_vocab", {}),
            weights["word_idf"],
        )
        char_vec = _restore_tfidf_vectorizer(
            {"analyzer": "char_wb", "ngram_range": (3, 5), "max_features": 12000, "sublinear_tf": True},
            meta.get("char_vocab", {}),
            weights["char_idf"],
        )
        vectorizer = FeatureUnion([("word", word_vec), ("char", char_vec)])

        classes_arr = np.array(classes)
        lr = LogisticRegression(max_iter=1000, class_weight="balanced")
        lr.classes_ = classes_arr
        lr.coef_ = np.array(weights["lr_coef"], dtype=np.float64)
        lr.intercept_ = np.array(weights["lr_intercept"], dtype=np.float64)

        sgd = SGDClassifier(loss="log_loss", max_iter=1000, random_state=42)
        sgd.classes_ = classes_arr
        sgd.coef_ = np.array(weights["sgd_coef"], dtype=np.float64)
        sgd.intercept_ = np.array(weights["sgd_intercept"], dtype=np.float64)
        sgd.t_ = float(meta.get("sgd_t", 1.0))

    return {
        "vectorizer": vectorizer,
        "lr_classifier": lr,
        "sgd_classifier": sgd,
        "classes": classes,
    }


def _save_tfidf_bundle(project_name: str, vectorizer: TfidfVectorizer, matrix) -> None:
    """Persist retrieval TF-IDF vocabulary & sparse CSR matrix without pickle."""
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    csr = matrix.tocsr()
    meta = {
        "project_name": project_name,
        "vocabulary": {str(k): int(v) for k, v in (vectorizer.vocabulary_ or {}).items()},
        "shape": [int(csr.shape[0]), int(csr.shape[1])],
    }
    TFIDF_INDEX_PATH.write_text(json.dumps(meta), encoding="utf-8")
    np.savez_compressed(
        TFIDF_MATRIX_PATH,
        idf=np.asarray(vectorizer.idf_, dtype=np.float64),
        data=np.asarray(csr.data, dtype=np.float64),
        indices=np.asarray(csr.indices, dtype=np.int32),
        indptr=np.asarray(csr.indptr, dtype=np.int32),
    )


def _load_tfidf_bundle() -> Optional[Dict]:
    """Load saved retrieval TF-IDF matrix using JSON + NPZ (allow_pickle=False)."""
    if not TFIDF_INDEX_PATH.exists() or not TFIDF_MATRIX_PATH.exists():
        return None
    meta = json.loads(TFIDF_INDEX_PATH.read_text(encoding="utf-8"))
    with np.load(TFIDF_MATRIX_PATH, allow_pickle=False) as arrays:
        vec = _restore_tfidf_vectorizer(
            {"ngram_range": (1, 2), "max_features": 15000, "sublinear_tf": True},
            meta.get("vocabulary", {}),
            arrays["idf"],
        )
        shape = tuple(int(x) for x in meta.get("shape", [0, 0]))
        matrix = sparse.csr_matrix(
            (arrays["data"], arrays["indices"], arrays["indptr"]),
            shape=shape,
        )
    return {
        "project_name": meta.get("project_name"),
        "vectorizer": vec,
        "matrix": matrix,
    }


def _build_feature_extractor() -> FeatureUnion:
    """Combine word n-grams and subword character n-grams for code/URL/natural-language resilience."""
    return FeatureUnion([
        (
            "word",
            TfidfVectorizer(
                ngram_range=(1, 2),
                max_features=12000,
                sublinear_tf=True,
                stop_words="english",
            ),
        ),
        (
            "char",
            TfidfVectorizer(
                analyzer="char_wb",
                ngram_range=(3, 5),
                max_features=12000,
                sublinear_tf=True,
            ),
        ),
    ])


def train_local_ml_and_index(
    project_name: str = DEFAULT_PROJECT_NAME,
    webpage_urls: Optional[List[str]] = None,
    sync_default_alias: bool = True,
    include_hf_dataset: bool = True,
    hf_sample_size: int = 800,
) -> Dict:
    """Build expanded multi-source dataset, train ensemble + online ML classifiers, and build FAISS index."""
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    dataset = build_full_dataset(
        include_hf_dataset=include_hf_dataset,
        hf_sample_size=hf_sample_size,
        webpage_urls=webpage_urls,
    )
    chunks: List[Dict] = dataset["chunks"]

    if not chunks:
        raise ValueError("No local webpage or code files found to train on.")

    # Load all labeled training samples from the newly generated JSONL dataset.
    texts: List[str] = []
    labels: List[str] = []
    weights: List[float] = []
    with open(dataset["dataset_path"], "r", encoding="utf-8") as f:
        for line in f:
            if line.strip():
                row = json.loads(line)
                texts.append(row["text"])
                labels.append(row["label"])
                weights.append(float(row.get("weight", 1.0)))

    feature_union = _build_feature_extractor()
    x_all = feature_union.fit_transform(texts)
    sample_weights = np.asarray(weights, dtype="float32")
    unique_labels = sorted(set(labels))

    eval_accuracy = 1.0
    if len(unique_labels) > 1 and len(texts) >= 25:
        x_tr, x_te, y_tr, y_te, w_tr, _ = train_test_split(
            x_all, labels, sample_weights, test_size=0.2, random_state=42, stratify=labels
        )
        eval_lr = LogisticRegression(max_iter=1000, class_weight="balanced")
        eval_lr.fit(x_tr, y_tr, sample_weight=w_tr)
        eval_sgd = SGDClassifier(loss="log_loss", max_iter=1000, random_state=42)
        eval_sgd.fit(x_tr, y_tr, sample_weight=w_tr)
        probs = 0.6 * eval_lr.predict_proba(x_te) + 0.4 * eval_sgd.predict_proba(x_te)
        preds = [unique_labels[int(i)] for i in np.argmax(probs, axis=1)]
        eval_accuracy = float(accuracy_score(y_te, preds))

    lr_clf = LogisticRegression(max_iter=1000, class_weight="balanced")
    lr_clf.fit(x_all, labels, sample_weight=sample_weights)

    sgd_clf = SGDClassifier(loss="log_loss", max_iter=1000, random_state=42)
    sgd_clf.fit(x_all, labels, sample_weight=sample_weights)

    _save_intent_bundle(
        {
            "vectorizer": feature_union,
            "lr_classifier": lr_clf,
            "sgd_classifier": sgd_clf,
            "classes": lr_clf.classes_.tolist(),
        }
    )

    # 2. Build TF-IDF corpus matrix for hybrid retrieval.
    chunk_texts = [
        f"{c.get('file_path', '')} {c.get('source_type', '')}\n{c.get('content', '')}"
        for c in chunks
    ]
    retrieval_vectorizer = TfidfVectorizer(
        ngram_range=(1, 2),
        max_features=15000,
        sublinear_tf=True,
    )
    tfidf_matrix = retrieval_vectorizer.fit_transform(chunk_texts)
    _save_tfidf_bundle(project_name, retrieval_vectorizer, tfidf_matrix)

    # 3. Compute dense local embeddings and save FAISS index.
    # Never overwrite an ingested external Git repository's index with local DevSense chunks.
    is_external_repo = (
        bool(project_name)
        and project_name not in {DEFAULT_PROJECT_NAME, "default", "local"}
        and (REPOS_DIR / project_name).exists()
    )
    target_index_project = DEFAULT_PROJECT_NAME if is_external_repo else project_name

    embeddings = generate_embeddings_batch(chunk_texts)
    store = VectorStore(target_index_project)
    store.add_embeddings(embeddings, chunks)
    store.save()

    if sync_default_alias and target_index_project != "default":
        default_store = VectorStore("default")
        default_store.add_embeddings(embeddings, chunks)
        default_store.save()

    # 4. Build dependency graph for /impact-analysis.
    dep_graph = build_dependency_graph(dataset["files"], project_name=target_index_project)

    webpage_chunk_count = sum(
        1 for c in chunks if c.get("source_type") in {"webpage", "frontend_component"}
    )
    report = {
        "trained_at": datetime.now().isoformat(),
        "project_name": target_index_project,
        "file_count": dataset["file_count"],
        "chunk_count": len(chunks),
        "knowledge_card_count": dataset["knowledge_card_count"],
        "webpage_and_ui_chunks": webpage_chunk_count,
        "crawled_live_pages": dataset["crawled_live_pages"],
        "dataset_total_rows": dataset["dataset_total_rows"],
        "dataset_breakdown": dataset["dataset_breakdown"],
        "categories": unique_labels,
        "intent_eval_accuracy": round(eval_accuracy, 4),
        "dependency_nodes": len(dep_graph.get("nodes", [])),
        "dependency_edges": len(dep_graph.get("edges", [])),
    }
    TRAINING_REPORT_PATH.write_text(json.dumps(report, indent=2), encoding="utf-8")

    global _MODEL_CACHE
    _MODEL_CACHE = None
    return report


def _load_trained_models() -> Optional[Dict]:
    """Load trained ensemble intent & TF-IDF models safely from JSON/NPZ with in-memory caching."""
    global _MODEL_CACHE
    if _MODEL_CACHE is not None:
        return _MODEL_CACHE

    intent_bundle = _load_intent_bundle()
    if not intent_bundle:
        return None

    tfidf_bundle = _load_tfidf_bundle()
    _MODEL_CACHE = {"intent": intent_bundle, "tfidf": tfidf_bundle}
    return _MODEL_CACHE


def online_update_intent_classifier(
    query: str,
    target_intent: str,
    sample_weight: float = 2.0,
) -> bool:
    """Incrementally update the online SGDClassifier from RL mistake/reward feedback."""
    models = _load_trained_models()
    if not models:
        return False

    bundle = models["intent"]
    sgd = bundle.get("sgd_classifier")
    classes = bundle.get("classes", [])
    if sgd is None or target_intent not in classes:
        return False

    vec = bundle["vectorizer"].transform([query])
    if getattr(sgd, "class_weight", None) == "balanced":
        sgd.class_weight = None
    if hasattr(sgd, "classes_"):
        sgd.partial_fit(vec, [target_intent], sample_weight=[sample_weight])
    else:
        sgd.partial_fit(vec, [target_intent], classes=classes, sample_weight=[sample_weight])

    _save_intent_bundle(bundle)
    return True


register_intent_updater(online_update_intent_classifier)


def predict_query_intent(query: str) -> Tuple[str, float]:
    """Predict query category and confidence using the ensemble (LogReg + online SGD)."""
    models = _load_trained_models()
    if not models:
        return "architecture", 0.0

    bundle = models["intent"]
    vec = bundle["vectorizer"].transform([query])

    if "lr_classifier" in bundle and "sgd_classifier" in bundle:
        lr_probs = bundle["lr_classifier"].predict_proba(vec)[0]
        sgd_probs = bundle["sgd_classifier"].predict_proba(vec)[0]
        probs = 0.5 * lr_probs + 0.5 * sgd_probs
    else:
        probs = bundle["classifier"].predict_proba(vec)[0]

    classes = bundle["classes"]
    best_idx = int(np.argmax(probs))
    return str(classes[best_idx]), float(probs[best_idx])


def hybrid_rank_chunks(
    query: str,
    chunks: List[Dict],
    dense_indices: List[int],
    dense_distances: List[float],
    top_k: int = 5,
    project_name: str = DEFAULT_PROJECT_NAME,
    return_policy: bool = False,
):
    """Rank chunks using contextual-bandit policy weights, chunk Q-values, dense FAISS, and TF-IDF."""
    predicted_intent, intent_conf = predict_query_intent(query)
    policy_name, weights = select_retrieval_policy(predicted_intent)
    rl_state = load_rl_state()
    models = _load_trained_models()

    dense_scores: Dict[int, float] = {}
    for idx, dist in zip(dense_indices, dense_distances):
        if 0 <= idx < len(chunks):
            dense_scores[idx] = 1.0 / (1.0 + max(0.0, float(dist)))

    tfidf_scores = np.zeros(len(chunks), dtype="float32")
    tfidf_bundle = models.get("tfidf") if models else None
    if (
        tfidf_bundle
        and tfidf_bundle.get("project_name") == project_name
        and tfidf_bundle.get("matrix").shape[0] == len(chunks)
    ):
        q_vec = tfidf_bundle["vectorizer"].transform([query])
        tfidf_scores = cosine_similarity(q_vec, tfidf_bundle["matrix"]).ravel()
    elif chunks:
        temp_vec = TfidfVectorizer(max_features=4000, stop_words="english")
        try:
            docs = [f"{c.get('file_path', '')} {c.get('content', '')}" for c in chunks]
            mat = temp_vec.fit_transform(docs)
            tfidf_scores = cosine_similarity(temp_vec.transform([query]), mat).ravel()
        except Exception:
            pass

    scored: List[Tuple[float, int]] = []
    for idx, chunk in enumerate(chunks):
        d_score = dense_scores.get(idx, 0.0)
        t_score = float(tfidf_scores[idx]) if idx < len(tfidf_scores) else 0.0
        cat_bonus = weights["intent"] if chunk.get("category") == predicted_intent and intent_conf >= 0.20 else 0.0
        content_head = chunk.get("content", "")[:120]
        is_summary = (
            "Summary for" in content_head
            or "Card" in content_head
            or chunk.get("source_type") == "webpage"
        )
        summary_bonus = weights["summary"] if is_summary else 0.0
        q_bonus = get_chunk_q_bonus(predicted_intent, chunk, state=rl_state)

        total = weights["dense"] * d_score + weights["tfidf"] * t_score + cat_bonus + summary_bonus + q_bonus
        if total > 0:
            scored.append((total, idx))

    scored.sort(key=lambda item: item[0], reverse=True)
    ranked_chunks = [chunks[idx] for _, idx in scored[:top_k]]
    if return_policy:
        return ranked_chunks, predicted_intent, intent_conf, policy_name
    return ranked_chunks, predicted_intent, intent_conf


def get_training_report() -> Dict:
    """Return the latest saved ML training report or an untrained status payload."""
    if TRAINING_REPORT_PATH.exists():
        try:
            return json.loads(TRAINING_REPORT_PATH.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"status": "not_trained", "models_dir": str(MODELS_DIR)}
