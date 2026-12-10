import { Router } from "express";
import { HttpError, optionalUserFromRequest, requireUserFromRequest } from "../middleware/authMiddleware.js";
import {
  clearUserGitHubConnection,
  decodeAccessToken,
  getUserGitHubToken,
  getUserPublicProfile,
  loginOrRegisterGitHubUser,
  updateUserGitHubConnection,
} from "../services/authMongo.js";
import {
  buildGitHubAuthorizeUrl,
  consumeOAuthHandoff,
  exchangeOAuthCodeForToken,
  fetchGitHubUserProfile,
  getGitHubConfig,
  getGitHubOAuthStatus,
  GitHubPermissionError,
  issueOAuthHandoff,
  listUserRepositories,
  verifyOAuthState,
} from "../services/githubService.js";
import { listUserProjects, sanitizeProjectName } from "../utils/projectScope.js";

const router = Router();

async function githubStatusHandler(req, res, next) {
  try {
    const status = getGitHubOAuthStatus();
    const user = optionalUserFromRequest(req);
    let connected = false;
    let github_username = "";
    let github_avatar = "";
    let github_scopes = "";
    let github_auth_type = "";

    if (user) {
      const profile = await getUserPublicProfile(user.id);
      if (profile) {
        connected = Boolean(profile.github_connected);
        github_username = profile.github_username || "";
        github_avatar = profile.github_avatar || "";
        github_scopes = profile.github_scopes || "";
        github_auth_type = profile.github_auth_type || "";
      }
    }

    res.json({
      ...status,
      connected,
      github_username,
      github_avatar,
      github_scopes,
      github_auth_type,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/auth/github/status", githubStatusHandler);
router.get("/github/status", githubStatusHandler);

router.get("/auth/github/login", (req, res) => {
  const mode = req.query.mode === "connect" ? "connect" : "signin";
  const token = String(req.query.token || "").trim();
  const redirect = String(req.query.redirect || "").toLowerCase() === "true";

  let userId = "";
  if (mode === "connect") {
    const decoded = decodeAccessToken(token);
    if (!decoded) {
      return res
        .status(401)
        .json({ detail: "Valid DevSense session token is required to link GitHub." });
    }
    userId = decoded.id;
  }

  try {
    const authorizeUrl = buildGitHubAuthorizeUrl({ mode, userId });
    if (redirect) {
      return res.redirect(302, authorizeUrl);
    }
    return res.json({ authorize_url: authorizeUrl });
  } catch (err) {
    if (redirect) {
      const frontendUrl = getGitHubConfig().frontendUrl;
      const route = mode === "connect" ? "app" : "login";
      const qs = new URLSearchParams({ oauth_error: err.message });
      return res.redirect(302, `${frontendUrl}/${route}?${qs.toString()}`);
    }
    return res.status(400).json({ detail: err.message });
  }
});

router.get("/auth/github/callback", async (req, res) => {
  const { code, state, error, error_description } = req.query;
  const frontendUrl = getGitHubConfig().frontendUrl;

  const redirectError = (msg, mode = "signin") => {
    const route = mode === "connect" ? "app" : "login";
    const qs = new URLSearchParams({ oauth_error: String(msg || "OAuth error") });
    return res.redirect(302, `${frontendUrl}/${route}?${qs.toString()}`);
  };

  if (error) {
    return redirectError(error_description || error);
  }
  if (!code || !state) {
    return redirectError("Missing authorization code or state from GitHub.");
  }

  const claims = verifyOAuthState(String(state));
  if (!claims) {
    return redirectError("Expired or invalid GitHub OAuth state. Please try again.");
  }

  const mode = claims.mode || "signin";
  const userId = claims.user_id || "";

  try {
    const { token: accessToken, scope: tokenScope } = await exchangeOAuthCodeForToken(String(code));
    const { profile: ghProfile, scopes: headerScopes } = await fetchGitHubUserProfile(accessToken);
    const scopes = headerScopes || tokenScope;

    if (mode === "connect" && userId) {
      await updateUserGitHubConnection({
        userId,
        githubProfile: ghProfile,
        accessToken,
        scopes,
        authType: "oauth",
      });
      return res.redirect(302, `${frontendUrl}/app?github_connected=1`);
    }

    const authResult = await loginOrRegisterGitHubUser({
      githubProfile: ghProfile,
      accessToken,
      scopes,
      authType: "oauth",
    });
    const oauthCode = issueOAuthHandoff(authResult);
    const qs = new URLSearchParams({ oauth_code: oauthCode });
    return res.redirect(302, `${frontendUrl}/login?${qs.toString()}`);
  } catch (err) {
    return redirectError(err.message, mode);
  }
});

router.post("/auth/github/exchange", (req, res) => {
  const oauthCode = String(req.body?.oauth_code || "").trim();
  const payload = consumeOAuthHandoff(oauthCode);
  if (!payload) {
    return res
      .status(400)
      .json({ detail: "OAuth session expired or invalid. Please sign in again." });
  }
  return res.json(payload);
});

router.post("/github/connect-token", async (req, res) => {
  let user;
  try {
    user = requireUserFromRequest(req);
  } catch (err) {
    return res.status(err.status || 401).json({ detail: err.detail || err.message });
  }

  const accessToken = String(req.body?.access_token || "").trim();
  try {
    const { profile: ghProfile, scopes } = await fetchGitHubUserProfile(accessToken);
    const updatedUser = await updateUserGitHubConnection({
      userId: user.id,
      githubProfile: ghProfile,
      accessToken,
      scopes,
      authType: "pat",
    });
    return res.json({
      message: `Connected GitHub account @${ghProfile.login}`,
      user: updatedUser,
      scopes,
    });
  } catch (err) {
    if (err instanceof GitHubPermissionError) {
      return res.status(401).json({ detail: err.message });
    }
    if (err.message.includes("cannot be empty")) {
      return res.status(400).json({ detail: err.message });
    }
    return res.status(500).json({ detail: `GitHub connection failed: ${err.message}` });
  }
});

router.post("/github/disconnect", async (req, res) => {
  let user;
  try {
    user = requireUserFromRequest(req);
  } catch (err) {
    return res.status(err.status || 401).json({ detail: err.detail || err.message });
  }

  try {
    const updatedUser = await clearUserGitHubConnection(user.id);
    return res.json({ message: "GitHub account disconnected", user: updatedUser });
  } catch (err) {
    return res.status(404).json({ detail: err.message });
  }
});

router.get("/github/repos", async (req, res) => {
  let user;
  try {
    user = requireUserFromRequest(req);
  } catch (err) {
    return res.status(err.status || 401).json({ detail: err.detail || err.message });
  }

  const token = await getUserGitHubToken(user.id);
  if (!token) {
    return res.status(400).json({
      detail:
        "GitHub account is not connected. Connect GitHub via OAuth or Personal Access Token first.",
    });
  }

  const visibility = String(req.query.visibility || "all");
  const profile = (await getUserPublicProfile(user.id)) || {};
  const indexedNames = new Set(listUserProjects(user));

  try {
    const repos = await listUserRepositories(token, visibility);
    const enriched = repos.map((repo) => {
      const suggested = sanitizeProjectName(repo.name || "");
      return {
        ...repo,
        suggested_project_name: suggested,
        already_indexed: indexedNames.has(suggested),
      };
    });
    const privateCount = enriched.filter((r) => r.private).length;
    return res.json({
      repos: enriched,
      total: enriched.length,
      private_count: privateCount,
      public_count: enriched.length - privateCount,
      github_username: profile.github_username || "",
    });
  } catch (err) {
    if (err instanceof GitHubPermissionError) {
      return res.status(401).json({ detail: err.message });
    }
    return res.status(502).json({ detail: `Failed to fetch GitHub repositories: ${err.message}` });
  }
});

export default router;
