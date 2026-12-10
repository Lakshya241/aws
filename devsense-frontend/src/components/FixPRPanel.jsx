import { useState } from "react";
import { CheckCircle2, ExternalLink, GitPullRequest, Sparkles } from "lucide-react";
import { createGitHubFixPR, proposeBugFix } from "../api";
import { useAuth } from "../context/AuthContext";

export default function FixPRPanel({ projectName, errorText, geminiApiKey }) {
  const { user } = useAuth();
  const [targetFile, setTargetFile] = useState("");
  const [proposal, setProposal] = useState(null);
  const [loadingPatch, setLoadingPatch] = useState(false);
  const [repoTarget, setRepoTarget] = useState("");
  const [branchName, setBranchName] = useState("");
  const [patchedCode, setPatchedCode] = useState("");
  const [creatingPr, setCreatingPr] = useState(false);
  const [prResult, setPrResult] = useState(null);
  const [error, setError] = useState("");

  const handleGenerateFix = async () => {
    if (!projectName || !errorText?.trim()) {
      setError("Enter an error stack trace or bug description above first.");
      return;
    }
    setLoadingPatch(true);
    setError("");
    setPrResult(null);
    try {
      const res = await proposeBugFix({
        project_name: projectName,
        error_text: errorText,
        target_file: targetFile.trim(),
        gemini_api_key: geminiApiKey || undefined,
      });
      setProposal(res);
      setPatchedCode(res.patched_content || "");
      setRepoTarget((prev) => prev || res.repo_url || "");
      setBranchName((prev) => prev || `devsense/fix-${projectName.replace(/[^a-z0-9]/gi, "").toLowerCase()}`);
    } catch (err) {
      setError(err.message || "Could not generate fix proposal");
    } finally {
      setLoadingPatch(false);
    }
  };

  const handleOpenPR = async () => {
    if (!proposal) return;
    setCreatingPr(true);
    setError("");
    try {
      const res = await createGitHubFixPR({
        repo_url: repoTarget.trim(),
        target_file: proposal.target_file,
        patched_content: patchedCode,
        commit_message: proposal.commit_message,
        pr_title: proposal.pr_title,
        pr_body: proposal.pr_body,
        branch_name: branchName.trim(),
      });
      setPrResult(res);
    } catch (err) {
      setError(err.message || "Failed to open Pull Request");
    } finally {
      setCreatingPr(false);
    }
  };

  return (
    <div className="p-5 rounded-2xl bg-gradient-to-br from-sky-50/90 via-white to-indigo-50 border border-indigo-200 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
            <GitPullRequest className="w-5 h-5 text-indigo-700" />
            <span>1-Click Auto-Fix &amp; Open GitHub PR Agent</span>
          </h3>
          <p className="text-xs text-slate-600">
            Synthesizes a unified diff patch and commits a branch + Pull Request via your connected GitHub token
          </p>
        </div>

        <button
          type="button"
          onClick={handleGenerateFix}
          disabled={loadingPatch || !projectName}
          className="px-4 py-2 rounded-xl bg-gradient-to-r from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 text-xs font-bold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <Sparkles className="w-3.5 h-3.5 text-indigo-800" />
          <span>{loadingPatch ? "Generating Patch..." : "Generate Patch Diff"}</span>
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        <input
          type="text"
          value={targetFile}
          onChange={(e) => setTargetFile(e.target.value)}
          placeholder="Optional target file override (e.g., src/routes/auth.js)..."
          className="flex-1 min-w-[220px] px-3 py-2 rounded-xl bg-white border border-indigo-200 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
        />
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-slate-900">
          {error}
        </div>
      )}

      {proposal && (
        <div className="space-y-4 pt-2 border-t border-indigo-100">
          <div className="p-3.5 rounded-xl bg-white border border-indigo-100 text-xs space-y-1">
            <div className="font-bold text-slate-900">Target File: {proposal.target_file}</div>
            <div className="text-slate-700">{proposal.diagnosis}</div>
            <div className="text-indigo-800 font-medium">{proposal.explanation}</div>
          </div>

          <div>
            <div className="text-xs font-bold text-slate-700 mb-1.5">Proposed Diff Preview</div>
            <pre className="p-3.5 rounded-xl bg-white border border-indigo-200 text-[11px] font-mono text-slate-900 overflow-x-auto max-h-48">
              {proposal.unified_diff || "No diff changes generated yet."}
            </pre>
          </div>

          <div>
            <div className="text-xs font-bold text-slate-700 mb-1.5">Editable Patched File Content</div>
            <textarea
              rows={6}
              value={patchedCode}
              onChange={(e) => setPatchedCode(e.target.value)}
              className="w-full p-3 rounded-xl bg-white border border-indigo-200 text-[11px] font-mono text-slate-900 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <input
              type="text"
              value={repoTarget}
              onChange={(e) => setRepoTarget(e.target.value)}
              placeholder="GitHub repo (owner/repo or https://github.com/...)"
              className="px-3 py-2 rounded-xl bg-white border border-indigo-200 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
            />
            <input
              type="text"
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              placeholder="Branch name (e.g., devsense/fix-issue)"
              className="px-3 py-2 rounded-xl bg-white border border-indigo-200 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <button
            type="button"
            onClick={handleOpenPR}
            disabled={creatingPr || !user?.github_connected || !repoTarget.trim()}
            className="w-full py-2.5 rounded-xl bg-emerald-100 hover:bg-emerald-200 border border-emerald-300 text-xs font-bold text-slate-900 inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <GitPullRequest className="w-4 h-4 text-emerald-800" />
            <span>
              {!user?.github_connected
                ? "Connect GitHub in Dashboard First to Open PR"
                : creatingPr
                ? "Pushing Branch & Opening PR..."
                : "Create Branch & Open GitHub Pull Request"}
            </span>
          </button>

          {prResult && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-300 text-xs text-slate-900 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                <span>
                  Opened PR #{prResult.pr_number} on branch <strong>{prResult.branch}</strong>!
                </span>
              </div>
              <a
                href={prResult.pr_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-bold text-indigo-700 hover:underline"
              >
                <span>View on GitHub</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
