import { useEffect, useState } from "react";
import { Check, Copy, Download, Share2, Upload, Webhook } from "lucide-react";
import {
  exportRlBrain,
  getCompanionConfig,
  importRlBrain,
  testGitHubWebhook,
} from "../api";

export default function CompanionAndWebhooksPanel({ projectName }) {
  const [config, setConfig] = useState(null);
  const [copiedKey, setCopiedKey] = useState("");
  const [webhookStatus, setWebhookStatus] = useState("");
  const [rlNotice, setRlNotice] = useState("");
  const [importJson, setImportJson] = useState("");

  useEffect(() => {
    let active = true;
    getCompanionConfig({ project_name: projectName })
      .then((res) => {
        if (active) setConfig(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectName]);

  const copyValue = async (key, val) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(""), 1800);
    } catch {
      // Ignore clipboard failure.
    }
  };

  const handleTestWebhook = async () => {
    setWebhookStatus("Sending simulated GitHub push event...");
    try {
      const res = await testGitHubWebhook({ project_name: projectName || "devsense-local" });
      setWebhookStatus(`${res.status?.toUpperCase()}: ${res.message}`);
    } catch (err) {
      setWebhookStatus(`Error: ${err.message}`);
    }
  };

  const handleExportBrain = async () => {
    try {
      const data = await exportRlBrain();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "devsense-team-rl-brain.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setRlNotice(`Exported ${data.corrections?.length || 0} learned team RL corrections.`);
    } catch (err) {
      setRlNotice(`Export failed: ${err.message}`);
    }
  };

  const handleImportBrain = async () => {
    try {
      const parsed = JSON.parse(importJson);
      const res = await importRlBrain(parsed);
      setRlNotice(`Merged ${res.imported_lessons || 0} team RL lessons cleanly!`);
      setImportJson("");
    } catch (err) {
      setRlNotice(`Import failed: ${err.message}`);
    }
  };

  return (
    <div className="space-y-5">
      {/* GitHub Webhook Sync */}
      <div className="p-5 rounded-2xl bg-sky-50/75 border border-indigo-200 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-slate-900 text-sm flex items-center gap-2">
            <Webhook className="w-4 h-4 text-indigo-700" />
            <span>GitHub Webhook Auto-Reindex</span>
          </h3>
          <button
            type="button"
            onClick={handleTestWebhook}
            className="px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50 border border-indigo-200 text-xs font-semibold text-slate-900 cursor-pointer"
          >
            Simulate Push Webhook
          </button>
        </div>
        <p className="text-xs text-slate-600">
          Configure this Payload URL in GitHub Repo Settings -&gt; Webhooks (`push` events) to invalidate Architecture cache and queue re-indexing automatically.
        </p>
        {config?.webhook_url && (
          <div className="flex items-center gap-2">
            <code className="flex-1 p-2.5 rounded-xl bg-white border border-indigo-100 text-xs text-slate-900 truncate">
              {config.webhook_url}
            </code>
            <button
              type="button"
              onClick={() => copyValue("webhook", config.webhook_url)}
              className="px-3 py-2 rounded-xl bg-white border border-indigo-200 text-xs font-semibold text-slate-900 inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedKey === "webhook" ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5 text-indigo-700" />}
              <span>{copiedKey === "webhook" ? "Copied" : "Copy"}</span>
            </button>
          </div>
        )}
        {webhookStatus && (
          <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-slate-900">
            {webhookStatus}
          </div>
        )}
      </div>

      {/* Shared Team RL Brain */}
      <div className="p-5 rounded-2xl bg-purple-50/75 border border-purple-200 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-slate-900 text-sm flex items-center gap-2">
            <Share2 className="w-4 h-4 text-purple-800" />
            <span>Shared Team RL Brain (Mistake Memory Sync)</span>
          </h3>
          <button
            type="button"
            onClick={handleExportBrain}
            className="px-3 py-1.5 rounded-xl bg-white hover:bg-purple-100 border border-purple-200 text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-purple-800" />
            <span>Export Team RL JSON</span>
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={importJson}
            onChange={(e) => setImportJson(e.target.value)}
            placeholder="Paste exported Team RL Brain JSON to merge..."
            className="flex-1 min-w-[220px] px-3 py-2 rounded-xl bg-white border border-purple-200 text-xs text-slate-900 focus:outline-none focus:border-purple-500"
          />
          <button
            type="button"
            onClick={handleImportBrain}
            disabled={!importJson.trim()}
            className="px-3.5 py-2 rounded-xl bg-purple-200 hover:bg-purple-300 border border-purple-300 text-xs font-bold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5 text-purple-900" />
            <span>Import &amp; Merge</span>
          </button>
        </div>
        {rlNotice && (
          <div className="p-2.5 rounded-xl bg-white border border-purple-200 text-xs text-slate-900">
            {rlNotice}
          </div>
        )}
      </div>

      {/* IDE & CLI Companion Config */}
      {config && (
        <div className="p-5 rounded-2xl bg-emerald-50/75 border border-emerald-200 space-y-3">
          <h3 className="font-bold text-slate-900 text-sm">
            VS Code Extension &amp; CLI Companion Bridge
          </h3>
          <pre className="p-3 rounded-xl bg-white border border-emerald-100 text-xs text-slate-800 overflow-x-auto">
            {JSON.stringify(config.vscode_settings_snippet, null, 2)}
          </pre>
          <div className="flex items-center gap-2">
            <code className="flex-1 p-2.5 rounded-xl bg-white border border-emerald-100 text-xs text-slate-900 truncate">
              {config.cli_command}
            </code>
            <button
              type="button"
              onClick={() => copyValue("cli", config.cli_command)}
              className="px-3 py-2 rounded-xl bg-white border border-emerald-200 text-xs font-semibold text-slate-900 inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedKey === "cli" ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5 text-emerald-700" />}
              <span>{copiedKey === "cli" ? "Copied" : "Copy cURL"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
