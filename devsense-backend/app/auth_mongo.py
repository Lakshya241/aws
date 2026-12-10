"""MongoDB (URI or Atlas Data API) + bcrypt + HS256 JWT + encrypted GitHub auth module."""
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import os
import uuid
from typing import Dict, Optional, Tuple
from urllib.parse import urlparse

import bcrypt
from cryptography.fernet import Fernet, InvalidToken
import requests

from app.config import AUTH_DIR

LOCAL_USERS_FILE = AUTH_DIR / "users.json"


def _get_auth_config() -> Dict[str, str]:
    """Read MongoDB and JWT configuration dynamically from environment variables."""
    raw_uri = (os.getenv("MONGO_URI") or os.getenv("MONGODB_URI") or "").strip()
    raw_api_key = (os.getenv("MONGO_API_KEY") or os.getenv("MONGO_DATA_API_KEY") or "").strip()
    data_api_url = (os.getenv("MONGO_DATA_API_URL") or "").strip()

    # Support users pasting a mongodb:// or mongodb+srv:// connection string into MONGO_API_KEY.
    if not raw_uri and raw_api_key.startswith(("mongodb://", "mongodb+srv://")):
        raw_uri = raw_api_key

    uri_db = ""
    if raw_uri:
        uri_path = urlparse(raw_uri).path.lstrip("/").split("?")[0]
        if uri_path:
            uri_db = uri_path

    return {
        "mongo_uri": raw_uri,
        "mongo_api_key": raw_api_key,
        "data_api_url": data_api_url,
        "data_source": (os.getenv("MONGO_DATA_SOURCE") or "Cluster0").strip(),
        "db_name": (os.getenv("MONGO_DB_NAME") or uri_db or "devsense").strip(),
        "collection": (os.getenv("MONGO_USERS_COLLECTION") or "users").strip(),
        "jwt_secret": (os.getenv("JWT_SECRET") or "devsense-local-jwt-secret-change-me").strip(),
        "jwt_expire_hours": int(os.getenv("JWT_EXPIRE_HOURS") or "72"),
        "allow_fallback": os.getenv("ALLOW_LOCAL_AUTH_FALLBACK", "true").lower() == "true",
    }


def _get_fernet() -> Fernet:
    """Derive a deterministic Fernet cipher from JWT_SECRET to protect stored tokens at rest."""
    secret = _get_auth_config()["jwt_secret"].encode("utf-8")
    key = base64.urlsafe_b64encode(hashlib.sha256(secret).digest())
    return Fernet(key)


def encrypt_secret(plaintext: str) -> str:
    """Encrypt a sensitive access token before persisting it to MongoDB or local auth store."""
    if not plaintext:
        return ""
    return _get_fernet().encrypt(plaintext.encode("utf-8")).decode("ascii")


def decrypt_secret(ciphertext: str) -> str:
    """Decrypt a stored access token; returns empty string if missing or invalid."""
    if not ciphertext:
        return ""
    try:
        return _get_fernet().decrypt(ciphertext.encode("ascii")).decode("utf-8")
    except (InvalidToken, Exception):
        return ""


def get_auth_backend_status() -> Dict:
    """Return active auth storage mode without exposing secrets."""
    cfg = _get_auth_config()
    if cfg["mongo_uri"]:
        mode = "mongodb_uri"
        configured = True
    elif cfg["mongo_api_key"] and cfg["data_api_url"]:
        mode = "mongodb_data_api"
        configured = True
    else:
        mode = "local_dev_fallback"
        configured = False

    return {
        "mongo_configured": configured,
        "mode": mode,
        "db_name": cfg["db_name"],
        "collection": cfg["collection"],
        "fallback_enabled": cfg["allow_fallback"],
    }


def _hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def _verify_password(password: str, hashed: str) -> bool:
    if not hashed:
        return False
    try:
        return bcrypt.checkpw(password.encode("utf-8"), hashed.encode("utf-8"))
    except Exception:
        return False


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def _serialize_public_user(user_doc: Dict) -> Dict:
    """Extract safe non-sensitive user profile fields for API responses and JWT metadata."""
    return {
        "id": str(user_doc.get("id") or user_doc.get("_id") or ""),
        "name": user_doc.get("name", ""),
        "email": user_doc.get("email", ""),
        "github_connected": bool(user_doc.get("github_token_enc")),
        "github_username": user_doc.get("github_username", ""),
        "github_avatar": user_doc.get("github_avatar", ""),
        "github_scopes": user_doc.get("github_scopes", ""),
        "github_auth_type": user_doc.get("github_auth_type", ""),
    }


