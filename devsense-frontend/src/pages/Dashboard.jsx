import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Menu,
  X,
  BarChart3,
  Bug,
  GitBranch,
  BookOpen,
  Database,
  Settings,
  FileCode,
  AlertCircle,
  Send,
  Search,
  ChevronRight,
  Activity,
  ThumbsUp,
  ThumbsDown,
  RefreshCw,
  Download,
  Copy,
  Check,
  Box,
  Clock,
  Mic,
  MicOff,
  Network,
  ShieldCheck,
  Trash2,
  Trophy,
  Volume2,
  VolumeX,
} from "lucide-react";
import Navbar from "../components/Navbar";
import LogsPanel from "../components/LogsPanel";
import DependencyGraph from "../components/DependencyGraph";
import FormattedText from "../components/FormattedText";
import GitHubReposPanel from "../components/GitHubReposPanel";
import CodeCity3D from "../components/CodeCity3D";
import CodeViewerDrawer from "../components/CodeViewerDrawer";
import MermaidDiagram from "../components/MermaidDiagram";
import SecurityRadarPanel from "../components/SecurityRadarPanel";
import MultiRepoXRayPanel from "../components/MultiRepoXRayPanel";
import TimeTravelAndSandboxPanel from "../components/TimeTravelAndSandboxPanel";
import QuestInterviewPanel from "../components/QuestInterviewPanel";
import FixPRPanel from "../components/FixPRPanel";
import CompanionAndWebhooksPanel from "../components/CompanionAndWebhooksPanel";
import { useAuth } from "../context/AuthContext";
import {
  BACKEND_PRESETS,
  getActiveApiBaseUrl,
  getFrontendServerHealth,
  setActiveApiBaseUrl,
  queryCodebase,
  streamQueryCodebase,
  getArchitecture,
  getArchitectureDiagram,
  deleteProject,
  ingestRepoWithProgress,
  getMLStatus,
  submitRLFeedback,
  getDependencies,
  getFileTree,
  submitFeedback,
  getSettings,
} from "../api";

const sidebarItems = [
  { icon: BarChart3, label: "Project Analysis", id: "analysis" },
  { icon: Box, label: "3D Code City", id: "city3d" },
  { icon: GitBranch, label: "GitHub Repos", id: "github" },
  { icon: ShieldCheck, label: "Security Radar", id: "security" },
  { icon: Network, label: "Multi-Repo X-Ray", id: "xray" },
  { icon: Clock, label: "Time Travel & Sandbox", id: "timetravel" },
  { icon: Trophy, label: "Quest & Interview", id: "quest" },
  { icon: Bug, label: "Debug Errors", id: "debug" },
  { icon: Activity, label: "Dependency Map", id: "dependencies" },
  { icon: Activity, label: "Activity Logs", id: "logs" },
  { icon: BookOpen, label: "Onboarding Guide", id: "onboarding" },
  { icon: Database, label: "Knowledge Base", id: "knowledge" },
  { icon: Settings, label: "Settings", id: "settings" },
];

function getUserProjectKey(userId) {
  return userId ? `devsense_active_project_${userId}` : "devsense_active_project";
}

function buildProjectGreeting(name) {
  if (!name) {
    return [
      {
        role: "assistant",
        content:
          "Welcome! Connect GitHub or ingest one of your repositories to inspect its architecture, files, dependencies, and Q&A.",
      },
    ];
  }
  return [
    {
      role: "assistant",
      content: `Hello! I'm DevSense AI. Ask me anything about repository "${name}", its architecture, files, errors, or dependencies.`,
    },
  ];
}

