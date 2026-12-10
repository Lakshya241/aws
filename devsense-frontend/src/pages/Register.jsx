import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { User, Mail, Lock, ArrowRight, Database } from "lucide-react";
import Navbar from "../components/Navbar";
import { getGitHubAuthUrl } from "../api";
import { useAuth } from "../context/AuthContext";

function GitHubMark() {
  return (
    <svg className="w-4 h-4 fill-slate-900 flex-shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.11.78-.25.78-.55 0-.27-.01-.99-.02-1.95-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.29 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11.1 11.1 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.19 1.83 1.19 3.09 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.13 0 1.54-.01 2.78-.01 3.16 0 .31.21.67.79.55A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

export default function Register() {
  const navigate = useNavigate();
  const { register, authStatus } = useAuth();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [githubLoading, setGithubLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setSubmitting(true);
    try {
      await register({ name, email, password });
      navigate("/app");
    } catch (err) {
      setError(err?.response?.data?.detail || err.message || "Registration failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handleGitHubSignUp = async () => {
    setError("");
    setGithubLoading(true);
    try {
      const data = await getGitHubAuthUrl({ mode: "signin" });
      if (data?.authorize_url) {
        window.location.href = data.authorize_url;
      }
    } catch (err) {
      setError(err?.response?.data?.detail || err.message || "GitHub OAuth is not configured yet.");
      setGithubLoading(false);
    }
  };

  return (
    <main className="min-h-screen bg-gradient-to-br from-indigo-50 via-white to-emerald-50 text-slate-900">
      <Navbar />

      <div className="min-h-screen flex items-center justify-center px-6 pt-24 pb-12">
        <div className="w-full max-w-md rounded-2xl bg-white/90 border border-indigo-200 shadow-lg p-8">
          <h1 className="text-3xl font-bold text-slate-900 mb-2">Join DevSense AI</h1>
          <p className="text-slate-600 text-sm mb-6">
            Create an account to fetch all your GitHub repos (public &amp; private) and explore code architecture.
          </p>

          {authStatus && (
            <div
              className={`mb-5 p-3 rounded-xl border text-xs flex items-center gap-2 ${
                authStatus.mongo_configured
                  ? "bg-emerald-50 border-emerald-200 text-slate-800"
                  : "bg-amber-50 border-amber-200 text-slate-800"
              }`}
            >
              <Database className="w-4 h-4 text-indigo-600 flex-shrink-0" />
              <span>
                {authStatus.mongo_configured
                  ? `MongoDB Auth Active (${authStatus.db_name}.${authStatus.collection})`
                  : "Using local fallback auth until MongoDB URI is configured in .env"}
              </span>
            </div>
          )}

          {error && (
            <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-slate-900 text-sm">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={handleGitHubSignUp}
            disabled={githubLoading || submitting}
            className="w-full py-2.5 mb-5 rounded-xl bg-sky-50 hover:bg-indigo-50 border border-indigo-200 text-slate-900 text-sm font-semibold shadow-sm transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            <GitHubMark />
            <span>{githubLoading ? "Connecting to GitHub..." : "Continue with GitHub"}</span>
          </button>

          <div className="relative flex items-center justify-center mb-5">
            <div className="border-t border-indigo-100 flex-1" />
            <span className="px-3 bg-white text-xs text-slate-500 whitespace-nowrap flex-shrink-0">or create with email</span>
            <div className="border-t border-indigo-100 flex-1" />
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label className="block text-sm font-medium text-slate-800 mb-1">Full Name</label>
              <div className="relative">
                <User className="w-4 h-4 text-indigo-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  minLength={2}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Lakshay Sharma"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-sky-50/70 border border-indigo-200 text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-800 mb-1">Email Address</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-indigo-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-sky-50/70 border border-indigo-200 text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-800 mb-1">Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-indigo-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-sky-50/70 border border-indigo-200 text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-800 mb-1">Confirm Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-indigo-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-sky-50/70 border border-indigo-200 text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white transition"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || githubLoading}
              className="w-full mt-2 py-3 rounded-xl bg-gradient-to-r from-sky-200 via-indigo-200 to-emerald-200 border border-indigo-300 text-slate-900 font-semibold shadow-sm hover:shadow-md transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <span>{submitting ? "Creating Account..." : "Register & Enter Dashboard"}</span>
              <ArrowRight className="w-4 h-4 text-indigo-700" />
            </button>
          </form>

          <div className="mt-6 text-center text-sm text-slate-600">
            Already have an account?{" "}
            <Link to="/login" className="text-indigo-700 font-semibold hover:underline">
              Sign in here
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
