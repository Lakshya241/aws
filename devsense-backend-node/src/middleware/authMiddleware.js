import { decodeAccessToken } from "../services/authMongo.js";

export class HttpError extends Error {
  constructor(status, detail) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

export function optionalUserFromRequest(req) {
  const authHeader = String(req.headers.authorization || "");
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  return decodeAccessToken(token);
}

export function requireUserFromRequest(req) {
  const authHeader = String(req.headers.authorization || "");
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    throw new HttpError(401, "Missing Bearer token");
  }
  const user = optionalUserFromRequest(req);
  if (!user) {
    throw new HttpError(401, "Invalid or expired token");
  }
  return user;
}
