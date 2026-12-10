import { motion as Motion } from "framer-motion";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

export default function Hero3D() {
  const [mousePosition, setMousePosition] = useState({ x: 0, y: 0 });
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();

  useEffect(() => {
    const handleMouseMove = (e) => {
      setMousePosition({
        x: (e.clientX / window.innerWidth) * 24 - 12,
        y: (e.clientY / window.innerHeight) * 24 - 12,
      });
    };

    window.addEventListener("mousemove", handleMouseMove);
    return () => window.removeEventListener("mousemove", handleMouseMove);
  }, []);

  const shapes = [
    { top: "10%", left: "8%", size: "320px", color: "from-sky-200/60 to-indigo-200/50" },
    { top: "58%", right: "8%", size: "240px", color: "from-emerald-200/50 to-cyan-200/50" },
    { top: "28%", right: "18%", size: "260px", color: "from-purple-200/55 to-pink-200/45" },
  ];

  return (
    <div className="relative w-full min-h-screen overflow-hidden text-slate-900">
      {/* Mouse-reactive soft light aura */}
      {shapes.map((shape, idx) => (
        <Motion.div
          key={idx}
          className={`absolute rounded-full blur-3xl bg-gradient-to-r ${shape.color} pointer-events-none`}
          style={{
            width: shape.size,
            height: shape.size,
            top: shape.top,
            left: shape.left,
            right: shape.right,
          }}
          animate={{ x: mousePosition.x, y: mousePosition.y }}
          transition={{ type: "spring", stiffness: 50, damping: 30 }}
        />
      ))}

      {/* Subtle light grid */}
      <div className="absolute inset-0 bg-[linear-gradient(rgba(99,102,241,.06)_1px,transparent_1px),linear-gradient(90deg,rgba(99,102,241,.06)_1px,transparent_1px)] bg-[size:48px_48px] [mask-image:radial-gradient(ellipse_at_center,black_0%,transparent_75%)] pointer-events-none" />

      {/* 3D Perspective Hero Content */}
      <div className="relative z-10 min-h-screen flex items-center justify-center px-6 pt-20 pb-12 perspective-3d">
        <Motion.div
          className="text-center max-w-4xl p-8 md:p-12 rounded-3xl bg-white/80 backdrop-blur-2xl border border-indigo-200/80 shadow-[0_24px_80px_rgba(99,102,241,0.16)]"
          style={{ transformStyle: "preserve-3d" }}
          animate={{
            rotateX: -mousePosition.y * 0.25,
            rotateY: mousePosition.x * 0.25,
          }}
          transition={{ type: "spring", stiffness: 120, damping: 24 }}
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
        >
          <Motion.h1
            className="text-5xl md:text-7xl font-extrabold mb-6 bg-gradient-to-r from-sky-700 via-indigo-700 to-purple-700 bg-clip-text text-transparent"
            style={{ transform: "translateZ(30px)" }}
          >
            DevSense AI
          </Motion.h1>

          <p className="text-2xl md:text-3xl text-slate-800 mb-6 font-medium leading-relaxed">
            Context-aware intelligence for
            <span className="block bg-gradient-to-r from-indigo-700 to-purple-700 bg-clip-text text-transparent mt-1 font-semibold">
              real-world codebases &amp; local webpages
            </span>
          </p>

          <p className="max-w-2xl mx-auto mb-10 text-slate-700 text-lg leading-relaxed">
            DevSense ingests full project codebases, local HTML/React webpages, folder structures, logs, and dependencies to provide project-specific debugging, impact analysis, and onboarding assistance. Powered by Gemini API + local ML &amp; Reinforcement Learning, we transform your repository into an intelligent self-improving knowledge base.
          </p>

          <div className="flex flex-wrap items-center justify-center gap-4">
            <Motion.button
              onClick={() => navigate(isAuthenticated ? "/app" : "/login")}
              className="px-8 py-4 bg-gradient-to-r from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 text-slate-900 font-semibold rounded-2xl shadow-md hover:shadow-xl cursor-pointer"
              whileHover={{ scale: 1.05, y: -2 }}
              whileTap={{ scale: 0.96 }}
            >
              {isAuthenticated ? "Enter Platform" : "Login to Enter Platform"}
            </Motion.button>
            {!isAuthenticated && (
              <Motion.button
                onClick={() => navigate("/register")}
                className="px-8 py-4 bg-white/95 border border-indigo-200 text-slate-900 font-semibold rounded-2xl shadow-sm hover:bg-indigo-50 cursor-pointer"
                whileHover={{ scale: 1.05, y: -2 }}
                whileTap={{ scale: 0.96 }}
              >
                Create Account
              </Motion.button>
            )}
          </div>
        </Motion.div>
      </div>
    </div>
  );
}
