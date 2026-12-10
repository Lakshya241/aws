import re

from app.config import DEFAULT_PROJECT_NAME
from app.embeddings import generate_embedding
from app.vector_store import VectorStore


def extract_file_references(error_text: str):
    pattern = r'File "(.+?)", line (\d+)'
    matches = re.findall(pattern, error_text)

    extracted = []
    for file_path, line in matches:
        extracted.append({
            "file_path": file_path,
            "line": int(line),
        })

    return extracted


def search_error_context(error_text: str, project_name: str = DEFAULT_PROJECT_NAME, top_k: int = 5):
    vector_store = VectorStore(project_name)
    vector_store.load()
    query_embedding = generate_embedding(error_text)
    return vector_store.search(query_embedding, top_k=top_k)
