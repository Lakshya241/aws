import { useEffect, useState } from "react";
import { motion as Motion } from "framer-motion";
import { useNavigate } from "react-router-dom";
import {
  Zap,
  MessageSquare,
  Bug,
  GitBranch,
  Users,
  BookOpen,
  ArrowRight,
  Database,
  Cloud,
  Server,
  Layers,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import Navbar from "../components/Navbar";
import Hero3D from "../components/Hero3D";
import Landing3DCanvas from "../components/Landing3DCanvas";
import Scroll3DCard from "../components/Scroll3DCard";
import FeatureCard from "../components/FeatureCard";
import { useAuth } from "../context/AuthContext";

const features = [
  {
    icon: Database,
    title: "Project Ingestion & Analysis",
    description:
      "Automatically scan Git repositories, local directories, and HTML/React webpages to build a structured knowledge base.",
  },
  {
    icon: MessageSquare,
    title: "Context-Aware Q&A (Gemini + Local LLM)",
    description:
      "Ask intelligent questions about your repository using Gemini API or local Qwen2.5-Coder backed by FAISS semantic retrieval.",
  },
  {
    icon: Bug,
    title: "RL Mistake-Learning Debugger",
    description:
      "Analyze stack traces and teach the assistant directly from mistakes using Contextual Bandit & Q-Learning feedback.",
  },
  {
    icon: GitBranch,
    title: "Dependency Mapping & Impact",
    description:
      "Parse Python AST imports and Node.js packages to visualize dependency graphs and calculate change impact scores.",
  },
  {
    icon: Users,
    title: "New Developer Onboarding",
    description:
      "Accelerate team onboarding with instant project overviews, environment setup guides, and contribution walkthroughs.",
  },
  {
    icon: BookOpen,
    title: "Multi-Source Knowledge Base",
    description:
      "Combines 355+ codebase & webpage chunks with 1,597+ ML training samples and persistent mistake-correction memory.",
  },
];

const processSteps = [
  {
    step: "1. Ingest Code & Webpages",
    detail: "Clones GitHub repos or extracts local HTML/JSX webpages, Python files, and docs with line numbers.",
  },
  {
    step: "2. Build Expanded Dataset",
    detail: "Generates endpoint, component, and symbol knowledge cards plus a multi-source ML training set.",
  },
  {
    step: "3. Generate Local Embeddings",
    detail: "Encodes chunks into 384-dim semantic vectors via sentence-transformers/all-MiniLM-L6-v2 and FAISS.",
  },
  {
    step: "4. Ensemble ML + RL Ranking",
    detail: "Predicts query intent and applies UCB1 bandit & chunk Q-values to surface the sharpest context.",
  },
  {
    step: "5. Gemini / Local AI Answer",
    detail: "Synthesizes grounded explanations with exact file citations via Gemini API or local Qwen2.5-Coder.",
  },
  {
    step: "6. Learn from Feedback",
    detail: "User +1/-1 corrections update Q-tables, online SGD weights, and FAISS mistake memory immediately.",
  },
];

export default function Landing() {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const [scrollProgress, setScrollProgress] = useState(0);

  useEffect(() => {
    const handleScroll = () => {
      const docHeight = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      setScrollProgress(Math.min(1, Math.max(0, window.scrollY / docHeight)));
    };
    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  return (
    <main className="relative overflow-x-hidden bg-gradient-to-b from-sky-50 via-white to-indigo-50 text-slate-900">
      <Navbar />

      {/* 3D WebGL Scene + 3D Scroll Progress (Landing Page Only) */}
      <Landing3DCanvas scrollProgress={scrollProgress} />
      <div className="fixed top-[61px] left-0 right-0 z-40 h-1 bg-indigo-100/80 pointer-events-none">
        <div
          className="h-full bg-gradient-to-r from-sky-400 via-indigo-400 to-purple-400 transition-all duration-150"
          style={{ width: `${Math.max(3, scrollProgress * 100)}%` }}
        />
      </div>

      {/* Hero Section */}
      <section className="relative z-10 min-h-screen">
        <Hero3D />
      </section>

      {/* Detailed Project Explanation Section */}
      <section id="explanation" className="relative z-10 py-24 px-6">
        <div className="max-w-7xl mx-auto">
          <Motion.div
            className="text-center mb-14"
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7 }}
            viewport={{ once: true }}
          >
            <span className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-sky-100 border border-sky-200 text-slate-800 text-xs font-semibold mb-4">
              <Sparkles className="w-3.5 h-3.5 text-indigo-700" />
              Project Explanation
            </span>
            <h2 className="text-4xl md:text-5xl font-bold mb-5 bg-gradient-to-r from-sky-700 via-indigo-700 to-purple-700 bg-clip-text text-transparent">
              What Is DevSense?
            </h2>
            <p className="text-slate-700 text-lg max-w-3xl mx-auto leading-relaxed">
              Modern software projects spread business logic across frontend webpages, REST APIs, dependencies, and configuration files. DevSense turns any repository or local project into an interactive AI knowledge base so developers can understand architecture, debug errors, trace dependencies, and onboard in minutes instead of days.
            </p>
          </Motion.div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <Scroll3DCard className="p-7">
              <div className="w-11 h-11 rounded-xl bg-sky-100 border border-sky-200 flex items-center justify-center mb-4">
                <Layers className="w-5 h-5 text-indigo-700" />
              </div>
              <h3 className="text-xl font-bold text-slate-900 mb-2">Full-Stack Understanding</h3>
              <p className="text-slate-600 text-sm leading-relaxed">
                Parses React JSX/HTML webpages alongside FastAPI Python backend modules, extracting clean component summaries, route decorators, symbol definitions, and file trees with exact line numbers.
              </p>
            </Scroll3DCard>

            <Scroll3DCard delay={0.08} className="p-7">
              <div className="w-11 h-11 rounded-xl bg-indigo-100 border border-indigo-200 flex items-center justify-center mb-4">
                <Zap className="w-5 h-5 text-indigo-700" />
              </div>
              <h3 className="text-xl font-bold text-slate-900 mb-2">Hybrid ML + Gemini / Local AI</h3>
              <p className="text-slate-600 text-sm leading-relaxed">
                Combines FAISS vector search (`all-MiniLM-L6-v2`) with a trained `scikit-learn` ensemble classifier and Reinforcement Learning bandit to feed precise context to Gemini API or local `Qwen2.5-Coder`.
              </p>
            </Scroll3DCard>

            <Scroll3DCard delay={0.16} className="p-7">
              <div className="w-11 h-11 rounded-xl bg-emerald-100 border border-emerald-200 flex items-center justify-center mb-4">
                <ShieldCheck className="w-5 h-5 text-emerald-700" />
              </div>
              <h3 className="text-xl font-bold text-slate-900 mb-2">Mistake Learning &amp; MongoDB Auth</h3>
              <p className="text-slate-600 text-sm leading-relaxed">
                Every thumbs-up or mistake correction updates chunk Q-values, online SGD intent weights, and an episodic correction index, secured behind bcrypt + JWT authentication on MongoDB Atlas.
              </p>
            </Scroll3DCard>
          </div>
        </div>
      </section>

      {/* Features Section */}
      <section id="features" className="relative z-10 py-24 px-6">
        <div className="max-w-7xl mx-auto">
          <Motion.div
            className="text-center mb-16"
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7 }}
            viewport={{ once: true }}
          >
            <h2 className="text-4xl md:text-5xl font-bold mb-5 bg-gradient-to-r from-sky-700 via-indigo-700 to-purple-700 bg-clip-text text-transparent">
              Powerful Features
            </h2>
            <p className="text-slate-700 text-lg max-w-2xl mx-auto">
              Everything you need to analyze, debug, map dependencies, and onboard onto any codebase
            </p>
          </Motion.div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {features.map((feature, idx) => (
              <Scroll3DCard key={idx} delay={idx * 0.05} className="p-0 bg-transparent border-0 shadow-none">
                <FeatureCard {...feature} />
              </Scroll3DCard>
            ))}
          </div>
        </div>
      </section>

      {/* Architecture Section */}
      <section id="architecture" className="relative z-10 py-24 px-6">
        <div className="max-w-7xl mx-auto">
          <Motion.div
            className="text-center mb-12"
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7 }}
            viewport={{ once: true }}
          >
            <h2 className="text-4xl md:text-5xl font-bold mb-4 bg-gradient-to-r from-sky-700 to-indigo-700 bg-clip-text text-transparent">
              Modern System Architecture
            </h2>
            <p className="text-slate-700 text-lg max-w-2xl mx-auto">
              Clean React workspace connected to a FastAPI ML/RL backend on port 5000, FAISS indexes, Gemini API / local Qwen LLM, and MongoDB Atlas.
            </p>
          </Motion.div>

          <Scroll3DCard className="p-8 overflow-x-auto">
            <div className="flex items-center justify-between gap-4 min-w-max md:min-w-full">
              <ArchitectureBox icon={Cloud} label="React Light Frontend" />
              <ArrowRight className="w-6 h-6 text-indigo-600 flex-shrink-0" />
              <ArchitectureBox icon={Server} label="FastAPI API (Port 5000)" />
              <ArrowRight className="w-6 h-6 text-indigo-600 flex-shrink-0" />
              <div className="flex gap-3 flex-shrink-0">
                <ArchitectureBox icon={Database} label="FAISS Vector Store" small />
                <ArchitectureBox icon={Zap} label="Ensemble ML + RL" small />
                <ArchitectureBox icon={Brain} label="Gemini / Local LLM" small />
                <ArchitectureBox icon={Database} label="MongoDB Atlas" small />
              </div>
            </div>
          </Scroll3DCard>
        </div>
      </section>

      {/* Process Flow Section */}
      <section id="how-it-works" className="relative z-10 py-24 px-6">
        <div className="max-w-7xl mx-auto">
          <div className="text-center mb-14">
            <h2 className="text-4xl md:text-5xl font-bold mb-4 bg-gradient-to-r from-sky-700 to-purple-700 bg-clip-text text-transparent">
              How It Works
            </h2>
            <p className="text-slate-700 text-lg max-w-2xl mx-auto">
              A six-stage pipeline from raw repository files and webpages to grounded, self-improving explanations.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {processSteps.map((item, idx) => (
              <Scroll3DCard key={idx} delay={idx * 0.06} className="p-6">
                <div className="flex items-center gap-3 mb-3">
                  <div className="w-10 h-10 rounded-full bg-gradient-to-br from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 flex items-center justify-center shadow-sm">
                    <Zap className="w-4 h-4 text-indigo-700" />
                  </div>
                  <h3 className="font-bold text-slate-900 text-base">{item.step}</h3>
                </div>
                <p className="text-sm text-slate-600 leading-relaxed">{item.detail}</p>
              </Scroll3DCard>
            ))}
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section className="relative z-10 py-24 px-6">
        <div className="max-w-4xl mx-auto text-center">
          <Scroll3DCard className="p-10 md:p-12">
            <h2 className="text-4xl md:text-5xl font-bold mb-6 bg-gradient-to-r from-sky-700 to-purple-700 bg-clip-text text-transparent">
              Ready to Transform Your Codebase?
            </h2>
            <p className="text-slate-700 text-lg mb-8 max-w-2xl mx-auto">
              Sign in or register to open the clean DevSense dashboard, ask questions with Gemini or local AI, and explore dependencies.
            </p>
            <div className="flex flex-wrap justify-center gap-4">
              <Motion.button
                onClick={() => navigate(isAuthenticated ? "/app" : "/register")}
                className="px-8 py-4 bg-gradient-to-r from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 text-slate-900 font-semibold rounded-2xl shadow-md hover:shadow-xl cursor-pointer"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
              >
                {isAuthenticated ? "Open Dashboard" : "Get Started"}
              </Motion.button>
              {!isAuthenticated && (
                <Motion.button
                  onClick={() => navigate("/login")}
                  className="px-8 py-4 bg-white border border-indigo-200 text-slate-900 font-semibold rounded-2xl shadow-sm hover:bg-indigo-50 cursor-pointer"
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.95 }}
                >
                  Sign In
                </Motion.button>
              )}
            </div>
          </Scroll3DCard>
        </div>
      </section>

      {/* Full 4-Column Light Footer */}
      <footer className="relative z-10 border-t border-indigo-200/75 py-12 px-6 bg-white/90 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-8 mb-10 text-left">
            <div>
              <h3 className="text-slate-900 font-semibold mb-4">Project</h3>
              <ul className="space-y-2 text-slate-600 text-sm">
                <li><a href="#explanation" className="hover:text-slate-900 transition">Explanation</a></li>
                <li><a href="#features" className="hover:text-slate-900 transition">Features</a></li>
                <li><a href="#architecture" className="hover:text-slate-900 transition">Architecture</a></li>
              </ul>
            </div>
            <div>
              <h3 className="text-slate-900 font-semibold mb-4">Workflow</h3>
              <ul className="space-y-2 text-slate-600 text-sm">
                <li><a href="#how-it-works" className="hover:text-slate-900 transition">How It Works</a></li>
                <li><button onClick={() => navigate("/app")} className="hover:text-slate-900 transition cursor-pointer">Workspace</button></li>
                <li><button onClick={() => navigate("/login")} className="hover:text-slate-900 transition cursor-pointer">Login</button></li>
              </ul>
            </div>
            <div>
              <h3 className="text-slate-900 font-semibold mb-4">AI Engine</h3>
              <ul className="space-y-2 text-slate-600 text-sm">
                <li>Gemini API + Local Qwen</li>
                <li>FAISS + MiniLM Embeddings</li>
                <li>RL Mistake Learning</li>
              </ul>
            </div>
            <div>
              <h3 className="text-slate-900 font-semibold mb-4">Backend</h3>
              <ul className="space-y-2 text-slate-600 text-sm">
                <li>FastAPI (Port 5000)</li>
                <li>MongoDB Atlas Auth</li>
                <li>scikit-learn Ensemble</li>
              </ul>
            </div>
          </div>
          <div className="border-t border-indigo-100 pt-6 text-center text-slate-600 text-sm">
            <p>&copy; 2026 DevSense AI. All rights reserved.</p>
          </div>
        </div>
      </footer>
    </main>
  );
}

function ArchitectureBox(props) {
  const { icon: IconComponent, label, small = false } = props;
  return (
    <Motion.div
      className={`flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sky-50/90 border border-indigo-200 shadow-sm ${
        small ? "flex-col px-3 py-3" : ""
      }`}
      whileHover={{ y: -4 }}
    >
      <IconComponent className={`${small ? "w-4 h-4" : "w-5 h-5"} text-indigo-700`} />
      <span className={`text-slate-900 font-semibold ${small ? "text-xs text-center" : "text-sm"}`}>{label}</span>
    </Motion.div>
  );
}

function Brain(props) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M9 3a3 3 0 0 1 3 3v1a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h3z" />
      <path d="M15 3a3 3 0 0 1 3 3v1a3 3 0 0 1-3 3h-3a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h3z" />
      <path d="M9 9v12a3 3 0 0 0 3 3h0a3 3 0 0 0 3-3V9" />
      <path d="M12 12v3" />
      <path d="M9 18h6" />
    </svg>
  );
}
