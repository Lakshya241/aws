# DevSense AI — Full Node.js Backend (`devsense-backend-node`)

Complete Node.js / Express replacement for the Python FastAPI backend, preserving 1:1 API routes, per-user isolation, Fernet-compatible encrypted GitHub tokens, MongoDB Auth (with offline JSON fallback), Zipball + shallow Git ingestion, hybrid vector + TF-IDF retrieval, RL contextual-bandit ranking, and Gemini/local LLM generation.

## Quick Start

1. **Install dependencies** (already installed if bootstrapped):
   ```bash
   cd devsense-backend-node
   npm install
   ```
   Optional: copy `.env.example` to `.env`. If keys such as `MONGO_URI`, `JWT_SECRET`, `GEMINI_API_KEY`, `GITHUB_CLIENT_ID`, or `GITHUB_CLIENT_SECRET` are unset locally, `src/config.js` inherits them from `../devsense-backend/.env`.

2. **Start the Node.js Backend** (default `PORT=5000`, configurable via `.env`):
   ```bash
   npm start
   # or with file-watch auto-reload:
   npm run dev
   ```

3. **Start the Frontend Node Express Server** (`devsense-frontend/server.js`):
   ```bash
   cd ../devsense-frontend
   npm start
   # Serves built UI on http://localhost:5173 and proxies /api/* -> http://localhost:5000
   ```
   Or for hot-reloading Vite development against the Node backend:
   ```bash
   cd ../devsense-frontend
   npm run dev
   ```

4. **Run Automated Tests**:
   ```bash
   cd devsense-backend-node
   npm test
   ```
