"""GitHub OAuth 2.0, token verification, and repository listing service."""
import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlencode

import requests

from app.config import PORT

GITHUB_API_BASE = "https://api.github.com"
GITHUB_OAUTH_BASE = "https://github.com/login/oauth"

_OAUTH_HANDOFF_LOCK = threading.Lock()
_OAUTH_HANDOFF_CODES: Dict[str, Dict] = {}


def _get_github_config() -> Dict[str, str]:
    """Read GitHub OAuth and frontend URL settings dynamically from environment."""
    port = int(os.getenv("PORT", str(PORT)))
    default_redirect = f"http://localhost:{port}/auth/github/callback"
    return {
        "client_id": os.getenv("GITHUB_CLIENT_ID", "").strip(),
        "client_secret": os.getenv("GITHUB_CLIENT_SECRET", "").strip(),
        "redirect_uri": (os.getenv("GITHUB_REDIRECT_URI", "").strip() or default_redirect),
        "frontend_url": (os.getenv("FRONTEND_URL", "").strip() or "http://localhost:5173").rstrip("/"),
        "state_secret": (os.getenv("JWT_SECRET") or "devsense-local-jwt-secret-change-me").strip(),
    }


def get_github_oauth_status() -> Dict:
    """Return safe GitHub OAuth configuration status without exposing secrets."""
    cfg = _get_github_config()
    return {
        "oauth_configured": bool(cfg["client_id"] and cfg["client_secret"]),
        "client_id_present": bool(cfg["client_id"]),
        "redirect_uri": cfg["redirect_uri"],
        "frontend_url": cfg["frontend_url"],
    }


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def create_oauth_state(mode: str = "signin", user_id: str = "") -> str:
    """Create an HMAC-signed, time-limited OAuth state parameter."""
    cfg = _get_github_config()
    payload = _b64url_encode(
        json.dumps(
            {
                "mode": mode,
                "user_id": user_id,
                "nonce": secrets.token_hex(8),
                "exp": int(time.time()) + 600,
            },
            separators=(",", ":"),
        ).encode("utf-8")
    )
    sig = _b64url_encode(
        hmac.new(cfg["state_secret"].encode("utf-8"), payload.encode("ascii"), hashlib.sha256).digest()
    )
    return f"{payload}.{sig}"


def verify_oauth_state(state: str) -> Optional[Dict]:
    """Validate an OAuth state token and return its mode/user_id claims if valid."""
    cfg = _get_github_config()
    try:
        payload_b64, sig_b64 = state.split(".", 1)
        expected = _b64url_encode(
            hmac.new(cfg["state_secret"].encode("utf-8"), payload_b64.encode("ascii"), hashlib.sha256).digest()
        )
        if not hmac.compare_digest(sig_b64, expected):
            return None
        claims = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        if int(claims.get("exp", 0)) < int(time.time()):
            return None
        return claims
    except Exception:
        return None


def issue_oauth_handoff(auth_payload: Dict) -> str:
    """Store a short-lived single-use OAuth login payload and return an exchange code."""
    now = time.time()
    code = secrets.token_urlsafe(24)
    with _OAUTH_HANDOFF_LOCK:
        expired = [k for k, v in _OAUTH_HANDOFF_CODES.items() if v["expires_at"] < now]
        for k in expired:
            _OAUTH_HANDOFF_CODES.pop(k, None)
        _OAUTH_HANDOFF_CODES[code] = {
            "payload": auth_payload,
            "expires_at": now + 120,
        }
    return code


def consume_oauth_handoff(oauth_code: str) -> Optional[Dict]:
    """Redeem and delete a single-use OAuth exchange code."""
    now = time.time()
    with _OAUTH_HANDOFF_LOCK:
        entry = _OAUTH_HANDOFF_CODES.pop(oauth_code, None)
    if not entry or entry["expires_at"] < now:
        return None
    return entry["payload"]


def build_github_authorize_url(mode: str = "signin", user_id: str = "") -> str:
    """Build GitHub OAuth authorize URL requesting full repo (public+private) & profile access."""
    cfg = _get_github_config()
    if not cfg["client_id"] or not cfg["client_secret"]:
        raise ValueError(
            "GitHub OAuth App credentials (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET) are not configured in .env. "
            "You can sign in with email/password and connect GitHub instantly via Personal Access Token in the Dashboard, "
            f"or create a GitHub OAuth App with callback URL: {cfg['redirect_uri']}"
        )

    state = create_oauth_state(mode=mode, user_id=user_id)
    query = urlencode(
        {
            "client_id": cfg["client_id"],
            "redirect_uri": cfg["redirect_uri"],
            "scope": "repo read:user user:email",
            "state": state,
        }
    )
    return f"{GITHUB_OAUTH_BASE}/authorize?{query}"


