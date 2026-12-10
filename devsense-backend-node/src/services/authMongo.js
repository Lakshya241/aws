import crypto from "node:crypto";
import dns from "node:dns";
import { Resolver as DnsResolver } from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { MongoClient } from "mongodb";
import { paths } from "../config.js";

let cachedMongoClient = null;
let cachedMongoUri = "";
let cachedIndexEnsured = false;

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

function b64UrlEncodePadded(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
}

export function getAuthConfig() {
  let rawUri = String(process.env.MONGO_URI || process.env.MONGODB_URI || "").trim();
  const rawApiKey = String(
    process.env.MONGO_API_KEY || process.env.MONGO_DATA_API_KEY || ""
  ).trim();
  const dataApiUrl = String(process.env.MONGO_DATA_API_URL || "").trim();

  if (
    !rawUri &&
    (rawApiKey.startsWith("mongodb://") || rawApiKey.startsWith("mongodb+srv://"))
  ) {
    rawUri = rawApiKey;
  }

  let uriDb = "";
  if (rawUri) {
    try {
      const parsed = new URL(rawUri);
      const cleanPath = parsed.pathname.replace(/^\/+/, "").split("?")[0];
      if (cleanPath) uriDb = cleanPath;
    } catch {
      // Malformed URL falls back cleanly.
    }
  }

  return {
    mongoUri: rawUri,
    mongoApiKey: rawApiKey,
    dataApiUrl,
    dataSource: String(process.env.MONGO_DATA_SOURCE || "Cluster0").trim(),
    dbName: String(process.env.MONGO_DB_NAME || uriDb || "devsense").trim(),
    collection: String(process.env.MONGO_USERS_COLLECTION || "users").trim(),
    jwtSecret: String(
      process.env.JWT_SECRET || "devsense-local-jwt-secret-change-me"
    ).trim(),
    jwtExpireHours: Number.parseInt(process.env.JWT_EXPIRE_HOURS || "72", 10) || 72,
    allowFallback:
      String(process.env.ALLOW_LOCAL_AUTH_FALLBACK || "true").toLowerCase() === "true",
  };
}

function deriveFernetKeys(jwtSecret) {
  const keyBytes = crypto.createHash("sha256").update(jwtSecret, "utf8").digest();
  return {
    signingKey: keyBytes.subarray(0, 16),
    encryptionKey: keyBytes.subarray(16, 32),
  };
}

/**
 * Standard cryptography.fernet compatible symmetric encryption using AES-128-CBC + HMAC-SHA256.
 */
export function encryptSecret(plaintext) {
  if (!plaintext) return "";
  const cfg = getAuthConfig();
  const { signingKey, encryptionKey } = deriveFernetKeys(cfg.jwtSecret);

  const version = Buffer.from([0x80]);
  const tsBuf = Buffer.alloc(8);
  tsBuf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)));
  const iv = crypto.randomBytes(16);

  const cipher = crypto.createCipheriv("aes-128-cbc", encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);

  const basic = Buffer.concat([version, tsBuf, iv, ciphertext]);
  const hmacDigest = crypto.createHmac("sha256", signingKey).update(basic).digest();
  return b64UrlEncodePadded(Buffer.concat([basic, hmacDigest]));
}

export function decryptSecret(token) {
  if (!token) return "";
  try {
    const cfg = getAuthConfig();
    const { signingKey, encryptionKey } = deriveFernetKeys(cfg.jwtSecret);
    const data = b64UrlDecode(token);
    if (data.length < 1 + 8 + 16 + 32 || data[0] !== 0x80) {
      return "";
    }

    const macStart = data.length - 32;
    const payload = data.subarray(0, macStart);
    const givenHmac = data.subarray(macStart);
    const expectedHmac = crypto.createHmac("sha256", signingKey).update(payload).digest();
    if (!crypto.timingSafeEqual(givenHmac, expectedHmac)) {
      return "";
    }

    const iv = payload.subarray(9, 25);
    const ciphertext = payload.subarray(25);
    const decipher = crypto.createDecipheriv("aes-128-cbc", encryptionKey, iv);
    const plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plainBuf.toString("utf8");
  } catch {
    return "";
  }
}

