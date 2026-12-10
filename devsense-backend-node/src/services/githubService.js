import crypto from "node:crypto";
import { getConfig } from "../config.js";

const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_OAUTH_BASE = "https://github.com/login/oauth";

const oauthHandoffCodes = new Map();

function b64UrlEncode(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function b64UrlDecode(str) {
  let clean = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  while (clean.length % 4 !== 0) {
    clean += "=";
  }
  return Buffer.from(clean, "base64");
}

export function getGitHubConfig() {
  const cfg = getConfig();
  const defaultRedirect = `http://localhost:${cfg.port}/auth/github/callback`;
  return {
    clientId: String(process.env.GITHUB_CLIENT_ID || "").trim(),
    clientSecret: String(process.env.GITHUB_CLIENT_SECRET || "").trim(),
    redirectUri: String(process.env.GITHUB_REDIRECT_URI || "").trim() || defaultRedirect,
    frontendUrl: String(process.env.FRONTEND_URL || cfg.frontendUrl || "http://localhost:5173")
      .trim()
      .replace(/\/+$/, ""),
    stateSecret: String(
      process.env.JWT_SECRET || "devsense-local-jwt-secret-change-me"
    ).trim(),
  };
}

export function getGitHubOAuthStatus() {
  const cfg = getGitHubConfig();
  return {
    oauth_configured: Boolean(cfg.clientId && cfg.clientSecret),
    client_id_present: Boolean(cfg.clientId),
    redirect_uri: cfg.redirectUri,
    frontend_url: cfg.frontendUrl,
  };
}

export function createOAuthState(mode = "signin", userId = "") {
  const cfg = getGitHubConfig();
  const payload = b64UrlEncode(
    Buffer.from(
      JSON.stringify({
        mode,
        user_id: userId,
        nonce: crypto.randomBytes(8).toString("hex"),
        exp: Math.floor(Date.now() / 1000) + 600,
      })
    )
  );
  const sig = b64UrlEncode(
    crypto.createHmac("sha256", cfg.stateSecret).update(payload, "ascii").digest()
  );
  return `${payload}.${sig}`;
}

export function verifyOAuthState(state) {
  const cfg = getGitHubConfig();
  try {
    const [payloadB64, sigB64] = String(state || "").split(".", 2);
    if (!payloadB64 || !sigB64) return null;
    const expected = b64UrlEncode(
      crypto.createHmac("sha256", cfg.stateSecret).update(payloadB64, "ascii").digest()
    );
    const a = Buffer.from(sigB64, "ascii");
    const b = Buffer.from(expected, "ascii");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const claims = JSON.parse(b64UrlDecode(payloadB64).toString("utf8"));
    if (Number(claims.exp || 0) < Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

export function issueOAuthHandoff(authPayload) {
  const now = Date.now();
  for (const [key, entry] of oauthHandoffCodes.entries()) {
    if (entry.expiresAt < now) {
      oauthHandoffCodes.delete(key);
    }
  }
  const code = b64UrlEncode(crypto.randomBytes(24));
  oauthHandoffCodes.set(code, {
    payload: authPayload,
    expiresAt: now + 120 * 1000,
  });
  return code;
}

export function consumeOAuthHandoff(oauthCode) {
  const entry = oauthHandoffCodes.get(oauthCode);
  oauthHandoffCodes.delete(oauthCode);
  if (!entry || entry.expiresAt < Date.now()) {
    return null;
  }
  return entry.payload;
}

export function buildGitHubAuthorizeUrl({ mode = "signin", userId = "" } = {}) {
  const cfg = getGitHubConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error(
      "GitHub OAuth App credentials (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET) are not configured in .env. " +
        "You can sign in with email/password and connect GitHub instantly via Personal Access Token in the Dashboard, " +
        `or create a GitHub OAuth App with callback URL: ${cfg.redirectUri}`
    );
  }
  const state = createOAuthState(mode, userId);
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: "repo read:user user:email",
    state,
  });
  return `${GITHUB_OAUTH_BASE}/authorize?${params.toString()}`;
}

export async function exchangeOAuthCodeForToken(code) {
  const cfg = getGitHubConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error("GitHub OAuth client credentials are not configured.");
  }

  const resp = await fetch(`${GITHUB_OAUTH_BASE}/access_token`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: cfg.redirectUri,
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!resp.ok) {
    throw new Error(`GitHub OAuth token exchange failed (${resp.status})`);
  }
  const data = await resp.json();
  if (data.error) {
    throw new Error(data.error_description || data.error);
  }
  const token = String(data.access_token || "").trim();
  if (!token) {
    throw new Error("GitHub OAuth did not return an access token.");
  }
  return { token, scope: String(data.scope || "").trim() };
}

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "DevSense-AI-App",
  };
}

