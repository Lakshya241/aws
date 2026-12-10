import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  GitBranch,
  Globe,
  KeyRound,
  Lock,
  RefreshCw,
  Search,
  Star,
  Unlink,
} from "lucide-react";
import {
  connectGitHubToken,
  disconnectGitHub,
  getGitHubAuthUrl,
  getGitHubRepos,
  getGitHubStatus,
  ingestRepoWithProgress,
} from "../api";
import { useAuth } from "../context/AuthContext";

function GitHubIcon({ className = "w-5 h-5" }) {
  return (
    <svg className={`${className} fill-slate-900 flex-shrink-0`} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.11.78-.25.78-.55 0-.27-.01-.99-.02-1.95-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.29 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11.1 11.1 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.19 1.83 1.19 3.09 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.13 0 1.54-.01 2.78-.01 3.16 0 .31.21.67.79.55A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

export default function GitHubReposPanel({
  indexedProjects = [],
  oauthBanner = "",
  onSelectProject,
  onRepoIngested,
}) {
  const { token, updateUserProfile, refreshUser } = useAuth();
  const [ghStatus, setGhStatus] = useState(null);
  const [repos, setRepos] = useState([]);
  const [counts, setCounts] = useState({ total: 0, privateCount: 0, publicCount: 0 });
  const [isLoadingStatus, setIsLoadingStatus] = useState(true);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  const [visibilityFilter, setVisibilityFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [patInput, setPatInput] = useState("");
  const [isConnecting, setIsConnecting] = useState(false);
  const [analyzingRepoId, setAnalyzingRepoId] = useState(null);
  const [ingestPct, setIngestPct] = useState(0);
  const [statusMessage, setStatusMessage] = useState(oauthBanner ? { type: "info", text: oauthBanner } : null);

  const loadRepos = useCallback(async () => {
    setIsLoadingRepos(true);
    try {
      const data = await getGitHubRepos({ visibility: "all" });
      setRepos(data.repos || []);
      setCounts({
        total: data.total || 0,
        privateCount: data.private_count || 0,
        publicCount: data.public_count || 0,
      });
    } catch (err) {
      setStatusMessage({ type: "error", text: err.message || "Could not load GitHub repositories." });
    } finally {
      setIsLoadingRepos(false);
    }
  }, []);

  const loadStatusAndRepos = useCallback(async () => {
    setIsLoadingStatus(true);
    try {
      const status = await getGitHubStatus();
      setGhStatus(status);
      if (status?.connected) {
        await loadRepos();
      } else {
        setRepos([]);
        setCounts({ total: 0, privateCount: 0, publicCount: 0 });
      }
    } catch (err) {
      setStatusMessage({ type: "error", text: err.message || "Failed to load GitHub connection status." });
    } finally {
      setIsLoadingStatus(false);
    }
  }, [loadRepos]);

  useEffect(() => {
    loadStatusAndRepos();
  }, [loadStatusAndRepos]);

  const handleOAuthConnect = async () => {
    setStatusMessage(null);
    setIsConnecting(true);
    try {
      const data = await getGitHubAuthUrl({ mode: "connect", token });
      if (data?.authorize_url) {
        window.location.href = data.authorize_url;
      }
    } catch (err) {
      setStatusMessage({ type: "error", text: err.message || "GitHub OAuth failed." });
      setIsConnecting(false);
    }
  };

  const handlePatConnect = async (e) => {
    e.preventDefault();
    if (!patInput.trim()) return;
    setStatusMessage(null);
    setIsConnecting(true);
    try {
      const res = await connectGitHubToken(patInput.trim());
      if (res?.user) {
        updateUserProfile(res.user);
      } else {
        await refreshUser();
      }
      setPatInput("");
      setStatusMessage({
        type: "success",
        text: `${res.message || "GitHub connected!"} Fetching your public & private repositories...`,
      });
      await loadStatusAndRepos();
    } catch (err) {
      setStatusMessage({ type: "error", text: err.message || "Failed to verify GitHub token." });
    } finally {
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    setIsConnecting(true);
    setStatusMessage(null);
    try {
      const res = await disconnectGitHub();
      if (res?.user) {
        updateUserProfile(res.user);
      }
      setRepos([]);
      setCounts({ total: 0, privateCount: 0, publicCount: 0 });
      setGhStatus((prev) => (prev ? { ...prev, connected: false, github_username: "" } : prev));
      setStatusMessage({ type: "info", text: "GitHub account disconnected." });
    } catch (err) {
      setStatusMessage({ type: "error", text: err.message || "Failed to disconnect GitHub." });
    } finally {
      setIsConnecting(false);
    }
  };

  const handleAnalyzeRepo = async (repo) => {
    const targetProject = repo.suggested_project_name || repo.name;
    setAnalyzingRepoId(repo.id);
    setIngestPct(10);
    setStatusMessage({
      type: "info",
      text: `Downloading ${repo.full_name} (${repo.private ? "Private" : "Public"}) and indexing architecture...`,
    });
    try {
      await ingestRepoWithProgress({
        repo_url: repo.clone_url,
        project_name: targetProject,
        onProgress: (ev) => {
          if (typeof ev?.progress === "number") {
            setIngestPct(ev.progress);
          }
          if (ev?.message) {
            setStatusMessage({
              type: "info",
              text: `${repo.full_name}: ${ev.message}`,
            });
          }
        },
      });
      setIngestPct(100);
      setRepos((prev) =>
        prev.map((r) => (r.id === repo.id ? { ...r, already_indexed: true } : r))
      );
      setStatusMessage({
        type: "success",
        text: `Ingested ${repo.full_name}! Opening Architecture Overview...`,
      });
      if (onRepoIngested) {
        onRepoIngested(targetProject);
      }
    } catch (err) {
      setIngestPct(0);
      setStatusMessage({
        type: "error",
        text: err.message || `Failed to ingest ${repo.full_name}`,
      });
    } finally {
      setAnalyzingRepoId(null);
    }
  };

  const indexedSet = useMemo(() => new Set(indexedProjects), [indexedProjects]);

  const filteredRepos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return repos.filter((repo) => {
      if (visibilityFilter === "private" && !repo.private) return false;
      if (visibilityFilter === "public" && repo.private) return false;
      if (!q) return true;
      return (
        (repo.name || "").toLowerCase().includes(q) ||
        (repo.full_name || "").toLowerCase().includes(q) ||
        (repo.description || "").toLowerCase().includes(q) ||
        (repo.language || "").toLowerCase().includes(q)
      );
    });
  }, [repos, visibilityFilter, searchQuery]);

  return (
    <div className="space-y-6">
      {/* Header Card */}
      <div className="p-6 rounded-2xl bg-white/95 border border-indigo-200/80 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-sky-100 via-indigo-100 to-purple-100 border border-indigo-200 flex items-center justify-center">
              <GitHubIcon className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-slate-900">GitHub Repositories</h2>
              <p className="text-sm text-slate-600">
                Browse all public &amp; private GitHub repositories you can access and generate Architecture Overviews in one click.
              </p>
            </div>
          </div>

          {ghStatus?.connected && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={loadRepos}
                disabled={isLoadingRepos}
                className="px-3.5 py-2 rounded-xl bg-sky-50 hover:bg-sky-100 border border-indigo-200 text-xs font-semibold text-slate-900 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-indigo-700 ${isLoadingRepos ? "animate-spin" : ""}`} />
                <span>Sync Repos</span>
              </button>
              <button
                onClick={handleDisconnect}
                disabled={isConnecting}
                className="px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-xs font-semibold text-slate-900 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Unlink className="w-3.5 h-3.5 text-rose-700" />
                <span>Disconnect</span>
              </button>
            </div>
          )}
        </div>

        {statusMessage && (
          <div
            className={`mt-4 p-3.5 rounded-xl border text-xs font-medium space-y-2 ${
              statusMessage.type === "error"
                ? "bg-rose-50 border-rose-200 text-slate-900"
                : statusMessage.type === "success"
                ? "bg-emerald-50 border-emerald-200 text-slate-900"
                : "bg-sky-50 border-indigo-200 text-slate-900"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span>{statusMessage.text}</span>
              {analyzingRepoId !== null && (
                <span className="font-semibold text-indigo-700 tabular-nums">{ingestPct}%</span>
              )}
            </div>
            {analyzingRepoId !== null && (
              <div className="w-full h-1.5 rounded-full bg-indigo-100 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-sky-500 via-indigo-500 to-purple-500 transition-all duration-300"
                  style={{ width: `${Math.max(8, Math.min(100, ingestPct))}%` }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {isLoadingStatus ? (
        <div className="p-8 rounded-2xl bg-white/90 border border-indigo-200 text-center text-sm text-slate-600">
          Checking GitHub connection...
        </div>
      ) : !ghStatus?.connected ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Option 1: OAuth 2.0 Web Flow */}
          <div className="p-6 rounded-2xl bg-white/95 border border-indigo-200/80 shadow-sm flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 mb-3">
                <GitHubIcon className="w-5 h-5" />
                <h3 className="text-lg font-bold text-slate-900">1. Connect via GitHub OAuth</h3>
              </div>
              <p className="text-sm text-slate-600 mb-4 leading-relaxed">
                Authorize DevSense directly on GitHub to list and clone both public and private repositories automatically.
              </p>

              {!ghStatus?.oauth_configured && (
                <div className="p-3.5 mb-4 rounded-xl bg-amber-50/90 border border-amber-200 text-xs text-slate-800 space-y-1.5">
                  <div className="font-semibold text-slate-900">OAuth App Keys Not Added Yet</div>
                  <p>
                    Set <code className="px-1 bg-white rounded border border-amber-200">GITHUB_CLIENT_ID</code> and{" "}
                    <code className="px-1 bg-white rounded border border-amber-200">GITHUB_CLIENT_SECRET</code> in{" "}
                    <code className="px-1 bg-white rounded border border-amber-200">devsense-backend/.env</code> with callback URL:
                  </p>
                  <div className="font-mono text-[11px] px-2 py-1 rounded bg-white border border-amber-200 text-slate-900 break-all">
                    {ghStatus?.redirect_uri || "http://localhost:5000/auth/github/callback"}
                  </div>
                </div>
              )}
            </div>

            <button
              onClick={handleOAuthConnect}
              disabled={isConnecting}
              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 text-slate-900 font-semibold shadow-sm hover:shadow-md transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <GitHubIcon className="w-4 h-4" />
              <span>{isConnecting ? "Redirecting to GitHub..." : "Authorize with GitHub OAuth"}</span>
            </button>
          </div>

          {/* Option 2: Instant Personal Access Token */}
          <div className="p-6 rounded-2xl bg-white/95 border border-indigo-200/80 shadow-sm">
            <div className="flex items-center gap-2 mb-3">
              <KeyRound className="w-5 h-5 text-indigo-700" />
              <h3 className="text-lg font-bold text-slate-900">2. Instant Connect with GitHub Token</h3>
            </div>
            <p className="text-sm text-slate-600 mb-3 leading-relaxed">
              Works immediately without creating an OAuth app. Generate a GitHub token with{" "}
              <strong className="text-slate-900">repo</strong> access and paste it below — stored encrypted in your MongoDB user account.
            </p>

            <a
              href="https://github.com/settings/tokens/new?scopes=repo,read:user,user:email&description=DevSense+AI"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-700 hover:underline mb-4"
            >
              <span>Generate GitHub Token with repo + user scopes</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>

            <form onSubmit={handlePatConnect} className="space-y-3">
              <input
                type="password"
                required
                value={patInput}
                onChange={(e) => setPatInput(e.target.value)}
                placeholder="Paste GitHub token (ghp_... or github_pat_...)"
                className="w-full px-3.5 py-2.5 bg-sky-50/80 border border-indigo-200 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white"
              />
              <button
                type="submit"
                disabled={isConnecting || !patInput.trim()}
                className="w-full py-3 px-4 rounded-xl bg-emerald-100 hover:bg-emerald-200 border border-emerald-300 text-slate-900 font-semibold transition cursor-pointer disabled:opacity-50"
              >
                {isConnecting ? "Verifying Token..." : "Connect & Fetch All Repositories"}
              </button>
            </form>
          </div>
        </div>
      ) : (
        <>
          {/* Connected Profile + Stats + Filter Bar */}
          <div className="p-5 rounded-2xl bg-white/95 border border-indigo-200/80 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                {ghStatus.github_avatar ? (
                  <img
                    src={ghStatus.github_avatar}
                    alt={ghStatus.github_username}
                    className="w-10 h-10 rounded-full border border-indigo-200"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-indigo-100 border border-indigo-200 flex items-center justify-center">
                    <GitHubIcon className="w-5 h-5" />
                  </div>
                )}
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-900">@{ghStatus.github_username}</span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 border border-emerald-200 text-[11px] font-semibold text-slate-900">
                      Connected ({ghStatus.github_auth_type === "pat" ? "Token" : "OAuth"})
                    </span>
                  </div>
                  {ghStatus.github_scopes && (
                    <p className="text-xs text-slate-600">Scopes: {ghStatus.github_scopes}</p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                <span className="px-3 py-1.5 rounded-xl bg-sky-50 border border-sky-200 text-slate-900">
                  Total: {counts.total}
                </span>
                <span className="px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-slate-900">
                  Private: {counts.privateCount}
                </span>
                <span className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-slate-900">
                  Public: {counts.publicCount}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[240px]">
                <Search className="w-4 h-4 text-indigo-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search repositories by name, description, or language..."
                  className="w-full pl-10 pr-4 py-2 bg-sky-50/75 border border-indigo-200 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white"
                />
              </div>

              <div className="flex items-center gap-1.5">
                {[
                  { id: "all", label: `All (${counts.total})` },
                  { id: "private", label: `Private (${counts.privateCount})` },
                  { id: "public", label: `Public (${counts.publicCount})` },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setVisibilityFilter(tab.id)}
                    className={`px-3 py-2 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                      visibilityFilter === tab.id
                        ? "bg-indigo-100 border-indigo-300 text-slate-900"
                        : "bg-white border-indigo-100 text-slate-700 hover:bg-sky-50"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Repositories List */}
          {isLoadingRepos ? (
            <div className="p-8 rounded-2xl bg-white/90 border border-indigo-200 text-center text-sm text-slate-600">
              Loading your GitHub repositories...
            </div>
          ) : filteredRepos.length === 0 ? (
            <div className="p-8 rounded-2xl bg-white/90 border border-indigo-200 text-center text-sm text-slate-600">
              No repositories match your current filter.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredRepos.map((repo) => {
                const targetProject = repo.suggested_project_name || repo.name;
                const isIndexed = repo.already_indexed || indexedSet.has(targetProject);
                const isAnalyzing = analyzingRepoId === repo.id;

                return (
                  <div
                    key={repo.id}
                    className="p-5 rounded-2xl bg-white/95 border border-indigo-200/80 shadow-sm hover:shadow-md transition flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="min-w-0">
                          <a
                            href={repo.html_url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-bold text-slate-900 hover:text-indigo-700 truncate block"
                          >
                            {repo.full_name}
                          </a>
                          <span className="text-[11px] text-slate-500">
                            Branch: {repo.default_branch}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 flex-shrink-0">
                          {repo.private ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-100 border border-amber-200 text-[11px] font-semibold text-slate-900">
                              <Lock className="w-3 h-3 text-amber-700" />
                              Private
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-sky-100 border border-sky-200 text-[11px] font-semibold text-slate-900">
                              <Globe className="w-3 h-3 text-sky-700" />
                              Public
                            </span>
                          )}
                          {isIndexed && (
                            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-emerald-100 border border-emerald-200 text-[11px] font-semibold text-slate-900">
                              <CheckCircle2 className="w-3 h-3 text-emerald-700" />
                              Indexed
                            </span>
                          )}
                        </div>
                      </div>

                      <p className="text-xs text-slate-600 line-clamp-2 min-h-[2rem]">
                        {repo.description || "No repository description provided."}
                      </p>

                      <div className="flex flex-wrap items-center gap-3 mt-3 text-[11px] text-slate-600">
                        <span className="px-2 py-0.5 rounded bg-indigo-50 border border-indigo-100 text-slate-800 font-medium">
                          {repo.language || "Other"}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Star className="w-3 h-3 text-amber-500" />
                          {repo.stargazers_count}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <GitBranch className="w-3 h-3 text-indigo-600" />
                          {repo.forks_count}
                        </span>
                        {repo.updated_at && (
                          <span>Updated {new Date(repo.updated_at).toLocaleDateString()}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-indigo-100">
                      <button
                        onClick={() => handleAnalyzeRepo(repo)}
                        disabled={analyzingRepoId !== null}
                        className="flex-1 py-2 px-3 rounded-xl bg-gradient-to-r from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 text-xs font-semibold text-slate-900 hover:shadow-sm transition cursor-pointer disabled:opacity-50"
                      >
                        {isAnalyzing
                          ? "Cloning & Indexing..."
                          : isIndexed
                          ? "Re-Sync & View Architecture"
                          : "Analyze Architecture"}
                      </button>

                      {isIndexed && (
                        <button
                          onClick={() => onSelectProject && onSelectProject(targetProject)}
                          className="py-2 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-xs font-semibold text-slate-900 cursor-pointer"
                        >
                          Open Overview
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
