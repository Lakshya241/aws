import { useRef } from "react";
import { motion as Motion, useMotionValue, useScroll, useSpring, useTransform } from "framer-motion";

export default function Scroll3DCard({
  children,
  className = "",
  delay = 0,
  intensity = 1,
}) {
  const cardRef = useRef(null);

  // Scroll-driven 3D kinematics synced to Landing page window scroll.
  const { scrollYProgress } = useScroll({
    target: cardRef,
    offset: ["start end", "end start"],
  });

  const rawRotateX = useTransform(
    scrollYProgress,
    [0, 0.25, 0.5, 0.75, 1],
    [16 * intensity, 4 * intensity, 0, -4 * intensity, -14 * intensity]
  );
  const rawScale = useTransform(scrollYProgress, [0, 0.22, 0.8, 1], [0.92, 1, 1, 0.94]);
  const rawY = useTransform(scrollYProgress, [0, 0.25, 0.75, 1], [28, 0, 0, -20]);
  const rawOpacity = useTransform(scrollYProgress, [0, 0.14, 0.88, 1], [0.7, 1, 1, 0.75]);

  const scrollRotateX = useSpring(rawRotateX, { stiffness: 160, damping: 24 });
  const scale = useSpring(rawScale, { stiffness: 180, damping: 26 });
  const y = useSpring(rawY, { stiffness: 180, damping: 26 });

  const mouseX = useMotionValue(0);
  const mouseY = useMotionValue(0);
  const hoverRotateX = useSpring(useTransform(mouseY, [-180, 180], [6, -6]), {
    stiffness: 220,
    damping: 22,
  });
  const hoverRotateY = useSpring(useTransform(mouseX, [-260, 260], [-6, 6]), {
    stiffness: 220,
    damping: 22,
  });

  const combinedRotateX = useTransform([scrollRotateX, hoverRotateX], ([s, h]) => s + h);

  const handleMouseMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    mouseX.set(e.clientX - rect.left - rect.width / 2);
    mouseY.set(e.clientY - rect.top - rect.height / 2);
  };

  const handleMouseLeave = () => {
    mouseX.set(0);
    mouseY.set(0);
  };

  return (
    <div ref={cardRef} className="perspective-3d">
      <Motion.div
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        style={{
          rotateX: combinedRotateX,
          rotateY: hoverRotateY,
          scale,
          y,
          opacity: rawOpacity,
          transformStyle: "preserve-3d",
        }}
        initial={{ opacity: 0, y: 24, rotateX: 12 }}
        whileInView={{ opacity: 1, y: 0, rotateX: 0 }}
        viewport={{ once: true }}
        transition={{ duration: 0.45, delay }}
        className={`relative rounded-2xl backdrop-blur-2xl bg-white/85 border border-indigo-200/75 shadow-[0_18px_45px_rgba(99,102,241,0.12)] hover:shadow-[0_24px_60px_rgba(56,189,248,0.22)] transition-shadow duration-300 ${className}`}
      >
        <div style={{ transform: "translateZ(12px)" }}>{children}</div>
      </Motion.div>
    </div>
  );
}