export class GitHubPermissionError extends Error {}

export async function fetchGitHubUserProfile(token) {
  const cleanToken = String(token || "").trim();
  if (!cleanToken) {
    throw new Error("GitHub access token cannot be empty.");
  }

  const resp = await fetch(`${GITHUB_API_BASE}/user`, {
    headers: githubHeaders(cleanToken),
    signal: AbortSignal.timeout(15000),
  });
  if (resp.status === 401) {
    throw new GitHubPermissionError(
      "Invalid or expired GitHub token. Please check your token and try again."
    );
  }
  if (resp.status === 403) {
    throw new GitHubPermissionError(
      "GitHub rejected the token permissions or rate-limited this request."
    );
  }
  if (!resp.ok) {
    throw new Error(`GitHub API error (${resp.status})`);
  }

  const userData = await resp.json();
  const scopes = String(resp.headers.get("x-oauth-scopes") || "").trim();
  let email = String(userData.email || "").trim();

  if (!email) {
    try {
      const emailResp = await fetch(`${GITHUB_API_BASE}/user/emails`, {
        headers: githubHeaders(cleanToken),
        signal: AbortSignal.timeout(10000),
      });
      if (emailResp.ok) {
        const list = await emailResp.json();
        const primary =
          list.find((e) => e.primary && e.verified) || list.find((e) => e.verified);
        if (primary?.email) {
          email = String(primary.email).trim();
        }
      }
    } catch {
      // Optional private email lookup.
    }
  }

  return {
    profile: {
      id: userData.id,
      login: userData.login || "",
      name: userData.name || userData.login || "",
      avatar_url: userData.avatar_url || "",
      email,
      html_url: userData.html_url || "",
      public_repos: userData.public_repos || 0,
      total_private_repos: userData.total_private_repos || 0,
    },
    scopes,
  };
}

export async function listUserRepositories(token, visibility = "all", maxPages = 5) {
  const cleanToken = String(token || "").trim();
  if (!cleanToken) {
    throw new GitHubPermissionError("GitHub account is not connected.");
  }
  const vis = ["all", "public", "private"].includes(visibility) ? visibility : "all";
  const repos = [];

  for (let page = 1; page <= maxPages; page++) {
    const params = new URLSearchParams({
      visibility: vis,
      affiliation: "owner,collaborator,organization_member",
      sort: "updated",
      direction: "desc",
      per_page: "100",
      page: String(page),
    });

    const resp = await fetch(`${GITHUB_API_BASE}/user/repos?${params.toString()}`, {
      headers: githubHeaders(cleanToken),
      signal: AbortSignal.timeout(20000),
    });
    if (resp.status === 401) {
      throw new GitHubPermissionError(
        "GitHub token expired or revoked. Please reconnect your GitHub account."
      );
    }
    if (resp.status === 403) {
      throw new GitHubPermissionError(
        "GitHub denied access to repositories. Ensure 'repo' scope is granted."
      );
    }
    if (!resp.ok) {
      throw new Error(`GitHub repo fetch error (${resp.status})`);
    }

    const batch = await resp.json();
    if (!Array.isArray(batch) || batch.length === 0) break;

    for (const repo of batch) {
      const ownerInfo = repo.owner || {};
      repos.push({
        id: repo.id,
        name: repo.name || "",
        full_name: repo.full_name || "",
        owner: ownerInfo.login || "",
        owner_avatar: ownerInfo.avatar_url || "",
        private: Boolean(repo.private),
        description: repo.description || "",
        language: repo.language || "Other",
        stargazers_count: repo.stargazers_count || 0,
        forks_count: repo.forks_count || 0,
        default_branch: repo.default_branch || "main",
        clone_url: repo.clone_url || "",
        html_url: repo.html_url || "",
        updated_at: repo.updated_at || "",
      });
    }

    if (batch.length < 100) break;
  }

  return repos;
}
