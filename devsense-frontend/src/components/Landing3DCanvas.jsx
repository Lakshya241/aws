import { Component, useMemo, useRef } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Float, MeshDistortMaterial, MeshWobbleMaterial, Sparkles } from "@react-three/drei";
import * as THREE from "three";

class WebGLErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-br from-sky-50 via-white to-indigo-100" />
      );
    }
    return this.props.children;
  }
}

function ScrollCameraRig({ scrollProgress }) {
  const { camera, pointer } = useThree();
  const targetPos = useMemo(() => new THREE.Vector3(), []);

  useFrame((_, delta) => {
    const s = Math.max(0, Math.min(1, scrollProgress || 0));
    const camX = Math.sin(s * Math.PI * 2) * 2.5 + pointer.x * 1.1;
    const camY = (0.5 - s) * 3.4 + pointer.y * 0.7;
    const camZ = 9.4 - s * 8.5;

    targetPos.set(camX, camY, camZ);
    camera.position.lerp(targetPos, Math.min(1, delta * 3.5));
    camera.lookAt(0, (0.5 - s) * 0.8, -2.5);
  });

  return null;
}

function NeuralCrystalCore({ scrollProgress }) {
  const groupRef = useRef();
  const ring1Ref = useRef();
  const ring2Ref = useRef();
  const ring3Ref = useRef();

  useFrame((state, delta) => {
    const t = state.clock.getElapsedTime();
    const s = scrollProgress || 0;
    const speedBoost = 1 + s * 2.6;

    if (groupRef.current) {
      groupRef.current.rotation.y += delta * 0.35 * speedBoost;
      groupRef.current.rotation.x = Math.sin(t * 0.4 + s * 3) * 0.35;
      groupRef.current.position.y = Math.sin(t * 0.8) * 0.25;
    }
    if (ring1Ref.current) {
      ring1Ref.current.rotation.x += delta * 0.7 * speedBoost;
      ring1Ref.current.rotation.z += delta * 0.4;
    }
    if (ring2Ref.current) {
      ring2Ref.current.rotation.y -= delta * 0.85 * speedBoost;
      ring2Ref.current.rotation.x += delta * 0.3;
    }
    if (ring3Ref.current) {
      ring3Ref.current.rotation.z -= delta * 0.6 * speedBoost;
      ring3Ref.current.rotation.y += delta * 0.45;
    }
  });

  return (
    <group ref={groupRef} position={[2.4, 0.2, -1.6]}>
      <mesh>
        <torusKnotGeometry args={[1.05, 0.32, 120, 24]} />
        <MeshDistortMaterial
          color="#60a5fa"
          emissive="#818cf8"
          emissiveIntensity={0.22}
          roughness={0.18}
          metalness={0.25}
          distort={0.3}
          speed={2.2}
          transparent
          opacity={0.78}
        />
      </mesh>

      <mesh scale={2.1}>
        <icosahedronGeometry args={[1, 1]} />
        <meshStandardMaterial color="#818cf8" wireframe transparent opacity={0.38} />
      </mesh>

      <mesh ref={ring1Ref} scale={2.45}>
        <torusGeometry args={[1, 0.025, 16, 80]} />
        <meshStandardMaterial color="#38bdf8" transparent opacity={0.65} />
      </mesh>
      <mesh ref={ring2Ref} scale={2.85} rotation={[Math.PI / 3, 0.4, 0]}>
        <torusGeometry args={[1, 0.02, 16, 80]} />
        <meshStandardMaterial color="#c084fc" transparent opacity={0.55} />
      </mesh>
      <mesh ref={ring3Ref} scale={3.25} rotation={[0.3, Math.PI / 4, 0.8]}>
        <torusGeometry args={[1, 0.018, 16, 80]} />
        <meshStandardMaterial color="#34d399" transparent opacity={0.5} />
      </mesh>
    </group>
  );
}

function ScrollTunnelNodes({ scrollProgress }) {
  const nodesRef = useRef();
  const nodes = useMemo(() => {
    const palette = ["#7dd3fc", "#a5b4fc", "#c4b5fd", "#6ee7b7", "#93c5fd", "#f9a8d4"];
    return Array.from({ length: 18 }, (_, i) => {
      const angle = i * 0.9;
      const radius = 3.2 + (i % 4) * 1.1;
      return {
        id: i,
        position: [Math.cos(angle) * radius, Math.sin(angle) * radius * 0.75, 3 - i * 0.95],
        scale: 0.25 + (i % 3) * 0.14,
        color: palette[i % palette.length],
        shape: i % 3,
      };
    });
  }, []);

  useFrame((_, delta) => {
    if (nodesRef.current) {
      nodesRef.current.rotation.z += delta * (0.12 + (scrollProgress || 0) * 0.55);
    }
  });

  return (
    <group ref={nodesRef}>
      {nodes.map((node) => (
        <Float key={node.id} speed={2.2} rotationIntensity={1.4} floatIntensity={1.5}>
          <mesh position={node.position} scale={node.scale}>
            {node.shape === 0 && <octahedronGeometry args={[1, 0]} />}
            {node.shape === 1 && <boxGeometry args={[1.3, 1.3, 1.3]} />}
            {node.shape === 2 && <icosahedronGeometry args={[1, 0]} />}
            <MeshWobbleMaterial
              color={node.color}
              emissive={node.color}
              emissiveIntensity={0.18}
              factor={0.25}
              speed={1.8}
              roughness={0.25}
              transparent
              opacity={0.78}
            />
          </mesh>
        </Float>
      ))}
    </group>
  );
}

export default function Landing3DCanvas({ scrollProgress = 0 }) {
  return (
    <WebGLErrorBoundary>
      <div className="fixed inset-0 z-0 pointer-events-none">
        <Canvas dpr={[1, 1.5]} camera={{ position: [0, 0, 9.4], fov: 50 }}>
          <color attach="background" args={["#f3f7ff"]} />
          <fog attach="fog" args={["#f3f7ff", 8, 25]} />

          <ambientLight intensity={1.15} />
          <directionalLight position={[8, 10, 8]} intensity={1.1} color="#ffffff" />
          <pointLight position={[-6, 4, 6]} intensity={0.9} color="#7dd3fc" />
          <pointLight position={[6, -5, 4]} intensity={0.8} color="#c4b5fd" />

          <ScrollCameraRig scrollProgress={scrollProgress} />
          <NeuralCrystalCore scrollProgress={scrollProgress} />
          <ScrollTunnelNodes scrollProgress={scrollProgress} />
          <Sparkles count={75} scale={16} size={4.5} speed={0.45} opacity={0.55} color="#6366f1" />
        </Canvas>
      </div>
    </WebGLErrorBoundary>
  );
}
