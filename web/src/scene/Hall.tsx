import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer, ToneMapping, Vignette } from '@react-three/postprocessing';
import { ToneMappingMode } from 'postprocessing';
import { useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import * as THREE from 'three';
import { floorMaterial } from '../shaders/floor';
import { glowMaterial } from '../shaders/fx';
import { useStore } from '../state/store';
import { CameraRig } from './CameraRig';
import { view } from './drag';
import { CastingFloor } from './CastingFloor';
import { Channels } from './Channels';
import { Crucibles } from './Crucibles';
import { Director, Driver, Projector } from './Director';
import { Droplets } from './Droplets';
import { Labels } from './Labels';
import { stations, type Layout } from './layout';
import { orbit, wake } from './live';
import { createModel, type SceneModel } from './model';
import { Sparks } from './Sparks';

export default function Hall() {
  const schema = useStore((s) => s.schema);
  const layout = useStore((s) => s.layout);
  const low = useStore((s) => s.low);
  const reduced = useStore((s) => s.reducedMotion);
  const model = useMemo(() => {
    const current = useStore.getState().layout;
    return schema && current ? createModel(schema, current) : null;
    // Dragging a table changes the layout but not the frame: the model is kept and only moved.
  }, [schema, layout?.bounds]); // eslint-disable-line react-hooks/exhaustive-deps
  const drag = useOrbit();

  return (
    <div className="hall" {...drag}>
      <Canvas
        frameloop="demand"
        dpr={low ? 1 : [1, 1.5]}
        camera={{ fov: 35, near: 0.5, far: 600, position: [0, 30, 40] }}
        gl={{ antialias: true, powerPreference: 'high-performance', toneMapping: THREE.ACESFilmicToneMapping }}
        aria-hidden="true"
      >
        <color attach="background" args={['#141211']} />
        <Driver />
        {model && layout && schema && (
          <>
            <Director model={model} layout={layout} />
            <CameraRig layout={layout} model={model} />
            <Floor layout={layout} />
            <Channels model={model} layout={layout} />
            <Crucibles model={model} schema={schema} low={low} />
            <Droplets layout={layout} low={low} />
            <CastingFloor layout={layout} />
            {!low && !reduced && <Sparks model={model} layout={layout} />}
            {low && <Glows model={model} />}
            <Projector />
          </>
        )}
        {!low && (
          <EffectComposer multisampling={4}>
            <Bloom mipmapBlur intensity={0.7} luminanceThreshold={0.85} luminanceSmoothing={0.2} radius={0.7} />
            <Vignette offset={0.25} darkness={0.45} />
            <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
          </EffectComposer>
        )}
        <Ready />
      </Canvas>
      <Labels />
    </div>
  );
}

/** Marks the page once a real frame has been drawn; screenshots and tests wait on it. */
function Ready() {
  const gl = useThree((s) => s.gl);
  const get = useThree((s) => s.get);
  useEffect(() => {
    view.element = gl.domElement;
    view.camera = get().camera;
  }, [gl, get]);
  const count = useRef(0);
  useFrame(() => {
    // scripts/fps.mjs gives an array to record real rendered frames; otherwise this does nothing.
    (window as { __frameLog?: number[] }).__frameLog?.push(performance.now());
    if (useStore.getState().schema && ++count.current === 3) document.documentElement.dataset.hall = 'ready';
  });
  useEffect(() => {
    const lost = (e: Event) => e.preventDefault();
    gl.domElement.addEventListener('webglcontextlost', lost);
    return () => gl.domElement.removeEventListener('webglcontextlost', lost);
  }, [gl]);
  return null;
}

function Floor({ layout }: { layout: Layout }) {
  const material = useMemo(floorMaterial, []);
  useEffect(() => () => material.dispose(), [material]);
  const b = layout.bounds;
  const front = stations(b).bed.z + 3;
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + front) / 2;
  material.uniforms.uCentre.value = [cx, cz];
  material.uniforms.uExtent.value = [(b.maxX - b.minX) / 2 + 8, (front - b.minZ) / 2 + 7];
  return (
    <mesh material={material} rotation-x={-Math.PI / 2} position={[cx, 0, cz]}>
      <planeGeometry args={[220, 180]} />
    </mesh>
  );
}

/** Low quality has no bloom; a soft sprite over each melt stands in for it. */
function Glows({ model }: { model: SceneModel }) {
  const { geometry, material } = useMemo(() => {
    const n = model.tables.length;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(model.tables.flatMap((t) => [t.x, 1.6, t.z])), 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(n), 1));
    return { geometry: g, material: glowMaterial() };
  }, [model]);
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  const height = useThree((s) => s.size.height);
  useFrame(() => {
    material.uniforms.uScale.value = height / 0.63;
    const colour = geometry.getAttribute('aColor');
    const size = geometry.getAttribute('aSize');
    model.tables.forEach((t, i) => {
      const k = 0.03 + t.heat * t.heat * 0.22;
      colour.setXYZ(i, k, k * 0.3, k * 0.05);
      size.setX(i, t.fill > 0 ? 4.2 * t.appear : 0);
    });
    colour.needsUpdate = size.needsUpdate = true;
  });
  return <points geometry={geometry} material={material} frustumCulled={false} renderOrder={7} />;
}

/** Drag to turn the hall a little, wheel or pinch to move closer. */
function useOrbit() {
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  return {
    onPointerDown: (e: ReactPointerEvent) => {
      if ((e.target as HTMLElement).tagName === 'CANVAS' && !orbit.dragging) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    },
    onPointerMove: (e: ReactPointerEvent) => {
      wake();
      const previous = pointers.current.get(e.pointerId);
      if (!previous || !e.buttons || orbit.dragging) return;
      const others = [...pointers.current].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
      if (others.length) {
        const before = Math.hypot(previous.x - others[0].x, previous.y - others[0].y);
        const after = Math.hypot(e.clientX - others[0].x, e.clientY - others[0].y);
        if (after > 10) orbit.zoom = Math.min(1.6, Math.max(0.45, (orbit.zoom * before) / after));
      } else orbit.azimuth = Math.min(0.7, Math.max(-0.7, orbit.azimuth - (e.clientX - previous.x) * 0.003));
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    },
    onPointerUp: (e: ReactPointerEvent) => void pointers.current.delete(e.pointerId),
    onPointerCancel: (e: ReactPointerEvent) => void pointers.current.delete(e.pointerId),
    onWheel: (e: { deltaY: number }) => {
      wake();
      orbit.zoom = Math.min(1.6, Math.max(0.45, orbit.zoom * Math.exp(e.deltaY * 0.0009)));
    },
    onDoubleClick: () => {
      orbit.azimuth = 0;
      orbit.zoom = 1;
    },
  };
}
