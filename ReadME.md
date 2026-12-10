# DevSense - Local ML & AI-Powered Code Assistant

DevSense is an intelligent developer productivity tool that ingests local webpages (`devsense-frontend`), project source code (`devsense-backend`), or external Git repositories, trains a local ML intent/hybrid retrieval pipeline, and answers questions using a local open-source LLM—with **no external API keys required**.

## Features

- 🔍 **Local Webpage & Codebase Ingestion** - Extracts readable text from HTML/JSX webpages, React components, Python modules, and documentation
- 🧠 **Custom Local ML Pipeline** - Trains a `scikit-learn` TF-IDF + LogisticRegression intent classifier and hybrid semantic + lexical ranker on your project
- 📐 **Local Semantic Search** - Uses `sentence-transformers/all-MiniLM-L6-v2` embeddings and `faiss-cpu`
- 🤖 **Local Open-Source LLM** - Runs `Qwen/Qwen2.5-Coder-0.5B-Instruct` or Ollama (`qwen2.5-coder:0.5b`) out of the box, with optional Anthropic, OpenAI, or AWS Bedrock support
- 🐛 **Intelligent Debugging & Logs** - Error/stack-trace analysis and real-time JSONL activity logs
- 🔗 **Dependency & Impact Mapping** - Inspects both `package.json` and `requirements.txt` and builds AST/import impact graphs

## Tech Stack

**Backend:**
- FastAPI & Python 3.12+
- `scikit-learn`, `beautifulsoup4`, `faiss-cpu`
- `sentence-transformers` (`all-MiniLM-L6-v2`)
- Hugging Face `transformers` (`Qwen2.5-Coder-0.5B-Instruct`) / optional Ollama

**Frontend:**
- React 19 + Vite
- Tailwind CSS v4
- Framer Motion & Lucide React

## Quick Start

### Backend Setup

```bash
cd devsense-backend
pip install -r requirements.txt

# Optional: copy .env.example to .env to customize local model settings
# No API keys are needed for the default local ML/LLM mode!
python -m uvicorn app.main:app --reload --host 0.0.0.0 --port 5000
```

### Frontend Setup

```bash
cd devsense-frontend
npm install --legacy-peer-deps
npm run dev
```

### Access

- Frontend: `http://localhost:5173`
- Backend API: `http://localhost:5000`
- API Docs: `http://localhost:5000/docs`

## Local ML, Gemini Chatbot & MongoDB Auth Configuration (`.env`)

```env
PORT=5000
LLM_PROVIDER=gemini
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash

# Local fallback open-source AI (used automatically when GEMINI_API_KEY is unset)
LOCAL_LLM_BACKEND=transformers
LOCAL_MODEL_NAME=Qwen/Qwen2.5-Coder-0.5B-Instruct
LOCAL_EMBED_MODEL=sentence-transformers/all-MiniLM-L6-v2
LOCAL_QUANTIZE_INT8=false
DEFAULT_PROJECT_NAME=devsense-local
EMBED_DIM=384

# MongoDB Auth (paste your MongoDB URI or Atlas Data API key)
MONGO_URI=
MONGO_API_KEY=
MONGO_DATA_API_URL=
MONGO_DB_NAME=invisible_finance
MONGO_USERS_COLLECTION=users
JWT_SECRET=change-this-secret-in-production
```

Optional Ollama mode:
```env
LLM_PROVIDER=local
LOCAL_LLM_BACKEND=ollama
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=qwen2.5-coder:0.5b
```

## API Endpoints

- `GET /` — Health check
- `POST /train-local-ml` / `POST /ingest-local` / `POST /build-dataset` — Build expanded multi-source dataset, train ensemble + online ML model, & index `devsense-frontend` webpages + `devsense-backend` codebase
- `GET /ml-status` — Inspect trained ML metrics, dataset size, RL metrics, embedding backend, and local LLM status
- `POST /ingest` — Ingest a Git URL, local directory, `"local"`, or `http://localhost:...` webpage URL
- `POST /query` — Query indexed webpages & codebase using RL-weighted hybrid ML + local LLM
- `POST /rl-feedback` — Submit `+1` reward or `-1` mistake correction to update RL bandit Q-values, chunk Q-scores, mistake FAISS memory, and online classifier
- `GET /rl-stats` — Inspect Reinforcement Learning episodes, average rewards, and learned mistake corrections
- `GET /dependencies` — Get merged Node.js & Python dependencies
- `GET /file-tree` — Get project file structure
- `POST /impact-analysis` — Analyze file impact from `dependencies.json`
- `GET /generate-architecture` — Generate high-level architecture overview
- `POST /feedback` — Submit user feedback
- `GET /settings` — Get backend & local ML/LLM settings
- `GET /logs` — Fetch recent activity logs

## License

MIT
