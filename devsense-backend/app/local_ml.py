"""Ensemble local ML classifier (with online RL updates) and RL-weighted hybrid retriever."""
import json
import pickle
from datetime import datetime
from typing import Dict, List, Optional, Tuple

import numpy as np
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
from app.rl_engine import get_chunk_q_bonus, load_rl_state, select_retrieval_policy
from app.vector_store import VectorStore

INTENT_MODEL_PATH = MODELS_DIR / "intent_model.pkl"
TFIDF_INDEX_PATH = MODELS_DIR / "tfidf_index.pkl"
TRAINING_REPORT_PATH = MODELS_DIR / "training_report.json"

_MODEL_CACHE: Optional[Dict] = None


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

    with open(INTENT_MODEL_PATH, "wb") as f:
        pickle.dump(
            {
                "vectorizer": feature_union,
                "lr_classifier": lr_clf,
                "sgd_classifier": sgd_clf,
                "classes": lr_clf.classes_.tolist(),
            },
            f,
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
    with open(TFIDF_INDEX_PATH, "wb") as f:
        pickle.dump(
            {
                "project_name": project_name,
                "vectorizer": retrieval_vectorizer,
                "matrix": tfidf_matrix,
            },
            f,
        )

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
    """Load trained ensemble intent & TF-IDF models from disk with in-memory caching."""
    global _MODEL_CACHE
    if _MODEL_CACHE is not None:
        return _MODEL_CACHE

    if not INTENT_MODEL_PATH.exists():
        return None

    with open(INTENT_MODEL_PATH, "rb") as f:
        intent_bundle = pickle.load(f)

    tfidf_bundle = None
    if TFIDF_INDEX_PATH.exists():
        with open(TFIDF_INDEX_PATH, "rb") as f:
            tfidf_bundle = pickle.load(f)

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

    with open(INTENT_MODEL_PATH, "wb") as f:
        pickle.dump(bundle, f)
    return True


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