def create_access_token(user: Dict) -> str:
    """Generate a signed HS256 JWT token for an authenticated user."""
    cfg = _get_auth_config()
    now_ts = int(datetime.now(timezone.utc).timestamp())
    exp_ts = int((datetime.now(timezone.utc) + timedelta(hours=cfg["jwt_expire_hours"])).timestamp())
    header = _b64url_encode(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8"))
    payload = _b64url_encode(
        json.dumps(
            {
                "sub": user["id"],
                "email": user["email"],
                "name": user["name"],
                "iat": now_ts,
                "exp": exp_ts,
            },
            separators=(",", ":"),
        ).encode("utf-8")
    )
    signing_input = f"{header}.{payload}".encode("ascii")
    signature = _b64url_encode(
        hmac.new(cfg["jwt_secret"].encode("utf-8"), signing_input, hashlib.sha256).digest()
    )
    return f"{header}.{payload}.{signature}"


def decode_access_token(token: str) -> Optional[Dict]:
    """Verify and decode an HS256 JWT token, returning user claims or None."""
    cfg = _get_auth_config()
    try:
        parts = token.split(".")
        if len(parts) != 3:
            return None
        header_b64, payload_b64, sig_b64 = parts
        signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
        expected_sig = _b64url_encode(
            hmac.new(cfg["jwt_secret"].encode("utf-8"), signing_input, hashlib.sha256).digest()
        )
        if not hmac.compare_digest(sig_b64, expected_sig):
            return None
        claims = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        if int(claims.get("exp", 0)) < int(datetime.now(timezone.utc).timestamp()):
            return None
        return {
            "id": claims["sub"],
            "email": claims["email"],
            "name": claims["name"],
        }
    except Exception:
        return None


def _open_mongo_collection(cfg: Dict):
    """Open a MongoClient + target collection with short connect/selection timeouts."""
    from pymongo import MongoClient

    client = MongoClient(
        cfg["mongo_uri"],
        serverSelectionTimeoutMS=4000,
        connectTimeoutMS=4000,
        socketTimeoutMS=5000,
    )
    db = client[cfg["db_name"]]
    col = db[cfg["collection"]]
    col.create_index("email", unique=True)
    return client, col


def _is_mongo_network_error(exc: Exception) -> bool:
    """Return True when exc represents an unreachable MongoDB / timed-out Atlas topology."""
    from pymongo.errors import ConnectionFailure, NetworkTimeout, ServerSelectionTimeoutError

    return isinstance(exc, (ServerSelectionTimeoutError, NetworkTimeout, ConnectionFailure))


def _offline_error_message() -> str:
    return (
        "MongoDB Atlas is unreachable from this network (TCP port 27017 timed out). "
        "Check MongoDB Atlas Network Access IP whitelist (add your current IP or 0.0.0.0/0) "
        "or switch off any firewall/VPN blocking port 27017."
    )


def _data_api_request(cfg: Dict, action: str, body: Dict) -> Dict:
    base = cfg["data_api_url"].rstrip("/")
    url = f"{base}/action/{action}"
    headers = {
        "Content-Type": "application/json",
        "api-key": cfg["mongo_api_key"],
    }
    payload = {
        "dataSource": cfg["data_source"],
        "database": cfg["db_name"],
        "collection": cfg["collection"],
        **body,
    }
    resp = requests.post(url, headers=headers, json=payload, timeout=15)
    resp.raise_for_status()
    return resp.json()


def _load_local_users() -> list:
    AUTH_DIR.mkdir(parents=True, exist_ok=True)
    if LOCAL_USERS_FILE.exists():
        try:
            return json.loads(LOCAL_USERS_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return []


def _save_local_users(users: list):
    AUTH_DIR.mkdir(parents=True, exist_ok=True)
    LOCAL_USERS_FILE.write_text(json.dumps(users, indent=2), encoding="utf-8")


def _find_user_by_filter(filter_query: Dict) -> Tuple[Optional[Dict], str]:
    """Locate a single user record across MongoDB URI, Atlas Data API, or local fallback."""
    cfg = _get_auth_config()
    used_offline_fallback = False

    if cfg["mongo_uri"]:
        client = None
        try:
            client, col = _open_mongo_collection(cfg)
            doc = col.find_one(filter_query)
            if doc:
                doc["id"] = str(doc.get("id") or doc.get("_id"))
            return doc, "mongodb_uri"
        except Exception as exc:
            if not _is_mongo_network_error(exc):
                raise
            if not cfg["allow_fallback"]:
                raise RuntimeError(_offline_error_message())
            print(f"Warning: MongoDB Atlas unreachable during lookup ({type(exc).__name__}); checking local fallback.")
            used_offline_fallback = True
        finally:
            if client is not None:
                client.close()

    if cfg["mongo_api_key"] and cfg["data_api_url"]:
        res = _data_api_request(cfg, "findOne", {"filter": filter_query})
        doc = res.get("document")
        if doc:
            doc["id"] = str(doc.get("id") or doc.get("_id"))
        return doc, "mongodb_data_api"

    if not cfg["allow_fallback"]:
        raise RuntimeError(
            "MongoDB credentials not configured. Set MONGO_URI or MONGO_API_KEY + MONGO_DATA_API_URL in .env."
        )

    mode = "local_dev_fallback_offline" if used_offline_fallback else "local_dev_fallback"
    for user in _load_local_users():
        if all(user.get(k) == v for k, v in filter_query.items()):
            return user, mode
    return None, mode


def _find_user_by_email(email: str) -> Tuple[Optional[Dict], str]:
    return _find_user_by_filter({"email": email.strip().lower()})


def _insert_user(user_doc: Dict) -> str:
    cfg = _get_auth_config()
    used_offline_fallback = False

    if cfg["mongo_uri"]:
        client = None
        try:
            client, col = _open_mongo_collection(cfg)
            col.insert_one(dict(user_doc))
            return "mongodb_uri"
        except Exception as exc:
            if not _is_mongo_network_error(exc):
                raise
            if not cfg["allow_fallback"]:
                raise RuntimeError(_offline_error_message())
            print(f"Warning: MongoDB Atlas unreachable during register ({type(exc).__name__}); saving to local fallback.")
            used_offline_fallback = True
        finally:
            if client is not None:
                client.close()

    if cfg["mongo_api_key"] and cfg["data_api_url"]:
        _data_api_request(cfg, "insertOne", {"document": user_doc})
        return "mongodb_data_api"

    if not cfg["allow_fallback"]:
        raise RuntimeError(
            "MongoDB credentials not configured. Set MONGO_URI or MONGO_API_KEY + MONGO_DATA_API_URL in .env."
        )

    users = _load_local_users()
    users.append(user_doc)
    _save_local_users(users)
    return "local_dev_fallback_offline" if used_offline_fallback else "local_dev_fallback"


def _update_user_fields(user_id: str, updates: Dict) -> Optional[Dict]:
    """Update fields on an existing user document and return the updated record."""
    cfg = _get_auth_config()

    if cfg["mongo_uri"]:
        client = None
        try:
            client, col = _open_mongo_collection(cfg)
            col.update_one({"id": user_id}, {"$set": updates})
            doc = col.find_one({"id": user_id})
            if doc:
                doc["id"] = str(doc.get("id") or doc.get("_id"))
            return doc
        except Exception as exc:
            if not _is_mongo_network_error(exc):
                raise
            if not cfg["allow_fallback"]:
                raise RuntimeError(_offline_error_message())
            print(f"Warning: MongoDB Atlas unreachable during update ({type(exc).__name__}); updating local fallback.")
        finally:
            if client is not None:
                client.close()

    if cfg["mongo_api_key"] and cfg["data_api_url"]:
        _data_api_request(
            cfg,
            "updateOne",
            {"filter": {"id": user_id}, "update": {"$set": updates}},
        )
        doc, _ = _find_user_by_filter({"id": user_id})
        return doc

    if not cfg["allow_fallback"]:
        raise RuntimeError(
            "MongoDB credentials not configured. Set MONGO_URI or MONGO_API_KEY + MONGO_DATA_API_URL in .env."
        )

    users = _load_local_users()
    updated_doc = None
    for user in users:
        if user.get("id") == user_id:
            user.update(updates)
            updated_doc = user
            break
    if updated_doc is not None:
        _save_local_users(users)
    return updated_doc


def register_user(name: str, email: str, password: str) -> Dict:
    """Register a new user in MongoDB (or dev fallback) and return JWT + profile."""
    clean_name = name.strip()
    clean_email = email.strip().lower()
    if len(clean_name) < 2:
        raise ValueError("Name must be at least 2 characters.")
    if "@" not in clean_email or "." not in clean_email:
        raise ValueError("Please provide a valid email address.")
    if len(password) < 6:
        raise ValueError("Password must be at least 6 characters.")

    existing, _ = _find_user_by_email(clean_email)
    if existing:
        raise ValueError("An account with this email already exists.")

    user_id = str(uuid.uuid4())
    user_doc = {
        "id": user_id,
        "name": clean_name,
        "email": clean_email,
        "password_hash": _hash_password(password),
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    backend_mode = _insert_user(user_doc)
    public_user = _serialize_public_user(user_doc)
    token = create_access_token(public_user)

    return {
        "message": "Registration successful",
        "token": token,
        "user": public_user,
        "auth_backend": backend_mode,
    }


def login_user(email: str, password: str) -> Dict:
    """Verify user credentials against MongoDB (or dev fallback) and return JWT + profile."""
    clean_email = email.strip().lower()
    if not clean_email or not password:
        raise ValueError("Email and password are required.")

    user_doc, backend_mode = _find_user_by_email(clean_email)
    if not user_doc:
        if backend_mode == "local_dev_fallback_offline":
            raise ValueError(
                f"{_offline_error_message()} Also, no offline fallback account exists for {clean_email} yet — "
                "whitelist your IP in MongoDB Atlas or create a local account on Register."
            )
        raise ValueError("Invalid email or password.")
    if not _verify_password(password, user_doc.get("password_hash", "")):
        raise ValueError("Invalid email or password.")

    public_user = _serialize_public_user(user_doc)
    token = create_access_token(public_user)
    return {
        "message": "Login successful",
        "token": token,
        "user": public_user,
        "auth_backend": backend_mode,
    }


def get_user_public_profile(user_id: str) -> Optional[Dict]:
    """Return latest safe user profile including GitHub connection metadata."""
    if not user_id:
        return None
    doc, _ = _find_user_by_filter({"id": user_id})
    return _serialize_public_user(doc) if doc else None


def get_user_github_token(user_id: str) -> Optional[str]:
    """Return decrypted GitHub access token for an authenticated DevSense user."""
    if not user_id:
        return None
    doc, _ = _find_user_by_filter({"id": user_id})
    if not doc:
        return None
    token = decrypt_secret(doc.get("github_token_enc", ""))
    return token or None


def update_user_github_connection(
    user_id: str,
    github_profile: Dict,
    access_token: str,
    scopes: str = "",
    auth_type: str = "oauth",
) -> Dict:
    """Persist encrypted GitHub token and public GitHub metadata onto a user account."""
    updates = {
        "github_id": github_profile.get("id"),
        "github_username": github_profile.get("login", ""),
        "github_avatar": github_profile.get("avatar_url", ""),
        "github_scopes": scopes,
        "github_auth_type": auth_type,
        "github_token_enc": encrypt_secret(access_token),
        "github_connected_at": datetime.now(timezone.utc).isoformat(),
    }
    doc = _update_user_fields(user_id, updates)
    if not doc:
        raise ValueError("Authenticated user account was not found.")
    return _serialize_public_user(doc)


def clear_user_github_connection(user_id: str) -> Dict:
    """Disconnect GitHub and wipe the encrypted token from user storage."""
    updates = {
        "github_id": None,
        "github_username": "",
        "github_avatar": "",
        "github_scopes": "",
        "github_auth_type": "",
        "github_token_enc": "",
    }
    doc = _update_user_fields(user_id, updates)
    if not doc:
        raise ValueError("Authenticated user account was not found.")
    return _serialize_public_user(doc)


def login_or_register_github_user(
    github_profile: Dict,
    access_token: str,
    scopes: str = "",
    auth_type: str = "oauth",
) -> Dict:
    """Sign in or auto-register a DevSense account via GitHub OAuth profile."""
    gh_id = github_profile.get("id")
    login_name = (github_profile.get("login") or "github-user").strip()
    display_name = (github_profile.get("name") or login_name).strip()
    email = (github_profile.get("email") or "").strip().lower()
    if not email:
        email = f"{login_name.lower()}_{gh_id}@users.noreply.github.com"

    user_doc = None
    backend_mode = get_auth_backend_status()["mode"]

    if gh_id is not None:
        user_doc, backend_mode = _find_user_by_filter({"github_id": gh_id})
    if not user_doc:
        user_doc, backend_mode = _find_user_by_email(email)

    github_updates = {
        "github_id": gh_id,
        "github_username": login_name,
        "github_avatar": github_profile.get("avatar_url", ""),
        "github_scopes": scopes,
        "github_auth_type": auth_type,
        "github_token_enc": encrypt_secret(access_token),
        "github_connected_at": datetime.now(timezone.utc).isoformat(),
    }

    if user_doc:
        updated_doc = _update_user_fields(user_doc["id"], github_updates)
        public_user = _serialize_public_user(updated_doc or {**user_doc, **github_updates})
    else:
        user_id = str(uuid.uuid4())
        new_doc = {
            "id": user_id,
            "name": display_name,
            "email": email,
            "password_hash": "",
            "auth_provider": "github",
            "created_at": datetime.now(timezone.utc).isoformat(),
            **github_updates,
        }
        backend_mode = _insert_user(new_doc)
        public_user = _serialize_public_user(new_doc)

    token = create_access_token(public_user)
    return {
        "message": "GitHub login successful",
        "token": token,
        "user": public_user,
        "auth_backend": backend_mode,
    }
