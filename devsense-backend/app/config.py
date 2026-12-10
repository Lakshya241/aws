import os
from pathlib import Path
from dotenv import load_dotenv

# Prevent transformers/sentence-transformers from importing TensorFlow on CPU machines.
os.environ.setdefault("USE_TF", "0")
os.environ.setdefault("USE_TORCH", "1")
os.environ.setdefault("TRANSFORMERS_NO_TF", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

BACKEND_DIR = Path(__file__).resolve().parent.parent
WORKSPACE_DIR = BACKEND_DIR.parent
DATA_DIR = BACKEND_DIR / "data"
REPOS_DIR = DATA_DIR / "repos"
INDEXES_DIR = DATA_DIR / "indexes"
METADATA_DIR = DATA_DIR / "metadata"
MODELS_DIR = DATA_DIR / "models"
DATASETS_DIR = DATA_DIR / "datasets"
RL_DIR = DATA_DIR / "rl"
AUTH_DIR = DATA_DIR / "auth"
FEEDBACK_DIR = DATA_DIR / "feedback"
LOGS_DIR = DATA_DIR / "logs"

load_dotenv(BACKEND_DIR / ".env")
load_dotenv()

USE_BEDROCK = os.getenv("USE_BEDROCK", "false").lower() == "true"
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "gemini").lower()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-flash-lite-latest")
PORT = int(os.getenv("PORT", "5000"))
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:5173").rstrip("/")
GITHUB_CLIENT_ID = os.getenv("GITHUB_CLIENT_ID", "").strip()
GITHUB_CLIENT_SECRET = os.getenv("GITHUB_CLIENT_SECRET", "").strip()
GITHUB_REDIRECT_URI = os.getenv("GITHUB_REDIRECT_URI", "").strip()

# Local open-source ML/AI configuration
LOCAL_LLM_BACKEND = os.getenv("LOCAL_LLM_BACKEND", "transformers").lower()
LOCAL_MODEL_NAME = os.getenv("LOCAL_MODEL_NAME", "Qwen/Qwen2.5-Coder-0.5B-Instruct")
LOCAL_EMBED_MODEL = os.getenv("LOCAL_EMBED_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
LOCAL_QUANTIZE_INT8 = os.getenv("LOCAL_QUANTIZE_INT8", "false").lower() == "true"
OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen2.5-coder:0.5b")

DEFAULT_PROJECT_NAME = os.getenv("DEFAULT_PROJECT_NAME", "devsense-local")
EMBED_DIM = 1536 if USE_BEDROCK else int(os.getenv("EMBED_DIM", "384"))

MAX_FILES = int(os.getenv("MAX_FILES", "10000"))
MAX_FILE_SIZE = int(os.getenv("MAX_FILE_SIZE", "500000"))
MAX_CHUNKS = int(os.getenv("MAX_CHUNKS", "10000"))
MAX_FILE_SIZE_KB = MAX_FILE_SIZE // 1000
MAX_CONTEXT_CHARS = int(os.getenv("MAX_CONTEXT_CHARS", "2800"))
TOP_K_DEFAULT = int(os.getenv("TOP_K_DEFAULT", "5"))
