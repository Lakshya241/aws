import { motion as Motion } from "framer-motion";

export default function FeatureCard(props) {
  const { icon: IconComponent, title, description } = props;
  return (
    <div className="perspective-3d">
      <Motion.div
        className="group relative p-6 rounded-2xl overflow-hidden cursor-pointer bg-white/85 backdrop-blur-xl border border-indigo-200/80 shadow-[0_14px_35px_rgba(99,102,241,0.10)] hover:shadow-[0_22px_50px_rgba(56,189,248,0.22)] transition-all duration-300"
        style={{ transformStyle: "preserve-3d" }}
        whileHover={{ y: -10, rotateX: 6, rotateY: -5, scale: 1.02 }}
        transition={{ type: "spring", stiffness: 260, damping: 22 }}
      >
        <div className="absolute inset-0 bg-gradient-to-br from-sky-100/60 via-white/30 to-purple-100/60 opacity-0 group-hover:opacity-100 transition-opacity duration-300 rounded-2xl" />

        <div className="relative z-10" style={{ transform: "translateZ(18px)" }}>
          <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 flex items-center justify-center mb-4 shadow-sm">
            <IconComponent className="w-6 h-6 text-indigo-700" />
          </div>
          <h3 className="text-lg font-semibold text-slate-900 mb-2">{title}</h3>
          <p className="text-slate-600 text-sm leading-relaxed">{description}</p>
        </div>
      </Motion.div>
    </div>
  );
}