export function getAuthBackendStatus() {
  const cfg = getAuthConfig();
  let mode = "local_dev_fallback";
  let configured = false;
  if (cfg.mongoUri) {
    mode = "mongodb_uri";
    configured = true;
  } else if (cfg.mongoApiKey && cfg.dataApiUrl) {
    mode = "mongodb_data_api";
    configured = true;
  }
  return {
    mongo_configured: configured,
    mode,
    db_name: cfg.dbName,
    collection: cfg.collection,
    fallback_enabled: cfg.allowFallback,
  };
}

export function serializePublicUser(userDoc) {
  return {
    id: String(userDoc.id || userDoc._id || ""),
    name: userDoc.name || "",
    email: userDoc.email || "",
    github_connected: Boolean(userDoc.github_token_enc),
    github_username: userDoc.github_username || "",
    github_avatar: userDoc.github_avatar || "",
    github_scopes: userDoc.github_scopes || "",
    github_auth_type: userDoc.github_auth_type || "",
  };
}

export function createAccessToken(user) {
  const cfg = getAuthConfig();
  const nowTs = Math.floor(Date.now() / 1000);
  const expTs = nowTs + cfg.jwtExpireHours * 3600;
  const header = b64UrlEncode(Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64UrlEncode(
    Buffer.from(
      JSON.stringify({
        sub: user.id,
        email: user.email,
        name: user.name,
        iat: nowTs,
        exp: expTs,
      })
    )
  );
  const signingInput = `${header}.${payload}`;
  const sig = b64UrlEncode(
    crypto.createHmac("sha256", cfg.jwtSecret).update(signingInput, "ascii").digest()
  );
  return `${signingInput}.${sig}`;
}

export function decodeAccessToken(token) {
  const cfg = getAuthConfig();
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = b64UrlEncode(
      crypto.createHmac("sha256", cfg.jwtSecret).update(signingInput, "ascii").digest()
    );
    const a = Buffer.from(sigB64, "ascii");
    const b = Buffer.from(expectedSig, "ascii");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
    const claims = JSON.parse(b64UrlDecode(payloadB64).toString("utf8"));
    if (Number(claims.exp || 0) < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return {
      id: claims.sub,
      email: claims.email,
      name: claims.name,
    };
  } catch {
    return null;
  }
}

function getLocalUsersFile() {
  return path.join(paths.authDir, "users.json");
}

function loadLocalUsers() {
  fs.mkdirSync(paths.authDir, { recursive: true });
  const filePath = getLocalUsersFile();
  if (fs.existsSync(filePath)) {
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
      return [];
    }
  }
  return [];
}

function saveLocalUsers(users) {
  fs.mkdirSync(paths.authDir, { recursive: true });
  fs.writeFileSync(getLocalUsersFile(), JSON.stringify(users, null, 2), "utf8");
}

export function isMongoNetworkError(err) {
  const msg = String(err?.message || "").toLowerCase();
  const name = String(err?.name || "");
  const code = String(err?.code || "").toUpperCase();
  const syscall = String(err?.syscall || "").toLowerCase();
  return (
    name.includes("ServerSelectionError") ||
    name.includes("MongoNetwork") ||
    name.includes("MongoServerSelection") ||
    [
      "ETIMEOUT",
      "ETIMEDOUT",
      "ECONNREFUSED",
      "ECONNRESET",
      "ENOTFOUND",
      "EAI_AGAIN",
      "ENODATA",
      "ESERVFAIL",
      "EREFUSED",
    ].includes(code) ||
    syscall.includes("querysrv") ||
    syscall.includes("querytxt") ||
    msg.includes("querysrv") ||
    msg.includes("querytxt") ||
    msg.includes("etimeout") ||
    msg.includes("etimedout") ||
    msg.includes("timed out") ||
    msg.includes("timeout") ||
    msg.includes("econnrefused") ||
    msg.includes("econnreset") ||
    msg.includes("enotfound") ||
    msg.includes("eai_again") ||
    msg.includes("replicasetnoprimary") ||
    msg.includes("ssl") ||
    msg.includes("tls")
  );
}

