import { Canvas, useFrame } from "@react-three/fiber";
import { Float, MeshDistortMaterial, Sparkles } from "@react-three/drei";
import { useRef } from "react";

function RotatingMesh({ position, color, scale, speed = 1 }) {
  const meshRef = useRef();

  useFrame((_, delta) => {
    if (meshRef.current) {
      meshRef.current.rotation.x += delta * 0.25 * speed;
      meshRef.current.rotation.y += delta * 0.4 * speed;
    }
  });

  return (
    <Float speed={1.8 * speed} rotationIntensity={0.8} floatIntensity={1.2}>
      <mesh ref={meshRef} position={position} scale={scale}>
        <icosahedronGeometry args={[1, 2]} />
        <MeshDistortMaterial
          color={color}
          emissive={color}
          emissiveIntensity={0.22}
          distort={0.35}
          speed={2.2}
          roughness={0.2}
          transparent
          opacity={0.72}
        />
      </mesh>
    </Float>
  );
}

function FloatingRing({ position, color, scale }) {
  const ringRef = useRef();
  useFrame((_, delta) => {
    if (ringRef.current) {
      ringRef.current.rotation.x += delta * 0.35;
      ringRef.current.rotation.z += delta * 0.25;
    }
  });
  return (
    <mesh ref={ringRef} position={position} scale={scale}>
      <torusGeometry args={[1.4, 0.08, 20, 72]} />
      <meshStandardMaterial color={color} transparent opacity={0.55} />
    </mesh>
  );
}

export default function FloatingShapes() {
  return (
    <Canvas className="w-full h-full pointer-events-none" camera={{ position: [0, 0, 6], fov: 50 }}>
      <color attach="background" args={["#f5f8ff"]} />
      <ambientLight intensity={1.2} />
      <directionalLight position={[8, 8, 8]} intensity={0.9} color="#ffffff" />
      <pointLight position={[-6, 4, 5]} intensity={0.7} color="#7dd3fc" />
      <pointLight position={[6, -4, 5]} intensity={0.7} color="#c4b5fd" />

      <RotatingMesh position={[-2.6, 1.3, -2]} color="#7dd3fc" scale={1.15} speed={1.1} />
      <RotatingMesh position={[2.6, -1.1, -1.6]} color="#c4b5fd" scale={0.95} speed={1.3} />
      <RotatingMesh position={[0.2, 0.3, -3.5]} color="#6ee7b7" scale={1.4} speed={0.85} />
      <FloatingRing position={[-1.4, -1.4, -2.5]} color="#93c5fd" scale={1.1} />
      <FloatingRing position={[2.2, 1.6, -3]} color="#a5b4fc" scale={0.9} />
      <Sparkles count={45} scale={12} size={3.5} speed={0.35} opacity={0.5} color="#6366f1" />
    </Canvas>
  );
}
