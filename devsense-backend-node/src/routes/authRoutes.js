import { Router } from "express";
import { HttpError, requireUserFromRequest } from "../middleware/authMiddleware.js";
import {
  AuthValidationError,
  getAuthBackendStatus,
  getUserPublicProfile,
  loginUser,
  registerUser,
} from "../services/authMongo.js";

const router = Router();

router.get("/auth/status", (_req, res) => {
  res.json(getAuthBackendStatus());
});

router.post("/auth/register", async (req, res, next) => {
  try {
    const { name = "", email = "", password = "" } = req.body || {};
    const result = await registerUser(name, email, password);
    res.json(result);
  } catch (err) {
    if (err instanceof AuthValidationError) {
      return res.status(400).json({ detail: err.message });
    }
    return next(new HttpError(500, `Auth error: ${err.message}`));
  }
});

router.post("/auth/login", async (req, res, next) => {
  try {
    const { email = "", password = "" } = req.body || {};
    const result = await loginUser(email, password);
    res.json(result);
  } catch (err) {
    if (err instanceof AuthValidationError) {
      return res.status(401).json({ detail: err.message });
    }
    return next(new HttpError(500, `Auth error: ${err.message}`));
  }
});

router.get("/auth/me", async (req, res, next) => {
  try {
    const user = requireUserFromRequest(req);
    const profile = await getUserPublicProfile(user.id);
    res.json({ user: profile || user });
  } catch (err) {
    next(err);
  }
});

export default router;