export default function Dashboard() {
  const { user, authStatus, refreshUser } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [oauthNotice, setOauthNotice] = useState("");

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeSection, setActiveSection] = useState("analysis");
  const [repoUrl, setRepoUrl] = useState("");
  const [projectName, setProjectName] = useState(
    () => (user?.id ? localStorage.getItem(getUserProjectKey(user.id)) || "" : "")
  );
  const [messages, setMessages] = useState(() =>
    buildProjectGreeting(user?.id ? localStorage.getItem(getUserProjectKey(user.id)) || "" : "")
  );
  const [inputMessage, setInputMessage] = useState("");
  const [expandedFolders, setExpandedFolders] = useState(() => new Set());
  const [isQueryLoading, setIsQueryLoading] = useState(false);

  // Ingestion form draft name (kept separate from active projectName until Ingest is submitted)
  const [draftProjectName, setDraftProjectName] = useState("");
  const [ingestStatus, setIngestStatus] = useState(null);
  const [ingestProgress, setIngestProgress] = useState("");
  const [ingestPct, setIngestPct] = useState(0);

  // Debug section
  const [errorInput, setErrorInput] = useState("");
  const [errorAnalysis, setErrorAnalysis] = useState(null);
  const [isAnalyzingError, setIsAnalyzingError] = useState(false);
  const [errorHistory, setErrorHistory] = useState([]);

  // Knowledge base section
  const [knowledgeSearch, setKnowledgeSearch] = useState("");
  const [knowledgeResults, setKnowledgeResults] = useState(null);
  const [isSearchingKnowledge, setIsSearchingKnowledge] = useState(false);

  // Dependencies section
  const [dependencies, setDependencies] = useState(null);
  const [isLoadingDeps, setIsLoadingDeps] = useState(false);

  // File tree
  const [fileTree, setFileTree] = useState([]);
  const [isLoadingFileTree, setIsLoadingFileTree] = useState(false);

  // Feedback modal
  const [showFeedback, setShowFeedback] = useState(false);
  const [feedbackRating, setFeedbackRating] = useState(0);
  const [feedbackText, setFeedbackText] = useState("");
  const [feedbackCategory, setFeedbackCategory] = useState("general");
  const [feedbackStatus, setFeedbackStatus] = useState(null);

  // Settings, ML, RL, Gemini key
  const [settings, setSettings] = useState(null);
  const [isLoadingSettings, setIsLoadingSettings] = useState(false);
  const [activeBackendUrl, setActiveBackendUrl] = useState(() => getActiveApiBaseUrl());
  const [frontendServerInfo, setFrontendServerInfo] = useState(null);
  const [mlStatus, setMlStatus] = useState(null);
  const [onboardingGuideResult, setOnboardingGuideResult] = useState(null);
  const [isLoadingGuide, setIsLoadingGuide] = useState(false);
  const [correctionTargetIdx, setCorrectionTargetIdx] = useState(null);
  const [correctionText, setCorrectionText] = useState("");
  const [correctionIntent, setCorrectionIntent] = useState("");
  const [rlNotice, setRlNotice] = useState("");
  const [geminiApiKey, setGeminiApiKey] = useState(
    () => sessionStorage.getItem("devsense_gemini_key") || ""
  );

  const [sessionId] = useState(() => {
    return window.crypto && window.crypto.randomUUID
      ? window.crypto.randomUUID()
      : Math.random().toString(36).substring(2);
  });

  const [architecture, setArchitecture] = useState("");
  const [archDiagram, setArchDiagram] = useState("");
  const [isArchLoading, setIsArchLoading] = useState(false);
  const [archCopied, setArchCopied] = useState(false);
  const [drawerTarget, setDrawerTarget] = useState(null);
  const [cityVisibleFiles, setCityVisibleFiles] = useState(null);
  const [voiceListening, setVoiceListening] = useState(false);
  const [voiceSpeakEnabled, setVoiceSpeakEnabled] = useState(false);

  const handleDownloadArchitecture = () => {
    if (!architecture || !projectName) return;
    const safeName = projectName.replace(/[^a-zA-Z0-9_-]/g, "_");
    const content = `# ${projectName} — Architecture Overview\n\n${architecture}\n`;
    const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${safeName}-architecture-overview.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleCopyArchitecture = async () => {
    if (!architecture) return;
    try {
      await navigator.clipboard.writeText(architecture);
      setArchCopied(true);
      setTimeout(() => setArchCopied(false), 2000);
    } catch {
      // Clipboard API unavailable in non-HTTPS context.
    }
  };

  const handleGeminiKeyChange = (val) => {
    setGeminiApiKey(val);
    if (val.trim()) {
      sessionStorage.setItem("devsense_gemini_key", val.trim());
    } else {
      sessionStorage.removeItem("devsense_gemini_key");
    }
  };

  const toggleFolder = (folderPath) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) {
        next.delete(folderPath);
      } else {
        next.add(folderPath);
      }
      return next;
    });
  };

  const isTreeItemVisible = (item) => {
    const normalized = (item.path || "").replace(/\\/g, "/");
    const parts = normalized.split("/");
    for (let i = 1; i < parts.length; i++) {
      const ancestor = parts.slice(0, i).join("/");
      if (!expandedFolders.has(ancestor)) {
        return false;
      }
    }
    return true;
  };

  const loadArch = useCallback(async (forceRefresh = false) => {
    if (!projectName) {
      setArchitecture("");
      setArchDiagram("");
      return;
    }
    setIsArchLoading(true);
    try {
      const [archRes, diagRes] = await Promise.allSettled([
        getArchitecture({
          project_name: projectName,
          gemini_api_key: geminiApiKey || undefined,
          refresh: Boolean(forceRefresh),
        }),
        getArchitectureDiagram({ project_name: projectName }),
      ]);
      if (archRes.status === "fulfilled") {
        setArchitecture(archRes.value.architecture_overview || archRes.value.message || "");
      } else {
        setArchitecture(
          `Could not load Architecture Overview for '${projectName}'. Make sure the repository has been ingested and indexed.`
        );
      }
      if (diagRes.status === "fulfilled") {
        setArchDiagram(diagRes.value?.mermaid || "");
      } else {
        setArchDiagram("");
      }
    } finally {
      setIsArchLoading(false);
    }
  }, [projectName, geminiApiKey]);

  const loadDependencies = useCallback(async () => {
    if (!projectName) return;
    setIsLoadingDeps(true);
    try {
      const result = await getDependencies({ project_name: projectName });
      setDependencies(result);
    } catch (err) {
      console.error("Failed to load dependencies:", err);
      setDependencies({ total: 0, direct: 0, transitive: 0, packages: [], dev_packages: [] });
    } finally {
      setIsLoadingDeps(false);
    }
  }, [projectName]);

  const loadFileTree = useCallback(async () => {
    if (!projectName) return;
    setIsLoadingFileTree(true);
    try {
      const result = await getFileTree({ project_name: projectName });
      setFileTree(result.tree || []);
    } catch (err) {
      console.error("Failed to load file tree:", err);
      setFileTree([]);
    } finally {
      setIsLoadingFileTree(false);
    }
  }, [projectName]);

  const loadSettings = useCallback(async () => {
    setIsLoadingSettings(true);
    try {
      const [settingsRes, serverRes] = await Promise.allSettled([
        getSettings(),
        getFrontendServerHealth(),
      ]);
      if (settingsRes.status === "fulfilled") {
        setSettings(settingsRes.value);
      } else {
        setSettings({ status: "error" });
      }
      if (serverRes.status === "fulfilled" && serverRes.value?.frontend_server) {
        setFrontendServerInfo(serverRes.value);
      } else {
        setFrontendServerInfo(null);
      }
    } finally {
      setIsLoadingSettings(false);
    }
  }, []);

  const handleBackendTargetChange = async (nextUrl) => {
    const updated = setActiveApiBaseUrl(nextUrl);
    setActiveBackendUrl(updated);
    await loadSettings();
  };

  const loadMLStatus = useCallback(async () => {
    try {
      const status = await getMLStatus({ project_name: projectName || "" });
      setMlStatus(status);
      const userProjects = status?.indexed_projects || [];
      const storageKey = getUserProjectKey(user?.id);
      if (projectName && !userProjects.includes(projectName)) {
        const nextProj = userProjects[0] || "";
        if (nextProj) {
          localStorage.setItem(storageKey, nextProj);
        } else {
          localStorage.removeItem(storageKey);
        }
        setProjectName(nextProj);
        setArchitecture("");
        setDependencies(null);
        setFileTree([]);
        setMessages(buildProjectGreeting(nextProj));
      } else if (!projectName && userProjects.length > 0) {
        const firstProj = userProjects[0];
        localStorage.setItem(storageKey, firstProj);
        setProjectName(firstProj);
        setMessages(buildProjectGreeting(firstProj));
      }
    } catch (err) {
      console.error("Failed to load ML status:", err);
    }
  }, [projectName, user?.id]);

  const switchProject = useCallback(
    (nextName) => {
      const cleanName = (nextName || "").trim();
      const storageKey = getUserProjectKey(user?.id);
      if (cleanName) {
        localStorage.setItem(storageKey, cleanName);
      } else {
        localStorage.removeItem(storageKey);
      }
      setErrorAnalysis(null);
      setErrorHistory([]);
      setKnowledgeResults(null);
      setKnowledgeSearch("");
      setOnboardingGuideResult(null);
      setDependencies(null);
      setFileTree([]);
      setExpandedFolders(new Set());
      setRlNotice("");
      setMessages(buildProjectGreeting(cleanName));

      if (cleanName !== projectName) {
        setProjectName(cleanName);
      } else if (cleanName) {
        loadArch();
        loadFileTree();
        loadDependencies();
        loadMLStatus();
      }
    },
    [projectName, user?.id, loadArch, loadFileTree, loadDependencies, loadMLStatus]
  );

  useEffect(() => {
    const ghConnected = searchParams.get("github_connected");
    const oauthErr = searchParams.get("oauth_error");
    if (ghConnected || oauthErr) {
      if (ghConnected) {
        refreshUser().catch(() => {});
        setOauthNotice("GitHub account connected successfully! Fetching your repositories...");
      } else if (oauthErr) {
        setOauthNotice(oauthErr);
      }
      setActiveSection("github");
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams, refreshUser]);

  useEffect(() => {
    loadArch();
    loadSettings();
    loadMLStatus();
  }, [loadArch, loadSettings, loadMLStatus]);

  useEffect(() => {
    if (projectName) {
      loadFileTree();
      loadDependencies();
    }
  }, [projectName, loadFileTree, loadDependencies]);

  const handleDeleteActiveProject = async () => {
    if (!projectName) return;
    try {
      const res = await deleteProject(projectName);
      const nextProj = res?.remaining_projects?.[0] || "";
      switchProject(nextProj);
      await loadMLStatus();
    } catch (err) {
      setRlNotice(`Could not delete project: ${err.message}`);
    }
  };

  const sendMessage = async (overrideQuestion) => {
    const rawQ = typeof overrideQuestion === "string" ? overrideQuestion : inputMessage;
    if (!projectName || !rawQ.trim() || isQueryLoading) return;
    const userText = rawQ.trim();
    setMessages((prev) => [...prev, { role: "user", content: userText }]);
    if (typeof overrideQuestion !== "string") setInputMessage("");
    setIsQueryLoading(true);

    const streamId = `stream-${Math.random().toString(36).slice(2, 9)}`;
    setMessages((prev) => [
      ...prev,
      { role: "assistant", content: "", id: streamId, isLoading: true },
    ]);

    try {
      let streamedText = "";
      let metaInfo = {};
      let finalPayload = null;

      try {
        finalPayload = await streamQueryCodebase({
          project_name: projectName,
          session_id: sessionId,
          query: userText,
          gemini_api_key: geminiApiKey || undefined,
          onMeta: (meta) => {
            metaInfo = meta || {};
          },
          onDelta: (delta) => {
            streamedText += delta;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === streamId ? { ...m, isLoading: false, content: streamedText } : m
              )
            );
          },
          onDone: (doneEvt) => {
            finalPayload = doneEvt;
          },
        });
      } catch {
        const result = await queryCodebase({
          project_name: projectName,
          session_id: sessionId,
          query: userText,
          gemini_api_key: geminiApiKey || undefined,
        });
        finalPayload = result;
        streamedText = result?.response || "(no response)";
      }

      const finalResponse = finalPayload?.response || streamedText || "(no response)";
      const msgSources = finalPayload?.sources || metaInfo?.sources || [];

      setMessages((prev) =>
        prev.map((m) =>
          m.id === streamId
            ? {
                role: "assistant",
                content: finalResponse,
                query: userText,
                episode_id: finalPayload?.episode_id,
                intent: metaInfo?.predicted_intent || finalPayload?.predicted_intent,
                confidence: metaInfo?.intent_confidence || finalPayload?.intent_confidence,
                rl_policy: metaInfo?.rl_policy || finalPayload?.rl_policy,
                grounding_reward: finalPayload?.grounding_reward,
                applied_lessons: finalPayload?.applied_lessons,
                llm_used: finalPayload?.llm_used || "nodejs",
                chunk_keys: metaInfo?.chunk_keys || finalPayload?.chunk_keys,
                sources: msgSources,
              }
            : m
        )
      );

      if (voiceSpeakEnabled && typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(
          finalResponse.replace(/[`#*]/g, "").slice(0, 260)
        );
        window.speechSynthesis.speak(utterance);
      }
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== streamId));
      setMessages((prev) => [...prev, { role: "assistant", content: `Error: ${err.message}` }]);
    } finally {
      setIsQueryLoading(false);
    }
  };

  const toggleVoiceInput = () => {
    const SpeechRec =
      typeof window !== "undefined" &&
      (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SpeechRec) {
      setRlNotice("Voice recognition requires Chrome/Edge Web Speech API.");
      setTimeout(() => setRlNotice(""), 3500);
      return;
    }

    if (voiceListening) {
      setVoiceListening(false);
      return;
    }

    const recognition = new SpeechRec();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    setVoiceListening(true);

    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || "";
      setVoiceListening(false);
      if (!transcript.trim()) return;
      const lower = transcript.toLowerCase();
      if (lower.includes("code city") || lower.includes("3d")) {
        setActiveSection("city3d");
        return;
      }
      if (lower.includes("security")) {
        setActiveSection("security");
        return;
      }
      if (lower.includes("x-ray") || lower.includes("multi repo")) {
        setActiveSection("xray");
        return;
      }
      if (lower.includes("time travel") || lower.includes("sandbox")) {
        setActiveSection("timetravel");
        return;
      }
      if (lower.includes("quest") || lower.includes("interview")) {
        setActiveSection("quest");
        return;
      }
      setInputMessage(transcript);
      sendMessage(transcript);
    };
    recognition.onerror = () => setVoiceListening(false);
    recognition.onend = () => setVoiceListening(false);
    recognition.start();
  };

  const handleRLFeedback = async (msgIdx, reward, customCorrection = "", customIntent = "") => {
    const targetMsg = messages[msgIdx];
    if (!targetMsg || targetMsg.role !== "assistant" || !projectName) return;

    try {
      const res = await submitRLFeedback({
        project_name: projectName,
        query: targetMsg.query || "",
        reward,
        episode_id: targetMsg.episode_id,
        predicted_intent: targetMsg.intent,
        correct_intent: customIntent || undefined,
        policy: targetMsg.rl_policy,
        chunk_keys: targetMsg.chunk_keys,
        model_answer: targetMsg.content,
        correction_text: customCorrection,
      });

      setMessages((prev) =>
        prev.map((m, idx) =>
          idx === msgIdx ? { ...m, rlVoted: reward > 0 ? "positive" : "negative" } : m
        )
      );
      setCorrectionTargetIdx(null);
      setCorrectionText("");
      setCorrectionIntent("");
      setRlNotice(
        reward > 0
          ? "RL reward (+1) recorded — reinforced retrieval policy & chunks."
          : `RL correction saved (${res.correction_stored ? "mistake lesson added" : "policy penalized"}). Future queries will avoid this mistake.`
      );
      setTimeout(() => setRlNotice(""), 4500);
      loadMLStatus();
    } catch (err) {
      setRlNotice(`RL feedback failed: ${err.message}`);
    }
  };

  const handleIngest = async () => {
    const targetName = draftProjectName.trim();
    if (!repoUrl.trim() || !targetName) {
      setIngestStatus({ type: "error", message: "Please provide both repo/webpage URL and project name" });
      return;
    }

    try {
      setIngestStatus({ type: "loading", message: "Downloading and indexing repository..." });
      setIngestProgress("Starting repository download...");
      setIngestPct(10);

      const result = await ingestRepoWithProgress({
        repo_url: repoUrl.trim(),
        project_name: targetName,
        onProgress: (ev) => {
          if (typeof ev?.progress === "number") {
            setIngestPct(ev.progress);
          }
          if (ev?.message) {
            setIngestProgress(ev.message);
          }
        },
      });

      setIngestPct(100);
      setIngestProgress("Indexed & architecture cached cleanly!");
      setIngestStatus({
        type: "success",
        message: `Successfully ingested ${result.chunk_count || 0} chunks for: ${result.project_name || targetName}`,
      });

      switchProject(result.project_name || targetName);
      setTimeout(() => {
        setIngestProgress("");
        setIngestPct(0);
      }, 1500);
    } catch (err) {
      setIngestProgress("");
      setIngestPct(0);
      setIngestStatus({ type: "error", message: `Failed: ${err.message}` });
    }
  };

  const analyzeError = async () => {
    if (!errorInput.trim()) {
      setErrorAnalysis({ type: "error", message: "Please enter an error message" });
      return;
    }
    if (!projectName) {
      setErrorAnalysis({ type: "error", message: "Please ingest a project first" });
      return;
    }

    setIsAnalyzingError(true);
    setErrorAnalysis({ type: "loading", message: "Analyzing error..." });

    try {
      const result = await queryCodebase({
        project_name: projectName,
        session_id: sessionId,
        query: `Analyze this error in project '${projectName}' and suggest fixes referencing its actual files:\n\n${errorInput}`,
        gemini_api_key: geminiApiKey || undefined,
      });

      setErrorAnalysis({
        type: "success",
        message: result?.response || "No analysis available",
        timestamp: new Date().toLocaleTimeString(),
      });

      setErrorHistory((prev) =>
        [
          {
            error: errorInput,
            analysis: result?.response || "No analysis available",
            timestamp: new Date().toLocaleTimeString(),
          },
          ...prev,
        ].slice(0, 5)
      );
    } catch (err) {
      setErrorAnalysis({ type: "error", message: `Analysis failed: ${err.message}` });
    } finally {
      setIsAnalyzingError(false);
    }
  };

  const searchKnowledge = async (overrideQuery) => {
    const queryText = (typeof overrideQuery === "string" ? overrideQuery : knowledgeSearch).trim();
    if (!queryText) return;
    if (!projectName) {
      setKnowledgeResults({ type: "error", message: "Please ingest a project first" });
      return;
    }

    setIsSearchingKnowledge(true);
    setKnowledgeResults({ type: "loading", message: "Searching knowledge base..." });

    try {
      const result = await queryCodebase({
        project_name: projectName,
        session_id: sessionId,
        query: queryText,
        gemini_api_key: geminiApiKey || undefined,
      });

      setKnowledgeResults({
        type: "success",
        message: result?.response || "No results found",
        query: queryText,
      });
    } catch (err) {
      setKnowledgeResults({ type: "error", message: `Search failed: ${err.message}` });
    } finally {
      setIsSearchingKnowledge(false);
    }
  };

  const startGuide = async (guideType) => {
    if (!projectName) {
      setOnboardingGuideResult({ title: "Notice", content: "Please ingest or train a project first." });
      return;
    }

    const guideQueries = {
      overview:
        `Provide a comprehensive overview of project '${projectName}', including its folder structure, key modules, entry points, and architecture based strictly on its indexed codebase.`,
      setup:
        `Explain how to set up and run project '${projectName}', referencing its actual dependencies, manifests (such as package.json or requirements.txt), and configuration files.`,
      contribution:
        `Guide a developer through making their first contribution to '${projectName}', highlighting key folders, components, API routes, or entry points.`,
    };

    setIsLoadingGuide(true);
    setOnboardingGuideResult({
      title: `${guideType.toUpperCase()} GUIDE`,
      content: "Generating guide...",
    });

    try {
      const result = await queryCodebase({
        project_name: projectName,
        session_id: sessionId,
        query: guideQueries[guideType],
        gemini_api_key: geminiApiKey || undefined,
      });

      setOnboardingGuideResult({
        title: `${guideType.toUpperCase()} GUIDE`,
        content: result?.response || "No guide available",
      });
    } catch (err) {
      setOnboardingGuideResult({
        title: `${guideType.toUpperCase()} GUIDE`,
        content: `Failed to load guide: ${err.message}`,
      });
    } finally {
      setIsLoadingGuide(false);
    }
  };

  const handleSubmitFeedback = async () => {
    if (!feedbackRating || !feedbackText.trim()) {
      setFeedbackStatus({ type: "error", message: "Please provide a rating and feedback text" });
      return;
    }

    try {
      await submitFeedback({
        project_name: projectName || "general",
        rating: feedbackRating,
        feedback_text: feedbackText,
        category: feedbackCategory,
      });

      setFeedbackStatus({ type: "success", message: "Thank you for your feedback!" });
      setTimeout(() => {
        setFeedbackRating(0);
        setFeedbackText("");
        setFeedbackCategory("general");
        setFeedbackStatus(null);
        setShowFeedback(false);
      }, 1800);
    } catch (err) {
      setFeedbackStatus({ type: "error", message: `Failed to submit: ${err.message}` });
    }
  };

  const visibleTreeItems = fileTree.filter(isTreeItemVisible);

  return (
    <main className="relative flex h-screen overflow-hidden bg-gradient-to-br from-sky-50 via-white to-indigo-50 text-slate-900">
      {/* Navbar */}
      <div className="fixed top-0 left-0 right-0 z-50">
        <Navbar />
      </div>

      {/* Clean Light Sidebar (No 3D) */}
      <aside
        className={`fixed md:relative z-40 w-64 h-[calc(100vh-64px)] bg-white/90 backdrop-blur-xl border-r border-indigo-200/80 shadow-sm flex flex-col overflow-y-auto transition-transform duration-200 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0"
        }`}
        style={{ marginTop: "64px" }}
      >
        <div className="p-5 border-b border-indigo-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 bg-gradient-to-br from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 rounded-xl flex items-center justify-center font-bold text-slate-900">
              D
            </div>
            <div>
              <span className="font-bold text-slate-900 block leading-tight">DevSense</span>
              <span className="text-[11px] text-slate-600">{user?.name || "Workspace"}</span>
            </div>
          </div>
          <button onClick={() => setSidebarOpen(!sidebarOpen)} className="md:hidden text-slate-700">
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 py-5 px-3.5 space-y-1.5">
          {sidebarItems.map((item) => {
            const ItemIcon = item.icon;
            const { label, id } = item;
            return (
              <button
                key={id}
                onClick={() => {
                  setActiveSection(id);
                  if (window.innerWidth < 768) {
                    setSidebarOpen(false);
                  }
                }}
                className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors cursor-pointer ${
                  activeSection === id
                    ? "bg-gradient-to-r from-sky-100 via-indigo-100 to-purple-100 text-slate-900 border border-indigo-300 font-semibold"
                    : "text-slate-700 hover:text-slate-900 hover:bg-sky-50/80"
                }`}
              >
                <ItemIcon className="w-5 h-5 text-indigo-700" />
                <span className="text-sm">{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-indigo-100">
          <div className="p-3.5 rounded-xl bg-sky-50/90 border border-indigo-200 text-xs text-slate-700 space-y-1">
            <div className="font-semibold text-slate-900">Active AI Engine</div>
            <div>
              {settings?.gemini_configured || geminiApiKey
                ? `Gemini (${settings?.gemini_model || "gemini-3-flash-preview"})`
                : "Local ML + Qwen2.5-Coder"}
            </div>
            <div className="text-[11px] text-slate-600">
              Auth: {authStatus?.mode || "checking..."}
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile Sidebar Overlay */}
      {sidebarOpen && (
        <div
          className="fixed md:hidden inset-0 z-30 bg-white/50 backdrop-blur-sm"
          onClick={() => setSidebarOpen(false)}
          style={{ marginTop: "64px" }}
        />
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col overflow-hidden" style={{ marginTop: "64px" }}>
        {/* Header */}
        <div className="flex items-center justify-between h-16 border-b border-indigo-200/80 bg-white/85 backdrop-blur-xl px-6">
          <button onClick={() => setSidebarOpen(!sidebarOpen)} className="md:hidden text-slate-800">
            <Menu className="w-6 h-6" />
          </button>
          <h1 className="text-xl font-bold text-slate-900 capitalize flex-1 md:flex-none">
            {sidebarItems.find((item) => item.id === activeSection)?.label}
          </h1>
          <div className="flex items-center gap-2.5">
            <select
              aria-label="Active Indexed Project"
              value={projectName}
              onChange={(e) => switchProject(e.target.value)}
              disabled={(mlStatus?.indexed_projects || []).length === 0}
              className="px-3 py-1.5 rounded-full bg-indigo-50 border border-indigo-200 text-slate-900 text-xs font-semibold focus:outline-none focus:border-indigo-400 cursor-pointer disabled:opacity-60"
            >
              {(mlStatus?.indexed_projects || []).length === 0 ? (
                <option value="">No project selected</option>
              ) : (
                Array.from(
                  new Set([
                    ...(projectName ? [projectName] : []),
                    ...(mlStatus?.indexed_projects || []),
                  ])
                ).map((proj) => (
                  <option key={proj} value={proj}>
                    {proj}
                  </option>
                ))
              )}
            </select>
            {projectName && (
              <button
                type="button"
                title={`Delete indexed project '${projectName}'`}
                onClick={handleDeleteActiveProject}
                className="p-1.5 rounded-full bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              onClick={() => setActiveSection("github")}
              className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-semibold cursor-pointer ${
                user?.github_connected
                  ? "bg-emerald-50 hover:bg-emerald-100 border-emerald-200 text-slate-900"
                  : "bg-indigo-50 hover:bg-indigo-100 border-indigo-200 text-slate-900"
              }`}
            >
              <GitBranch className="w-3.5 h-3.5 text-indigo-700" />
              <span>{user?.github_connected ? `@${user.github_username || "GitHub"}` : "Connect GitHub"}</span>
            </button>
            <button
              onClick={() => setShowFeedback(true)}
              className="hidden sm:inline-flex px-3 py-1 rounded-full bg-sky-50 hover:bg-sky-100 border border-indigo-200 text-slate-800 text-xs font-medium cursor-pointer"
            >
              Feedback
            </button>
            <div className="hidden md:block px-3 py-1 rounded-full bg-emerald-100 border border-emerald-200 text-slate-800 text-xs font-medium">
              ● Connected ({settings?.runtime === "nodejs" ? "Node.js · " : ""}Port {settings?.port || 5000})
            </div>
          </div>
        </div>

        {/* Standard Flat Scroll Area */}
        <div className="flex-1 overflow-y-auto p-6 pb-20">
          {activeSection === "analysis" && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 auto-rows-max">
              {/* Architecture Overview & Project Explanation Panel (Always at Top) */}
              <div className="p-6 rounded-2xl bg-white/95 border border-indigo-200/90 shadow-sm col-span-full">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4 pb-3 border-b border-indigo-100">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-sky-100 border border-sky-200 flex items-center justify-center">
                      <Database className="w-4 h-4 text-indigo-700" />
                    </div>
                    <div>
                      <h2 className="font-bold text-slate-900">
                        {projectName ? `Architecture Overview — ${projectName}` : "Select or Import Your Repository"}
                      </h2>
                      <p className="text-xs text-slate-600">
                        {projectName
                          ? "Structured project explanation & system design summary"
                          : "Each account only accesses its own analyzed GitHub or ingested repositories"}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={handleDownloadArchitecture}
                      disabled={!architecture || isArchLoading || !projectName}
                      className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-sky-100 to-indigo-100 hover:from-sky-200 hover:to-indigo-200 border border-indigo-300 text-xs font-semibold text-slate-900 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5 text-indigo-700" />
                      <span>Download (.md)</span>
                    </button>
                    <button
                      onClick={handleCopyArchitecture}
                      disabled={!architecture || isArchLoading || !projectName}
                      className="px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50 border border-indigo-200 text-xs font-semibold text-slate-900 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {archCopied ? (
                        <Check className="w-3.5 h-3.5 text-emerald-700" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-indigo-700" />
                      )}
                      <span>{archCopied ? "Copied!" : "Copy"}</span>
                    </button>
                    <button
                      onClick={() => loadArch(true)}
                      disabled={isArchLoading || !projectName}
                      className="px-3 py-1.5 rounded-xl bg-sky-50 hover:bg-sky-100 border border-indigo-200 text-xs font-semibold text-slate-900 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 text-indigo-700 ${isArchLoading ? "animate-spin" : ""}`} />
                      <span>Refresh</span>
                    </button>
                  </div>
                </div>

                {!projectName ? (
                  <div className="p-6 rounded-xl bg-gradient-to-br from-sky-50 via-white to-indigo-50 border border-indigo-200 flex flex-wrap items-center justify-between gap-4">
                    <div className="space-y-1.5 max-w-xl">
                      <h3 className="text-base font-bold text-slate-900">
                        No repository selected for {user?.name || "your account"} yet
                      </h3>
                      <p className="text-sm text-slate-600">
                        {user?.github_connected
                          ? `Your GitHub account (@${user.github_username}) is connected. Browse your public & private GitHub repos to pick a project, or paste a Git URL below.`
                          : "Connect your GitHub account to fetch all your public & private repositories, or paste any Git repository URL below."}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveSection("github")}
                      className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 text-sm font-semibold text-slate-900 hover:shadow-md transition cursor-pointer"
                    >
                      {user?.github_connected ? "Browse My GitHub Repos ->" : "Connect GitHub & View Repos ->"}
                    </button>
                  </div>
                ) : isArchLoading ? (
                  <div className="p-4 rounded-xl bg-sky-50/75 border border-indigo-100 text-sm text-slate-600 animate-pulse">
                    Generating clean architecture overview...
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="p-5 rounded-xl bg-sky-50/55 border border-indigo-100 max-h-80 overflow-y-auto">
                      <FormattedText text={architecture} />
                    </div>
                    {archDiagram && (
                      <MermaidDiagram
                        chart={archDiagram}
                        title={`Interactive Architecture Diagram — ${projectName}`}
                      />
                    )}
                  </div>
                )}
              </div>

              {/* Ingestion Panel */}
              <div className="p-6 rounded-2xl bg-white/90 border border-indigo-200/80 shadow-sm col-span-full md:col-span-1">
                <div className="flex items-center gap-2 mb-4 pb-3 border-b border-indigo-100">
                  <Database className="w-5 h-5 text-indigo-700" />
                  <h2 className="font-semibold text-slate-900">Import Repository</h2>
                </div>
                <div className="space-y-3">
                  <input
                    type="text"
                    placeholder="GitHub repo URL (https://github.com/user/repo.git)"
                    value={repoUrl}
                    onChange={(e) => setRepoUrl(e.target.value)}
                    disabled={ingestStatus?.type === "loading"}
                    className="w-full px-3 py-2 bg-sky-50/80 border border-indigo-200 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white disabled:opacity-50"
                  />
                  <input
                    type="text"
                    placeholder="Project Name (e.g., my-app)"
                    value={draftProjectName}
                    onChange={(e) => setDraftProjectName(e.target.value)}
                    disabled={ingestStatus?.type === "loading"}
                    className="w-full px-3 py-2 bg-sky-50/80 border border-indigo-200 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white disabled:opacity-50"
                  />
                  <button
                    onClick={handleIngest}
                    disabled={ingestStatus?.type === "loading"}
                    className="w-full px-3 py-2.5 bg-gradient-to-r from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 rounded-xl text-slate-900 font-semibold hover:shadow-md transition disabled:opacity-50 cursor-pointer"
                  >
                    {ingestStatus?.type === "loading" ? "Cloning & Indexing..." : "Ingest Repository"}
                  </button>
                  {ingestProgress && (
                    <div className="p-2.5 rounded-xl bg-sky-50/80 border border-indigo-200 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs text-indigo-700 font-medium">
                        <span>{ingestProgress}</span>
                        <span className="tabular-nums font-semibold">{ingestPct}%</span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-indigo-100 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-sky-500 via-indigo-500 to-purple-500 transition-all duration-300"
                          style={{ width: `${Math.max(8, Math.min(100, ingestPct))}%` }}
                        />
                      </div>
                    </div>
                  )}
                  {ingestStatus && (
                    <div
                      className={`p-3 rounded-xl text-xs border ${
                        ingestStatus.type === "success"
                          ? "bg-emerald-50 text-slate-900 border-emerald-200"
                          : ingestStatus.type === "error"
                          ? "bg-rose-50 text-slate-900 border-rose-200"
                          : "bg-sky-50 text-slate-900 border-sky-200"
                      }`}
                    >
                      {ingestStatus.message}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setActiveSection("github")}
                    className="w-full py-2 px-3 rounded-xl bg-sky-50/80 hover:bg-indigo-50 border border-indigo-200 text-xs font-medium text-indigo-800 transition cursor-pointer text-center"
                  >
                    {user?.github_connected
                      ? `Private & Public GitHub Repos Ready (@${user.github_username}) -> Browse`
                      : "Connect GitHub to Browse & Analyze Private Repos ->"}
                  </button>
                </div>
              </div>

              {/* File Tree Panel */}
              <div className="p-6 rounded-2xl bg-white/90 border border-indigo-200/80 shadow-sm">
                <div className="flex items-center gap-2 mb-4 pb-3 border-b border-indigo-100">
                  <FileCode className="w-5 h-5 text-indigo-700" />
                  <h2 className="font-semibold text-slate-900">Codebase Overview</h2>
                  {isLoadingFileTree && (
                    <div className="ml-auto w-4 h-4 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                  )}
                </div>
                <div className="space-y-1 max-h-80 overflow-y-auto">
                  {visibleTreeItems.length === 0 && !isLoadingFileTree && (
                    <div className="text-sm text-slate-600 text-center py-4">
                      {projectName ? "No files found" : "Ingest a project to see files"}
                    </div>
                  )}
                  {visibleTreeItems.map((item, idx) => {
                    const folderKey = (item.path || item.name).replace(/\\/g, "/");
                    return (
                      <div
                        key={idx}
                        className="flex items-center gap-2 py-1 px-2 hover:bg-sky-50 rounded-lg transition-colors text-sm"
                      >
                        <span style={{ marginLeft: `${item.depth * 14}px` }}>
                          {item.type === "folder" ? (
                            <button
                              onClick={() => toggleFolder(folderKey)}
                              className="flex items-center gap-1 text-indigo-700 font-medium cursor-pointer"
                            >
                              <ChevronRight
                                className={`w-4 h-4 transition-transform ${
                                  expandedFolders.has(folderKey) ? "rotate-90" : ""
                                }`}
                              />
                              📁 {item.name}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setDrawerTarget({ path: item.path || item.name })}
                              className="flex items-center gap-1 text-slate-700 hover:text-indigo-700 hover:underline cursor-pointer text-left"
                            >
                              📄 {item.name}
                            </button>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* AI Assistant Chat Panel */}
              <div className="p-6 rounded-2xl bg-white/90 border border-indigo-200/80 shadow-sm flex flex-col">
                <div className="flex items-center justify-between gap-2 mb-3 pb-3 border-b border-indigo-100">
                  <div className="flex items-center gap-2">
                    <div className="w-5 h-5 bg-gradient-to-br from-sky-300 to-purple-300 border border-indigo-300 rounded-full" />
                    <h2 className="font-semibold text-slate-900">AI Assistant (Gemini + ML/RL)</h2>
                  </div>
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-sky-100 border border-sky-200 text-slate-800">
                    {settings?.gemini_configured || geminiApiKey ? "Gemini Active" : "Local Fallback"}
                  </span>
                </div>

                <div className="mb-3">
                  <input
                    type="password"
                    placeholder="Optional: paste GEMINI_API_KEY here (or set in backend .env)"
                    value={geminiApiKey}
                    onChange={(e) => handleGeminiKeyChange(e.target.value)}
                    className="w-full px-3 py-1.5 bg-sky-50/70 border border-indigo-200 rounded-xl text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white"
                  />
                </div>

                <div className="flex-1 overflow-y-auto space-y-3 mb-4 max-h-72 pr-1">
                  {messages.map((msg, idx) => (
                    <div
                      key={idx}
                      className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                    >
                      <div
                        className={`max-w-xs px-3.5 py-2.5 rounded-2xl text-sm border ${
                          msg.role === "user"
                            ? "bg-gradient-to-r from-sky-100 to-indigo-100 border-indigo-200 text-slate-900 font-medium"
                            : "bg-sky-50/90 border-indigo-100 text-slate-900"
                        }`}
                      >
                        {msg.isLoading ? (
                          <div className="flex items-center gap-2 text-slate-700">
                            <span className="w-2 h-2 bg-indigo-500 rounded-full animate-bounce" />
                            <span className="w-2 h-2 bg-sky-500 rounded-full animate-bounce" />
                            <span className="w-2 h-2 bg-purple-500 rounded-full animate-bounce" />
                          </div>
                        ) : (
                          <div>
                            <FormattedText text={msg.content} />
                            {msg.intent && (
                              <div className="mt-1.5 text-[10px] text-indigo-700 font-medium flex flex-wrap gap-1.5">
                                <span>ML: {msg.intent} ({Math.round((msg.confidence || 0) * 100)}%)</span>
                                {msg.llm_used && <span>• LLM: {msg.llm_used}</span>}
                                {msg.rl_policy && <span>• RL: {msg.rl_policy}</span>}
                                {msg.applied_lessons > 0 && <span>• {msg.applied_lessons} lesson(s)</span>}
                              </div>
                            )}
                            {Array.isArray(msg.sources) && msg.sources.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1">
                                {msg.sources.slice(0, 4).map((src, sIdx) => (
                                  <button
                                    key={`${src.file}-${sIdx}`}
                                    type="button"
                                    onClick={() =>
                                      setDrawerTarget({
                                        path: src.file,
                                        start_line: src.start_line,
                                        end_line: src.end_line,
                                      })
                                    }
                                    className="px-2 py-0.5 rounded-full bg-white hover:bg-indigo-100 border border-indigo-200 text-[10px] font-mono text-indigo-800 cursor-pointer"
                                  >
                                    {String(src.file || "").split("/").pop()}
                                    {src.start_line ? `:${src.start_line}` : ""}
                                  </button>
                                ))}
                              </div>
                            )}
                            {msg.role === "assistant" && msg.query && (
                              <div className="mt-2 pt-1.5 border-t border-indigo-100 flex items-center gap-2">
                                <button
                                  onClick={() => handleRLFeedback(idx, 1.0)}
                                  disabled={Boolean(msg.rlVoted)}
                                  className={`px-2 py-0.5 rounded-lg text-[10px] flex items-center gap-1 border cursor-pointer ${
                                    msg.rlVoted === "positive"
                                      ? "bg-emerald-100 border-emerald-300 text-slate-900"
                                      : "bg-white border-indigo-200 text-slate-800 hover:bg-emerald-50 disabled:opacity-40"
                                  }`}
                                >
                                  <ThumbsUp className="w-3 h-3 text-emerald-700" />
                                  <span>+1</span>
                                </button>
                                <button
                                  onClick={() =>
                                    setCorrectionTargetIdx(correctionTargetIdx === idx ? null : idx)
                                  }
                                  disabled={Boolean(msg.rlVoted)}
                                  className={`px-2 py-0.5 rounded-lg text-[10px] flex items-center gap-1 border cursor-pointer ${
                                    msg.rlVoted === "negative"
                                      ? "bg-rose-100 border-rose-300 text-slate-900"
                                      : "bg-white border-indigo-200 text-slate-800 hover:bg-rose-50 disabled:opacity-40"
                                  }`}
                                >
                                  <ThumbsDown className="w-3 h-3 text-rose-600" />
                                  <span>Fix Mistake</span>
                                </button>
                              </div>
                            )}
                            {correctionTargetIdx === idx && (
                              <div className="mt-2 p-2.5 rounded-xl bg-white border border-rose-200 space-y-1.5">
                                <input
                                  type="text"
                                  placeholder="Correct answer / file / fact to learn..."
                                  value={correctionText}
                                  onChange={(e) => setCorrectionText(e.target.value)}
                                  className="w-full px-2 py-1 bg-sky-50 border border-indigo-200 rounded text-xs text-slate-900 placeholder-slate-400 focus:outline-none"
                                />
                                <select
                                  value={correctionIntent}
                                  onChange={(e) => setCorrectionIntent(e.target.value)}
                                  className="w-full px-2 py-1 bg-sky-50 border border-indigo-200 rounded text-xs text-slate-900 focus:outline-none"
                                >
                                  <option value="">Optional: correct topic</option>
                                  <option value="frontend_ui">frontend_ui</option>
                                  <option value="backend_api">backend_api</option>
                                  <option value="ml_rag">ml_rag</option>
                                  <option value="dependencies">dependencies</option>
                                  <option value="debugging">debugging</option>
                                  <option value="architecture">architecture</option>
                                  <option value="setup_config">setup_config</option>
                                </select>
                                <div className="flex gap-1.5">
                                  <button
                                    onClick={() =>
                                      handleRLFeedback(idx, -1.0, correctionText, correctionIntent)
                                    }
                                    className="flex-1 px-2 py-1 bg-rose-100 hover:bg-rose-200 border border-rose-300 text-slate-900 text-[11px] rounded font-semibold cursor-pointer"
                                  >
                                    Teach &amp; Penalize (-1)
                                  </button>
                                  <button
                                    onClick={() => setCorrectionTargetIdx(null)}
                                    className="px-2 py-1 bg-slate-100 text-slate-800 text-[11px] rounded cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {rlNotice && (
                  <div className="mb-2 px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-[11px] text-slate-900">
                    {rlNotice}
                  </div>
                )}

                <div className="flex gap-1.5 items-center">
                  <button
                    type="button"
                    title="Voice Pair Programmer (Speak question or navigation command)"
                    onClick={toggleVoiceInput}
                    disabled={!projectName}
                    className={`p-2 rounded-xl border cursor-pointer transition disabled:opacity-50 ${
                      voiceListening
                        ? "bg-rose-100 border-rose-300 text-rose-800 animate-pulse"
                        : "bg-sky-50 hover:bg-indigo-50 border-indigo-200 text-indigo-700"
                    }`}
                  >
                    {voiceListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    title={voiceSpeakEnabled ? "Mute Voice Replies" : "Speak AI Replies Aloud"}
                    onClick={() => setVoiceSpeakEnabled((v) => !v)}
                    className={`p-2 rounded-xl border cursor-pointer transition ${
                      voiceSpeakEnabled
                        ? "bg-emerald-100 border-emerald-300 text-emerald-800"
                        : "bg-sky-50 hover:bg-indigo-50 border-indigo-200 text-slate-600"
                    }`}
                  >
                    {voiceSpeakEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                  </button>
                  <input
                    type="text"
                    placeholder={projectName ? `Ask about ${projectName}...` : "Select or ingest a repository first..."}
                    value={inputMessage}
                    onChange={(e) => setInputMessage(e.target.value)}
                    onKeyPress={(e) => e.key === "Enter" && !isQueryLoading && sendMessage()}
                    disabled={isQueryLoading || !projectName}
                    className="flex-1 px-3 py-2 bg-sky-50/80 border border-indigo-200 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:bg-white disabled:opacity-50"
                  />
                  <button
                    onClick={() => sendMessage()}
                    disabled={isQueryLoading || !inputMessage.trim() || !projectName}
                    className="p-2.5 bg-gradient-to-r from-sky-200 to-indigo-200 border border-indigo-300 rounded-xl text-slate-900 hover:shadow-md transition disabled:opacity-50 cursor-pointer"
                  >
                    <Send className="w-4 h-4 text-indigo-800" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 3D Code City Explorer */}
          {activeSection === "city3d" && (
            <CodeCity3D
              projectName={projectName}
              visibleFilesFilter={cityVisibleFiles}
              onOpenFile={(target) => setDrawerTarget(target)}
            />
          )}

          {/* Security, Secret Leak & Health Radar */}
          {activeSection === "security" && (
            <SecurityRadarPanel
              projectName={projectName}
              onOpenFile={(target) => setDrawerTarget(target)}
            />
          )}

          {/* Multi-Repo Microservice X-Ray */}
          {activeSection === "xray" && (
            <MultiRepoXRayPanel indexedProjects={mlStatus?.indexed_projects || []} />
          )}

          {/* Time-Travel Architecture & In-Browser Sandbox */}
          {activeSection === "timetravel" && (
            <TimeTravelAndSandboxPanel
              projectName={projectName}
              geminiApiKey={geminiApiKey}
              onSyncCityFilter={(files) => {
                setCityVisibleFiles(files);
              }}
              onSendErrorToDebugger={(errStr) => {
                setErrorInput(errStr);
                setActiveSection("debug");
              }}
            />
          )}

          {/* Codebase Onboarding Quest & Mock Interview */}
          {activeSection === "quest" && (
            <QuestInterviewPanel projectName={projectName} geminiApiKey={geminiApiKey} />
          )}

          {/* Debug Errors Section */}
          {activeSection === "debug" && (
            <div className="space-y-6">
              <div className="p-6 rounded-2xl bg-white/90 border border-indigo-200/80 shadow-sm">
                <div className="flex items-center gap-3 mb-6">
                  <Bug className="w-8 h-8 text-rose-600" />
                  <div>
                    <h2 className="text-2xl font-bold text-slate-900">Error Debugger — {projectName}</h2>
                    <p className="text-slate-600 text-sm">AI-powered error analysis grounded in repository &apos;{projectName}&apos;</p>
                  </div>
                </div>
                <div className="space-y-4">
                  <textarea
                    value={errorInput}
                    onChange={(e) => setErrorInput(e.target.value)}
                    placeholder="Paste your error message or stack trace..."
                    className="w-full h-40 px-4 py-3 bg-sky-50/75 border border-rose-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-rose-400 font-mono text-sm"
                  />
                  <button
                    onClick={analyzeError}
                    disabled={isAnalyzingError || !projectName}
                    className="w-full px-4 py-3 bg-gradient-to-r from-rose-100 via-orange-100 to-amber-100 border border-rose-300 text-slate-900 font-semibold rounded-xl hover:shadow-md transition disabled:opacity-50 cursor-pointer"
                  >
                    {isAnalyzingError ? "Analyzing..." : "Analyze Error"}
                  </button>
                  {errorAnalysis && (
                    <div className="p-4 rounded-xl bg-sky-50 border border-indigo-200 text-sm text-slate-900">
                      <FormattedText text={errorAnalysis.message} />
                    </div>
                  )}
                </div>
              </div>

              <FixPRPanel
                projectName={projectName}
                errorText={errorInput}
                geminiApiKey={geminiApiKey}
              />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="p-6 rounded-2xl bg-white/90 border border-indigo-200/80 shadow-sm">
                  <h3 className="text-lg font-semibold text-slate-900 mb-4 flex items-center gap-2">
                    <AlertCircle className="w-5 h-5 text-rose-600" />
                    Error History
                  </h3>
                  <div className="space-y-3 max-h-96 overflow-y-auto">
                    {errorHistory.length === 0 ? (
                      <div className="text-sm text-slate-600 text-center py-8">No errors analyzed yet</div>
                    ) : (
                      errorHistory.map((item, idx) => (
                        <div key={idx} className="p-3 bg-rose-50/75 border border-rose-200 rounded-xl">
                          <div className="text-xs text-rose-700 font-mono mb-1">{item.timestamp}</div>
                          <div className="text-xs text-slate-800 mb-1 font-mono">{item.error.substring(0, 100)}</div>
                          <div className="text-xs text-slate-700">{item.analysis.substring(0, 150)}...</div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="p-6 rounded-2xl bg-white/90 border border-indigo-200/80 shadow-sm">
                  <h3 className="text-lg font-semibold text-slate-900 mb-4">Quick Debugging Tips</h3>
                  <div className="space-y-3 text-xs text-slate-700">
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl">
                      Include full stack traces with file paths and line numbers.
                    </div>
                    <div className="p-3 bg-sky-50 border border-sky-200 rounded-xl">
                      Use Fix Mistake in Chat if the debugger misses a file so RL updates immediately.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Dependency Map Section */}
          {activeSection === "dependencies" && (
            <div className="p-6 rounded-2xl bg-white/90 border border-indigo-200/80 shadow-sm">
              <div className="flex items-center gap-3 mb-6">
                <GitBranch className="w-8 h-8 text-indigo-700" />
                <div className="flex-1">
                  <h2 className="text-2xl font-bold text-slate-900">
                    {projectName ? `Dependency Mapper — ${projectName}` : "Dependency Mapper"}
                  </h2>
                  <p className="text-slate-600 text-sm">
                    {projectName
                      ? `Visualize and analyze dependencies inside '${projectName}'`
                      : "Select or ingest a repository to inspect its dependency graph"}
                  </p>
                </div>
                {isLoadingDeps && (
                  <div className="w-6 h-6 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                )}
              </div>

              {!projectName ? (
                <div className="text-center py-8 text-slate-600 text-sm">
                  No repository selected yet. Browse{" "}
                  <button
                    type="button"
                    onClick={() => setActiveSection("github")}
                    className="text-indigo-700 font-semibold hover:underline cursor-pointer"
                  >
                    GitHub Repos
                  </button>{" "}
                  or ingest a repository first.
                </div>
              ) : dependencies ? (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                    <div className="p-4 bg-sky-50 border border-sky-200 rounded-xl">
                      <div className="text-3xl font-bold text-slate-900">{dependencies.total}</div>
                      <div className="text-sm text-slate-600">Total Dependencies</div>
                    </div>
                    <div className="p-4 bg-indigo-50 border border-indigo-200 rounded-xl">
                      <div className="text-3xl font-bold text-slate-900">{dependencies.direct}</div>
                      <div className="text-sm text-slate-600">Direct Dependencies</div>
                    </div>
                    <div className="p-4 bg-purple-50 border border-purple-200 rounded-xl">
                      <div className="text-3xl font-bold text-slate-900">{dependencies.transitive}</div>
                      <div className="text-sm text-slate-600">Transitive Estimate</div>
                    </div>
                  </div>

                  <div className="mb-6">
                    <DependencyGraph
                      dependencies={dependencies}
                      projectName={projectName}
                      onOpenFile={(target) => setDrawerTarget(target)}
                    />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="p-5 bg-sky-50/70 border border-indigo-100 rounded-xl">
                      <h3 className="font-semibold text-slate-900 mb-3">Production Dependencies</h3>
                      <div className="space-y-2 max-h-80 overflow-y-auto">
                        {dependencies.packages.map((pkg, idx) => (
                          <div key={idx} className="p-2.5 bg-white border border-indigo-100 rounded-lg flex justify-between">
                            <span className="text-sm font-medium text-slate-900">{pkg.name}</span>
                            <span className="text-xs text-indigo-700">{pkg.version}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="p-5 bg-emerald-50/70 border border-emerald-100 rounded-xl">
                      <h3 className="font-semibold text-slate-900 mb-3">Development Dependencies</h3>
                      <div className="space-y-2 max-h-80 overflow-y-auto">
                        {dependencies.dev_packages.map((pkg, idx) => (
                          <div key={idx} className="p-2.5 bg-white border border-emerald-100 rounded-lg flex justify-between">
                            <span className="text-sm font-medium text-slate-900">{pkg.name}</span>
                            <span className="text-xs text-emerald-700">{pkg.version}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                <div className="text-center py-8 text-slate-600">Loading dependencies...</div>
              )}
            </div>
          )}

          {/* GitHub Repositories Explorer */}
          {activeSection === "github" && (
            <GitHubReposPanel
              indexedProjects={mlStatus?.indexed_projects || []}
              oauthBanner={oauthNotice}
              onSelectProject={(targetProject) => {
                switchProject(targetProject);
                setActiveSection("analysis");
              }}
              onRepoIngested={(targetProject) => {
                switchProject(targetProject);
                setActiveSection("analysis");
              }}
            />
          )}

          {/* Activity Logs Section */}
          {activeSection === "logs" && (
            <div className="p-6 rounded-2xl bg-white/90 border border-indigo-200/80 shadow-sm">
              <div className="flex items-center gap-3 mb-6">
                <Activity className="w-8 h-8 text-indigo-700" />
                <div>
                  <h2 className="text-2xl font-bold text-slate-900">Activity Logs</h2>
                  <p className="text-slate-600 text-sm">Track ingestion, ML training, queries, and RL updates</p>
                </div>
              </div>
              <LogsPanel projectName={projectName} />
            </div>
          )}

          {/* Onboarding Guide Section */}
          {activeSection === "onboarding" && (
            <div className="p-6 rounded-2xl bg-white/90 border border-indigo-200/80 shadow-sm">
              <div className="flex items-center gap-3 mb-6">
                <BookOpen className="w-8 h-8 text-emerald-700" />
                <div>
                  <h2 className="text-2xl font-bold text-slate-900">Developer Onboarding — {projectName}</h2>
                  <p className="text-slate-600 text-sm">Interactive guides generated strictly from repository &apos;{projectName}&apos;</p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-4">
                  {[
                    { id: "overview", num: 1, title: "Project Overview", desc: `Structure, modules, and entry points of ${projectName}` },
                    { id: "setup", num: 2, title: "Setup Environment", desc: `Dependencies, manifests, and environment setup for ${projectName}` },
                    { id: "contribution", num: 3, title: "First Contribution", desc: `Key source files, components, and endpoints in ${projectName}` },
                  ].map((item) => (
                    <div key={item.id} className="p-4 bg-emerald-50/75 border border-emerald-200 rounded-xl">
                      <div className="flex items-center gap-3 mb-2">
                        <div className="w-7 h-7 bg-emerald-200 rounded-full flex items-center justify-center text-slate-900 font-bold text-xs">
                          {item.num}
                        </div>
                        <h3 className="font-semibold text-slate-900">{item.title}</h3>
                      </div>
                      <p className="text-sm text-slate-600">{item.desc}</p>
                      <button
                        onClick={() => startGuide(item.id)}
                        disabled={!projectName || isLoadingGuide}
                        className="mt-3 px-4 py-2 bg-white border border-emerald-300 text-slate-900 rounded-xl text-sm font-medium hover:bg-emerald-100 transition cursor-pointer disabled:opacity-50"
                      >
                        Start Guide
                      </button>
                    </div>
                  ))}
                </div>

                <div className="p-6 bg-sky-50/75 border border-indigo-200 rounded-xl">
                  <h3 className="font-semibold text-slate-900 mb-3">
                    {onboardingGuideResult ? onboardingGuideResult.title : "Generated Guide Output"}
                  </h3>
                  <div className="max-h-96 overflow-y-auto">
                    {onboardingGuideResult ? (
                      <FormattedText text={onboardingGuideResult.content} />
                    ) : (
                      <p className="text-sm text-slate-700">
                        Select any onboarding step on the left to generate a tailored guide.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Knowledge Base Section */}
          {activeSection === "knowledge" && (
            <div className="p-6 rounded-2xl bg-white/90 border border-indigo-200/80 shadow-sm">
              <div className="flex items-center gap-3 mb-6">
                <Database className="w-8 h-8 text-indigo-700" />
                <div>
                  <h2 className="text-2xl font-bold text-slate-900">
                    {projectName ? `Knowledge Base — ${projectName}` : "Knowledge Base"}
                  </h2>
                  <p className="text-slate-600 text-sm">
                    {projectName
                      ? `Semantic + TF-IDF + RL search scoped strictly to repository '${projectName}'`
                      : "Select or ingest a repository from GitHub Repos first"}
                  </p>
                </div>
              </div>

              <div className="flex gap-2 mb-6">
                <div className="relative flex-1">
                  <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-indigo-600" />
                  <input
                    type="text"
                    value={knowledgeSearch}
                    onChange={(e) => setKnowledgeSearch(e.target.value)}
                    onKeyPress={(e) => e.key === "Enter" && searchKnowledge()}
                    placeholder={projectName ? `Search repository '${projectName}'...` : "Select or ingest a repository first..."}
                    disabled={isSearchingKnowledge || !projectName}
                    className="w-full pl-12 pr-4 py-3 bg-sky-50/80 border border-indigo-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 disabled:opacity-50"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => searchKnowledge()}
                  disabled={isSearchingKnowledge || !knowledgeSearch.trim() || !projectName}
                  className="px-5 py-3 bg-gradient-to-r from-sky-200 to-indigo-200 border border-indigo-300 text-slate-900 font-semibold rounded-xl hover:shadow-md transition disabled:opacity-50 cursor-pointer"
                >
                  {isSearchingKnowledge ? "Searching..." : "Search"}
                </button>
              </div>

              {knowledgeResults && (
                <div className="p-5 rounded-xl mb-6 bg-sky-50 border border-indigo-200 text-sm text-slate-900">
                  <FormattedText text={knowledgeResults.message} />
                </div>
              )}

              {projectName && (
                <div className="space-y-3">
                  <h3 className="font-semibold text-slate-900">Quick Searches for {projectName}</h3>
                  {[
                    `What is the overall architecture and purpose of ${projectName}?`,
                    `What main routes, API endpoints, or entry points exist in ${projectName}?`,
                    `How are modules, components, dependencies, and configuration structured in ${projectName}?`,
                  ].map((query, idx) => (
                    <button
                      key={idx}
                      onClick={() => {
                        setKnowledgeSearch(query);
                        searchKnowledge(query);
                      }}
                      disabled={isSearchingKnowledge}
                      className="w-full p-4 bg-sky-50/80 border border-indigo-200 rounded-xl hover:bg-indigo-50 transition text-left cursor-pointer"
                    >
                      <div className="text-sm font-semibold text-slate-900">{query}</div>
                      <div className="text-xs text-slate-600 mt-0.5">Click to search</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Settings Section */}
          {activeSection === "settings" && (
            <div className="p-6 rounded-2xl bg-white/90 border border-indigo-200/80 shadow-sm">
              <div className="flex items-center gap-3 mb-6">
                <Settings className="w-8 h-8 text-indigo-700" />
                <div className="flex-1">
                  <h2 className="text-2xl font-bold text-slate-900">Settings &amp; Telemetry</h2>
                  <p className="text-slate-600 text-sm">Gemini, Local ML, Reinforcement Learning, and MongoDB status</p>
                </div>
                {isLoadingSettings && (
                  <div className="w-5 h-5 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                )}
              </div>

              <div className="space-y-6">
                <div className="p-5 bg-sky-50/75 border border-indigo-200 rounded-xl">
                  <h3 className="font-semibold text-slate-900 mb-3">AI &amp; ML Configuration</h3>
                  {settings && (
                    <div className="space-y-2.5 text-sm">
                      <div className="flex justify-between p-3 bg-white rounded-xl border border-indigo-100">
                        <span className="text-slate-600">Active LLM Provider</span>
                        <span className="font-semibold text-slate-900">
                          {settings.llm_provider} ({settings.gemini_configured || geminiApiKey ? settings.gemini_model : `fallback: ${settings.local_model_name}`})
                        </span>
                      </div>
                      <div className="flex justify-between p-3 bg-white rounded-xl border border-indigo-100">
                        <span className="text-slate-600">Gemini API Key Status</span>
                        <span className="font-semibold text-slate-900">
                          {settings.gemini_configured ? "Configured in .env" : geminiApiKey ? "Provided in Session" : "Not Set (using local LLM)"}
                        </span>
                      </div>
                      <div className="flex justify-between p-3 bg-white rounded-xl border border-indigo-100">
                        <span className="text-slate-600">Local Embedding Model</span>
                        <span className="font-semibold text-slate-900">{settings.local_embed_model}</span>
                      </div>
                      <div className="flex justify-between p-3 bg-white rounded-xl border border-indigo-100">
                        <span className="text-slate-600">
                          Active Project Index {mlStatus?.active_project || projectName ? `(${mlStatus?.active_project || projectName})` : ""}
                        </span>
                        <span className="font-semibold text-slate-900">
                          {projectName
                            ? `${mlStatus?.active_project_files ?? 0} files / ${mlStatus?.active_project_chunks ?? 0} chunks`
                            : "No project selected"}
                        </span>
                      </div>
                      {mlStatus?.training_report?.chunk_count && (
                        <div className="flex justify-between p-3 bg-white rounded-xl border border-indigo-100">
                          <span className="text-slate-600">Shared ML Training Dataset</span>
                          <span className="font-semibold text-slate-900">
                            {mlStatus.training_report.dataset_total_rows} samples / {mlStatus.training_report.chunk_count} local chunks
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {mlStatus?.rl_stats && (
                  <div className="p-5 bg-purple-50/75 border border-purple-200 rounded-xl">
                    <h3 className="font-semibold text-slate-900 mb-3">Reinforcement Learning (Mistake Learning)</h3>
                    <div className="space-y-2.5 text-sm">
                      <div className="flex justify-between p-3 bg-white rounded-xl border border-purple-100">
                        <span className="text-slate-600">RL Episodes (+ / -)</span>
                        <span className="font-semibold text-slate-900">
                          {mlStatus.rl_stats.total_feedback_episodes} ({mlStatus.rl_stats.positive_feedback} 👍 / {mlStatus.rl_stats.negative_feedback} 👎)
                        </span>
                      </div>
                      <div className="flex justify-between p-3 bg-white rounded-xl border border-purple-100">
                        <span className="text-slate-600">Learned Mistake Corrections</span>
                        <span className="font-semibold text-slate-900">{mlStatus.rl_stats.learned_corrections_count} lessons</span>
                      </div>
                      <div className="flex justify-between p-3 bg-white rounded-xl border border-purple-100">
                        <span className="text-slate-600">Tracked Chunk Q-Values</span>
                        <span className="font-semibold text-slate-900">{mlStatus.rl_stats.tracked_chunk_q_values}</span>
                      </div>
                    </div>
                  </div>
                )}

                <div className="p-5 bg-emerald-50/75 border border-emerald-200 rounded-xl">
                  <h3 className="font-semibold text-slate-900 mb-3">MongoDB &amp; Backend Server Configuration</h3>
                  <div className="space-y-2.5 text-sm">
                    <div className="flex justify-between p-3 bg-white rounded-xl border border-emerald-100">
                      <span className="text-slate-600">Auth Backend Mode</span>
                      <span className="font-semibold text-slate-900">
                        {authStatus?.mode || "local_dev_fallback"}
                      </span>
                    </div>
                    <div className="flex justify-between p-3 bg-white rounded-xl border border-emerald-100">
                      <span className="text-slate-600">Backend Runtime</span>
                      <span className="font-semibold text-slate-900">
                        {settings?.runtime === "nodejs" ? "Node.js (Express)" : settings?.status === "error" ? "Disconnected" : "Python (FastAPI)"}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-white rounded-xl border border-emerald-100">
                      <span className="text-slate-600">Backend Server Endpoint</span>
                      <select
                        aria-label="Backend Server Endpoint"
                        value={activeBackendUrl}
                        onChange={(e) => handleBackendTargetChange(e.target.value)}
                        className="px-3 py-1.5 rounded-lg bg-sky-50 border border-indigo-200 text-xs font-semibold text-slate-900 focus:outline-none focus:border-indigo-500 cursor-pointer"
                      >
                        {BACKEND_PRESETS.map((preset) => (
                          <option key={preset.id} value={preset.url}>
                            {preset.label}
                          </option>
                        ))}
                        {!BACKEND_PRESETS.some((p) => p.url === activeBackendUrl) && (
                          <option value={activeBackendUrl}>{activeBackendUrl}</option>
                        )}
                      </select>
                    </div>
                    {frontendServerInfo && (
                      <div className="flex justify-between p-3 bg-white rounded-xl border border-emerald-100">
                        <span className="text-slate-600">Frontend Node Server Proxy</span>
                        <span className="font-semibold text-slate-900">
                          {frontendServerInfo.api_prefix || "/api"} &rarr; {frontendServerInfo.node_backend_url}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                <CompanionAndWebhooksPanel projectName={projectName} />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Light Feedback Modal */}
      {showFeedback && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-white/60 backdrop-blur-md"
          onClick={() => setShowFeedback(false)}
        >
          <div
            className="bg-white border border-indigo-200 rounded-3xl p-8 max-w-md w-full mx-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl font-bold text-slate-900">Send Feedback</h2>
              <button onClick={() => setShowFeedback(false)} className="text-slate-600 hover:text-slate-900 cursor-pointer">
                <X className="w-6 h-6" />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-sm text-slate-700 mb-2 block font-medium">Rate your experience</label>
                <div className="flex gap-2 justify-center">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      onClick={() => setFeedbackRating(star)}
                      className={`text-3xl transition-all cursor-pointer ${
                        star <= feedbackRating ? "scale-110" : "opacity-35 hover:opacity-80"
                      }`}
                    >
                      ⭐
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-sm text-slate-700 mb-1 block font-medium">Category</label>
                <select
                  value={feedbackCategory}
                  onChange={(e) => setFeedbackCategory(e.target.value)}
                  className="w-full px-4 py-2 bg-sky-50 border border-indigo-200 rounded-xl text-slate-900 focus:outline-none"
                >
                  <option value="general">General Feedback</option>
                  <option value="bug">Bug Report</option>
                  <option value="feature">Feature Request</option>
                  <option value="ui">UI/UX Feedback</option>
                </select>
              </div>

              <div>
                <label className="text-sm text-slate-700 mb-1 block font-medium">Your Feedback</label>
                <textarea
                  value={feedbackText}
                  onChange={(e) => setFeedbackText(e.target.value)}
                  placeholder="Tell us what you think..."
                  className="w-full h-28 px-4 py-3 bg-sky-50 border border-indigo-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none resize-none"
                />
              </div>

              {feedbackStatus && (
                <div className="p-3 rounded-xl text-sm bg-sky-50 border border-indigo-200 text-slate-900">
                  {feedbackStatus.message}
                </div>
              )}

              <div className="flex gap-3">
                <button
                  onClick={() => setShowFeedback(false)}
                  className="flex-1 px-4 py-3 bg-slate-100 text-slate-900 rounded-xl hover:bg-slate-200 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSubmitFeedback}
                  disabled={!feedbackRating || !feedbackText.trim()}
                  className="flex-1 px-4 py-3 bg-gradient-to-r from-sky-200 to-indigo-200 border border-indigo-300 text-slate-900 font-semibold rounded-xl hover:shadow-md disabled:opacity-50 cursor-pointer"
                >
                  Submit
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <CodeViewerDrawer
        projectName={projectName}
        target={drawerTarget}
        onClose={() => setDrawerTarget(null)}
        geminiApiKey={geminiApiKey}
      />
    </main>
  );
}
