import { createApp } from "./app.js";
import { getConfig } from "./config.js";
import { getAuthBackendStatus } from "./services/authMongo.js";
import { getGitHubOAuthStatus } from "./services/githubService.js";
import { isGeminiConfigured } from "./services/llmService.js";

const app = createApp();
const cfg = getConfig();

app.listen(cfg.port, "0.0.0.0", () => {
  const auth = getAuthBackendStatus();
  const gh = getGitHubOAuthStatus();
  console.log(
    `[DevSense Node Backend] Listening on http://0.0.0.0:${cfg.port} | runtime=nodejs | ` +
      `auth=${auth.mode} | gemini=${isGeminiConfigured() ? cfg.geminiModel : "fallback"} | ` +
      `github_oauth=${gh.oauth_configured ? "configured" : "pat-only"}`
  );
});
