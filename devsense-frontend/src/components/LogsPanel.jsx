import { useState, useEffect } from "react";
import { getLogs } from "../api";

export default function LogsPanel({ projectName }) {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!projectName) {
      setLogs([]);
      return;
    }

    setLogs([]);
    const fetchLogs = async () => {
      setLoading(true);
      try {
        const data = await getLogs({ project_name: projectName, limit: 50 });
        setLogs(data.logs || []);
      } catch (error) {
        console.error("Error fetching logs:", error);
        setLogs([]);
      } finally {
        setLoading(false);
      }
    };

    fetchLogs();
    const interval = setInterval(fetchLogs, 10000);
    return () => clearInterval(interval);
  }, [projectName]);

  const getActionIcon = (action) => {
    switch (action) {
      case "ingestion_started":
      case "local_ml_training_started":
        return "📥";
      case "ingestion_completed":
      case "local_ml_training_completed":
        return "✅";
      case "ingestion_failed":
      case "local_ml_training_failed":
        return "❌";
      case "query_submitted":
        return "💬";
      case "query_completed":
        return "✓";
      case "rl_feedback_recorded":
        return "🧠";
      default:
        return "📝";
    }
  };

  const getActionColor = (action) => {
    if (action.includes("failed")) return "text-rose-700";
    if (action.includes("completed") || action.includes("rl_feedback")) return "text-emerald-700";
    if (action.includes("started")) return "text-sky-700";
    return "text-slate-800";
  };

  const formatTime = (timestamp) => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString();
  };

  return (
    <div className="bg-white/85 border border-indigo-200/80 rounded-2xl p-6 h-96 overflow-hidden flex flex-col shadow-sm">
      <div className="flex justify-between items-center mb-4">
        <h3 className="text-xl font-semibold text-slate-900">
          {projectName ? `Activity Logs — ${projectName}` : "Activity Logs"}
        </h3>
        {loading && (
          <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-indigo-600"></div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto space-y-2">
        {logs.length === 0 ? (
          <div className="text-center text-slate-600 py-8">
            No activity logs yet
          </div>
        ) : (
          logs.map((log, index) => (
            <div
              key={index}
              className="bg-sky-50/75 border border-indigo-100 rounded-xl p-3 hover:bg-indigo-50/80 transition-colors"
            >
              <div className="flex items-start gap-3">
                <span className="text-2xl">{getActionIcon(log.action)}</span>
                <div className="flex-1">
                  <div className="flex justify-between items-start">
                    <span className={`font-semibold text-sm ${getActionColor(log.action)}`}>
                      {log.action.replace(/_/g, " ").toUpperCase()}
                    </span>
                    <span className="text-xs text-slate-600">
                      {formatTime(log.timestamp)}
                    </span>
                  </div>
                  {log.details && Object.keys(log.details).length > 0 && (
                    <div className="mt-1 text-sm text-slate-700">
                      {log.details.repo_url && (
                        <div className="truncate">Repo: {log.details.repo_url}</div>
                      )}
                      {log.details.query && (
                        <div className="truncate">Query: {log.details.query}</div>
                      )}
                      {log.details.intent && (
                        <div className="text-xs text-indigo-700">
                          Intent: {log.details.intent} {log.details.rl_policy ? `• RL: ${log.details.rl_policy}` : ""}
                        </div>
                      )}
                      {log.details.error && (
                        <div className="text-rose-700">Error: {log.details.error}</div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