def exchange_oauth_code_for_token(code: str) -> Tuple[str, str]:
    """Exchange a GitHub OAuth authorization code for a user access token and scopes."""
    cfg = _get_github_config()
    if not cfg["client_id"] or not cfg["client_secret"]:
        raise ValueError("GitHub OAuth client credentials are not configured.")

    resp = requests.post(
        f"{GITHUB_OAUTH_BASE}/access_token",
        headers={"Accept": "application/json"},
        json={
            "client_id": cfg["client_id"],
            "client_secret": cfg["client_secret"],
            "code": code,
            "redirect_uri": cfg["redirect_uri"],
        },
        timeout=20,
    )
    resp.raise_for_status()
    data = resp.json()
    if data.get("error"):
        raise ValueError(data.get("error_description") or data["error"])

    token = (data.get("access_token") or "").strip()
    if not token:
        raise ValueError("GitHub OAuth did not return an access token.")
    return token, (data.get("scope") or "").strip()


def _github_headers(token: str) -> Dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "DevSense-AI-App",
    }


def fetch_github_user_profile(token: str) -> Tuple[Dict, str]:
    """Verify a GitHub access token and return normalized user profile + granted scopes."""
    clean_token = (token or "").strip()
    if not clean_token:
        raise ValueError("GitHub access token cannot be empty.")

    resp = requests.get(
        f"{GITHUB_API_BASE}/user",
        headers=_github_headers(clean_token),
        timeout=15,
    )
    if resp.status_code == 401:
        raise PermissionError("Invalid or expired GitHub token. Please check your token and try again.")
    if resp.status_code == 403:
        raise PermissionError("GitHub rejected the token permissions or rate-limited this request.")
    resp.raise_for_status()

    user_data = resp.json()
    scopes = resp.headers.get("X-OAuth-Scopes", "").strip()
    email = (user_data.get("email") or "").strip()

    if not email:
        try:
            emails_resp = requests.get(
                f"{GITHUB_API_BASE}/user/emails",
                headers=_github_headers(clean_token),
                timeout=10,
            )
            if emails_resp.status_code == 200:
                email_list = emails_resp.json()
                primary = next(
                    (e for e in email_list if e.get("primary") and e.get("verified")),
                    None,
                ) or next((e for e in email_list if e.get("verified")), None)
                if primary:
                    email = (primary.get("email") or "").strip()
        except Exception:
            pass

    profile = {
        "id": user_data.get("id"),
        "login": user_data.get("login", ""),
        "name": user_data.get("name") or user_data.get("login", ""),
        "avatar_url": user_data.get("avatar_url", ""),
        "email": email,
        "html_url": user_data.get("html_url", ""),
        "public_repos": user_data.get("public_repos", 0),
        "total_private_repos": user_data.get("total_private_repos", 0),
    }
    return profile, scopes


def list_user_repositories(
    token: str,
    visibility: str = "all",
    max_pages: int = 5,
) -> List[Dict]:
    """Fetch all repositories accessible to the authenticated user (public + private)."""
    clean_token = (token or "").strip()
    if not clean_token:
        raise PermissionError("GitHub account is not connected.")

    vis = visibility if visibility in {"all", "public", "private"} else "all"
    repos: List[Dict] = []

    for page in range(1, max_pages + 1):
        resp = requests.get(
            f"{GITHUB_API_BASE}/user/repos",
            headers=_github_headers(clean_token),
            params={
                "visibility": vis,
                "affiliation": "owner,collaborator,organization_member",
                "sort": "updated",
                "direction": "desc",
                "per_page": 100,
                "page": page,
            },
            timeout=20,
        )
        if resp.status_code == 401:
            raise PermissionError("GitHub token expired or revoked. Please reconnect your GitHub account.")
        if resp.status_code == 403:
            raise PermissionError("GitHub denied access to repositories. Ensure 'repo' scope is granted.")
        resp.raise_for_status()

        batch = resp.json()
        if not isinstance(batch, list) or not batch:
            break

        for repo in batch:
            owner_info = repo.get("owner") or {}
            repos.append(
                {
                    "id": repo.get("id"),
                    "name": repo.get("name", ""),
                    "full_name": repo.get("full_name", ""),
                    "owner": owner_info.get("login", ""),
                    "owner_avatar": owner_info.get("avatar_url", ""),
                    "private": bool(repo.get("private")),
                    "description": repo.get("description") or "",
                    "language": repo.get("language") or "Other",
                    "stargazers_count": repo.get("stargazers_count", 0),
                    "forks_count": repo.get("forks_count", 0),
                    "default_branch": repo.get("default_branch") or "main",
                    "clone_url": repo.get("clone_url", ""),
                    "html_url": repo.get("html_url", ""),
                    "updated_at": repo.get("updated_at", ""),
                }
            )

        if len(batch) < 100:
            break

    return repos