function offlineErrorMessage() {
  return (
    "MongoDB Atlas is unreachable from this network (DNS SRV / TCP port 27017 timed out). " +
    "Switch DNS to 8.8.8.8 / 1.1.1.1, whitelist your IP (or 0.0.0.0/0) in MongoDB Atlas Network Access, " +
    "or use local fallback auth."
  );
}

async function ensureSrvReachable(mongoUri) {
  if (!mongoUri.startsWith("mongodb+srv://")) return;
  let host = "";
  try {
    host = new URL(mongoUri).hostname;
  } catch {
    return;
  }
  if (!host) return;

  const srvName = `_mongodb._tcp.${host}`;
  const sysResolver = new DnsResolver({ timeout: 2000, tries: 1 });
  try {
    await sysResolver.resolveSrv(srvName);
    return;
  } catch (sysErr) {
    const pubResolver = new DnsResolver({ timeout: 2000, tries: 1 });
    pubResolver.setServers(["8.8.8.8", "1.1.1.1", "8.8.4.4"]);
    try {
      await pubResolver.resolveSrv(srvName);
      try {
        dns.setServers(["8.8.8.8", "1.1.1.1", "8.8.4.4"]);
      } catch {
        // Ignore if environment forbids updating default resolvers.
      }
      return;
    } catch {
      throw sysErr;
    }
  }
}

async function getConnectedMongoClient(mongoUri) {
  if (cachedMongoClient && cachedMongoUri === mongoUri) {
    return cachedMongoClient;
  }
  if (cachedMongoClient) {
    await cachedMongoClient.close().catch(() => {});
    cachedMongoClient = null;
    cachedMongoUri = "";
    cachedIndexEnsured = false;
  }

  await ensureSrvReachable(mongoUri);

  const client = new MongoClient(mongoUri, {
    serverSelectionTimeoutMS: 4500,
    connectTimeoutMS: 4500,
    socketTimeoutMS: 5000,
  });

  try {
    await client.connect();
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  }

  cachedMongoClient = client;
  cachedMongoUri = mongoUri;
  cachedIndexEnsured = false;
  return cachedMongoClient;
}

async function withMongoCollection(cfg, fn) {
  const client = await getConnectedMongoClient(cfg.mongoUri);
  try {
    const col = client.db(cfg.dbName).collection(cfg.collection);
    if (!cachedIndexEnsured) {
      await col.createIndex({ email: 1 }, { unique: true });
      cachedIndexEnsured = true;
    }
    return await fn(col);
  } catch (err) {
    if (isMongoNetworkError(err) && cachedMongoClient) {
      await cachedMongoClient.close().catch(() => {});
      cachedMongoClient = null;
      cachedMongoUri = "";
      cachedIndexEnsured = false;
    }
    throw err;
  }
}

