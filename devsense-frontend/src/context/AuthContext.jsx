import { createContext, useCallback, useContext, useEffect, useState } from "react";
import {
  exchangeGitHubOAuthCode,
  getAuthStatus,
  getCurrentUser,
  loginUser,
  registerUser,
} from "../api";

const AuthContext = createContext(null);

const TOKEN_KEY = "devsense_auth_token";
const USER_KEY = "devsense_auth_user";

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY) || "");
  const [user, setUser] = useState(() => {
    try {
      const saved = localStorage.getItem(USER_KEY);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [authLoading, setAuthLoading] = useState(true);
  const [authStatus, setAuthStatus] = useState(null);

  const persistSession = useCallback((newToken, newUser) => {
    setToken(newToken);
    setUser(newUser);
    localStorage.setItem(TOKEN_KEY, newToken);
    localStorage.setItem(USER_KEY, JSON.stringify(newUser));
  }, []);

  const refreshUser = useCallback(async () => {
    const activeToken = localStorage.getItem(TOKEN_KEY) || token;
    if (!activeToken) return null;
    const res = await getCurrentUser(activeToken);
    if (res?.user) {
      setUser(res.user);
      localStorage.setItem(USER_KEY, JSON.stringify(res.user));
      return res.user;
    }
    return null;
  }, [token]);

  useEffect(() => {
    let active = true;

    async function hydrateAuth() {
      try {
        const status = await getAuthStatus();
        if (active) setAuthStatus(status);
      } catch {
        // Backend offline; keep local state until reachable.
      }

      if (token) {
        try {
          const res = await getCurrentUser(token);
          if (active && res?.user) {
            setUser(res.user);
            localStorage.setItem(USER_KEY, JSON.stringify(res.user));
          }
        } catch {
          if (active) {
            setToken("");
            setUser(null);
            localStorage.removeItem(TOKEN_KEY);
            localStorage.removeItem(USER_KEY);
          }
        }
      }
      if (active) setAuthLoading(false);
    }

    hydrateAuth();
    return () => {
      active = false;
    };
  }, [token]);

  const login = async ({ email, password }) => {
    const data = await loginUser({ email, password });
    persistSession(data.token, data.user);
    return data;
  };

  const register = async ({ name, email, password }) => {
    const data = await registerUser({ name, email, password });
    persistSession(data.token, data.user);
    return data;
  };

  const completeOAuthLogin = useCallback(
    async (oauthCode) => {
      const data = await exchangeGitHubOAuthCode(oauthCode);
      persistSession(data.token, data.user);
      return data;
    },
    [persistSession]
  );

  const updateUserProfile = useCallback((updatedUser) => {
    if (!updatedUser) return;
    setUser(updatedUser);
    localStorage.setItem(USER_KEY, JSON.stringify(updatedUser));
  }, []);

  const logout = () => {
    setToken("");
    setUser(null);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem("devsense_active_project");
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: Boolean(token && user),
        authLoading,
        authStatus,
        login,
        register,
        completeOAuthLogin,
        refreshUser,
        updateUserProfile,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