async function dataApiRequest(cfg, action, body) {
  const base = cfg.dataApiUrl.replace(/\/+$/, "");
  const resp = await fetch(`${base}/action/${action}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "api-key": cfg.mongoApiKey,
    },
    body: JSON.stringify({
      dataSource: cfg.dataSource,
      database: cfg.dbName,
      collection: cfg.collection,
      ...body,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) {
    throw new Error(`MongoDB Data API failed (${resp.status})`);
  }
  return resp.json();
}

async function findUserByFilter(filterQuery) {
  const cfg = getAuthConfig();
  let usedOfflineFallback = false;

  if (cfg.mongoUri) {
    try {
      const doc = await withMongoCollection(cfg, (col) => col.findOne(filterQuery));
      if (doc) doc.id = String(doc.id || doc._id);
      return { doc, mode: "mongodb_uri" };
    } catch (err) {
      if (!isMongoNetworkError(err)) throw err;
      if (!cfg.allowFallback) throw new Error(offlineErrorMessage());
      usedOfflineFallback = true;
    }
  }

  if (cfg.mongoApiKey && cfg.dataApiUrl) {
    const res = await dataApiRequest(cfg, "findOne", { filter: filterQuery });
    const doc = res.document || null;
    if (doc) doc.id = String(doc.id || doc._id);
    return { doc, mode: "mongodb_data_api" };
  }

  if (!cfg.allowFallback) {
    throw new Error(
      "MongoDB credentials not configured. Set MONGO_URI or MONGO_API_KEY + MONGO_DATA_API_URL in .env."
    );
  }

  const mode = usedOfflineFallback ? "local_dev_fallback_offline" : "local_dev_fallback";
  const users = loadLocalUsers();
  const matched =
    users.find((u) => Object.entries(filterQuery).every(([k, v]) => u[k] === v)) || null;
  return { doc: matched, mode };
}

async function insertUser(userDoc) {
  const cfg = getAuthConfig();
  let usedOfflineFallback = false;

  if (cfg.mongoUri) {
    try {
      await withMongoCollection(cfg, (col) => col.insertOne({ ...userDoc }));
      return "mongodb_uri";
    } catch (err) {
      if (!isMongoNetworkError(err)) throw err;
      if (!cfg.allowFallback) throw new Error(offlineErrorMessage());
      usedOfflineFallback = true;
    }
  }

  if (cfg.mongoApiKey && cfg.dataApiUrl) {
    await dataApiRequest(cfg, "insertOne", { document: userDoc });
    return "mongodb_data_api";
  }

  if (!cfg.allowFallback) {
    throw new Error(
      "MongoDB credentials not configured. Set MONGO_URI or MONGO_API_KEY + MONGO_DATA_API_URL in .env."
    );
  }

  const users = loadLocalUsers();
  users.push(userDoc);
  saveLocalUsers(users);
  return usedOfflineFallback ? "local_dev_fallback_offline" : "local_dev_fallback";
}

async function updateUserFields(userId, updates) {
  const cfg = getAuthConfig();

  if (cfg.mongoUri) {
    try {
      const doc = await withMongoCollection(cfg, async (col) => {
        await col.updateOne({ id: userId }, { $set: updates });
        return col.findOne({ id: userId });
      });
      if (doc) doc.id = String(doc.id || doc._id);
      return doc;
    } catch (err) {
      if (!isMongoNetworkError(err)) throw err;
      if (!cfg.allowFallback) throw new Error(offlineErrorMessage());
    }
  }

  if (cfg.mongoApiKey && cfg.dataApiUrl) {
    await dataApiRequest(cfg, "updateOne", {
      filter: { id: userId },
      update: { $set: updates },
    });
    const { doc } = await findUserByFilter({ id: userId });
    return doc;
  }

  if (!cfg.allowFallback) {
    throw new Error(
      "MongoDB credentials not configured. Set MONGO_URI or MONGO_API_KEY + MONGO_DATA_API_URL in .env."
    );
  }

  const users = loadLocalUsers();
  let updated = null;
  for (const user of users) {
    if (user.id === userId) {
      Object.assign(user, updates);
      updated = user;
      break;
    }
  }
  if (updated) {
    saveLocalUsers(users);
  }
  return updated;
}

export class AuthValidationError extends Error {}

export async function registerUser(name, email, password) {
  const cleanName = String(name || "").trim();
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanPassword = String(password || "");

  if (cleanName.length < 2) {
    throw new AuthValidationError("Name must be at least 2 characters.");
  }
  if (!cleanEmail.includes("@") || !cleanEmail.includes(".")) {
    throw new AuthValidationError("Please provide a valid email address.");
  }
  if (cleanPassword.length < 6) {
    throw new AuthValidationError("Password must be at least 6 characters.");
  }

  const { doc: existing } = await findUserByFilter({ email: cleanEmail });
  if (existing) {
    throw new AuthValidationError("An account with this email already exists.");
  }

  const passwordHash = await bcrypt.hash(cleanPassword, 10);
  const userDoc = {
    id: crypto.randomUUID(),
    name: cleanName,
    email: cleanEmail,
    password_hash: passwordHash,
    created_at: new Date().toISOString(),
  };

  const authBackend = await insertUser(userDoc);
  const publicUser = serializePublicUser(userDoc);
  const token = createAccessToken(publicUser);

  return {
    message: "Registration successful",
    token,
    user: publicUser,
    auth_backend: authBackend,
  };
}

export async function loginUser(email, password) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanPassword = String(password || "");
  if (!cleanEmail || !cleanPassword) {
    throw new AuthValidationError("Email and password are required.");
  }

  const { doc: userDoc, mode } = await findUserByFilter({ email: cleanEmail });
  if (!userDoc) {
    if (mode === "local_dev_fallback_offline") {
      throw new AuthValidationError(
        `${offlineErrorMessage()} Also, no offline fallback account exists for ${cleanEmail} yet — whitelist your IP in MongoDB Atlas or create a local account on Register.`
      );
    }
    throw new AuthValidationError("Invalid email or password.");
  }

  const ok = userDoc.password_hash
    ? await bcrypt.compare(cleanPassword, userDoc.password_hash)
    : false;
  if (!ok) {
    throw new AuthValidationError("Invalid email or password.");
  }

  const publicUser = serializePublicUser(userDoc);
  const token = createAccessToken(publicUser);
  return {
    message: "Login successful",
    token,
    user: publicUser,
    auth_backend: mode,
  };
}

export async function getUserPublicProfile(userId) {
  if (!userId) return null;
  const { doc } = await findUserByFilter({ id: userId });
  return doc ? serializePublicUser(doc) : null;
}

export async function getUserGitHubToken(userId) {
  if (!userId) return null;
  const { doc } = await findUserByFilter({ id: userId });
  if (!doc) return null;
  const decrypted = decryptSecret(doc.github_token_enc || "");
  return decrypted || null;
}

export async function updateUserGitHubConnection({
  userId,
  githubProfile,
  accessToken,
  scopes = "",
  authType = "oauth",
}) {
  const updates = {
    github_id: githubProfile.id ?? null,
    github_username: githubProfile.login || "",
    github_avatar: githubProfile.avatar_url || "",
    github_scopes: scopes,
    github_auth_type: authType,
    github_token_enc: encryptSecret(accessToken),
    github_connected_at: new Date().toISOString(),
  };
  const doc = await updateUserFields(userId, updates);
  if (!doc) {
    throw new Error("Authenticated user account was not found.");
  }
  return serializePublicUser(doc);
}

export async function clearUserGitHubConnection(userId) {
  const updates = {
    github_id: null,
    github_username: "",
    github_avatar: "",
    github_scopes: "",
    github_auth_type: "",
    github_token_enc: "",
  };
  const doc = await updateUserFields(userId, updates);
  if (!doc) {
    throw new Error("Authenticated user account was not found.");
  }
  return serializePublicUser(doc);
}

export async function loginOrRegisterGitHubUser({
  githubProfile,
  accessToken,
  scopes = "",
  authType = "oauth",
}) {
  const ghId = githubProfile.id ?? null;
  const loginName = String(githubProfile.login || "github-user").trim();
  const displayName = String(githubProfile.name || loginName).trim();
  let email = String(githubProfile.email || "").trim().toLowerCase();
  if (!email) {
    email = `${loginName.toLowerCase()}_${ghId}@users.noreply.github.com`;
  }

  let foundDoc = null;
  let backendMode = getAuthBackendStatus().mode;

  if (ghId !== null) {
    const byId = await findUserByFilter({ github_id: ghId });
    foundDoc = byId.doc;
    backendMode = byId.mode;
  }
  if (!foundDoc) {
    const byEmail = await findUserByFilter({ email });
    foundDoc = byEmail.doc;
    backendMode = byEmail.mode;
  }

  const githubUpdates = {
    github_id: ghId,
    github_username: loginName,
    github_avatar: githubProfile.avatar_url || "",
    github_scopes: scopes,
    github_auth_type: authType,
    github_token_enc: encryptSecret(accessToken),
    github_connected_at: new Date().toISOString(),
  };

  let publicUser;
  if (foundDoc) {
    const updatedDoc = await updateUserFields(foundDoc.id, githubUpdates);
    publicUser = serializePublicUser(updatedDoc || { ...foundDoc, ...githubUpdates });
  } else {
    const newDoc = {
      id: crypto.randomUUID(),
      name: displayName,
      email,
      password_hash: "",
      auth_provider: "github",
      created_at: new Date().toISOString(),
      ...githubUpdates,
    };
    backendMode = await insertUser(newDoc);
    publicUser = serializePublicUser(newDoc);
  }

  const token = createAccessToken(publicUser);
  return {
    message: "GitHub login successful",
    token,
    user: publicUser,
    auth_backend: backendMode,
  };
}
