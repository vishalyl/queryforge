import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { channelMaterial, channelUniforms, MAX_EDGES, spillMaterial } from '../shaders/channel';
import { ironMaterial } from '../shaders/iron';
import { useStore } from '../state/store';
import { along, merge, ribbon, withWear } from './geometry';
import type { Layout } from './layout';
import { clock } from './live';
import type { SceneModel } from './model';
import { buildRunner, runnerFront } from './runner';

const RUNNER = MAX_EDGES - 1;
const m = new THREE.Matrix4();
const q = new THREE.Quaternion();
const up = new THREE.Vector3(0, 1, 0);
const v = new THREE.Vector3();
const one = new THREE.Vector3(1, 1, 1);

export function Channels({ model, layout }: { model: SceneModel; layout: Layout }) {
  const uniforms = useMemo(channelUniforms, []);
  const materials = useMemo(() => ({ cut: channelMaterial(uniforms), spill: spillMaterial(uniforms), iron: ironMaterial('#3a3d40', 0.4) }), [uniforms]);
  const pour = useStore((s) => s.pour);

  const geometry = useMemo(() => {
    const edges = model.edges.slice(0, MAX_EDGES - 1);
    const make = (width: number, y: number) => {
      const parts = edges.map((e, i) => ribbon(layout.channels.get(e.id) ?? [], width, y + (i % 7) * 0.0012, i, e.edge.inferred));
      return parts.length ? merge(parts) : null;
    };
    return { cut: make(0.74, 0.02), spill: make(2.8, 0.012) };
  }, [model, layout]);

  const runner = useMemo(() => (pour ? buildRunner(pour, layout) : null), [pour, layout]);
  const runnerGeometry = useMemo(
    () => (runner ? { cut: ribbon(runner.points, 0.86, 0.035, RUNNER, false), spill: ribbon(runner.points, 3.2, 0.016, RUNNER, false) } : null),
    [runner],
  );
  useEffect(() => () => { runnerGeometry?.cut.dispose(); runnerGeometry?.spill.dispose(); }, [runnerGeometry]);
  useEffect(() => () => { geometry.cut?.dispose(); geometry.spill?.dispose(); }, [geometry]);
  useEffect(() => () => Object.values(materials).forEach((x) => x.dispose()), [materials]);

  // A gate at the child end and at the parent end of every channel; the plate lifts while metal passes.
  const ends = useMemo(
    () => model.edges.flatMap((e, edge) => {
      const line = layout.channels.get(e.id);
      if (!line) return [];
      return [0.04, 0.96].map((f) => {
        const p = along(line, f, { x: 0, z: 0, nx: 0, nz: 0 });
        return { edge, x: p.x, z: p.z, angle: Math.atan2(p.nx, p.nz) };
      });
    }),
    [model, layout],
  );
  const parts = useMemo(() => {
    const post = (z: number) => withWear(new THREE.BoxGeometry(0.18, 0.44, 0.13).translate(0, 0.22, z), 0.3);
    return {
      frame: merge([post(-0.47), post(0.47)]),
      plate: withWear(new THREE.BoxGeometry(0.09, 0.26, 0.8), 0.55),
      bridge: merge([
        withWear(new THREE.BoxGeometry(0.72, 0.07, 0.78).translate(0, 0.1, 0), 0.25),
        withWear(new THREE.BoxGeometry(0.72, 0.1, 0.07).translate(0, 0.17, 0.39), 0.8),
        withWear(new THREE.BoxGeometry(0.72, 0.1, 0.07).translate(0, 0.17, -0.39), 0.8),
      ]),
    };
  }, []);
  const frames = useRef<THREE.InstancedMesh>(null);
  const plates = useRef<THREE.InstancedMesh>(null);
  const bridges = useRef<THREE.InstancedMesh>(null);

  useLayoutEffect(() => {
    layout.bridges.forEach((b, i) => {
      m.compose(v.set(b.x, 0, b.z), q.setFromAxisAngle(up, -b.angle), one);
      bridges.current?.setMatrixAt(i, m);
    });
    if (bridges.current) bridges.current.instanceMatrix.needsUpdate = true;
  }, [layout]);

  useFrame(() => {
    model.edges.forEach((e, i) => {
      if (i >= RUNNER) return;
      uniforms.uEdge.value[i].set(e.front, e.heat, e.reverse ? 1 : 0, e.unmeasured && e.front > 0 ? 1 : 0);
      uniforms.uShow.value[i].set(e.show, e.highlight, e.dim, e.show <= 0 ? 1 : 0);
    });
    const front = runner && pour ? runnerFront(runner, pour, clock.t) : 0;
    uniforms.uEdge.value[RUNNER].set(front, pour && clock.t > pour.duration + 1 ? 0.45 : 0.8, 0, 0);
    uniforms.uShow.value[RUNNER].set(front > 0 ? front + 0.02 : 0, 0, 0, front > 0 ? 0 : 1);
    ends.forEach((end, i) => {
      const e = model.edges[end.edge];
      const show = e.show >= 1 || (i % 2 === 0 && e.show > 0) ? 1 : 0;
      q.setFromAxisAngle(up, end.angle - Math.PI / 2);
      m.compose(v.set(end.x, show ? 0 : -1, end.z), q, one);
      frames.current?.setMatrixAt(i, m);
      const open = Math.min(1, e.front * 6) * (e.front > 0 ? 1 : 0);
      m.compose(v.set(end.x, show ? 0.12 + open * 0.3 : -1, end.z), q, one);
      plates.current?.setMatrixAt(i, m);
    });
    for (const mesh of [frames.current, plates.current]) if (mesh) mesh.instanceMatrix.needsUpdate = true;
  });

  const idOf = (ev: ThreeEvent<PointerEvent | MouseEvent>) => {
    const attr = (ev.object as THREE.Mesh).geometry.getAttribute('aEdge');
    return ev.face ? (model.edges[Math.round(attr.getX(ev.face.a))]?.id ?? null) : null;
  };
  const over = (ev: ThreeEvent<PointerEvent>) => {
    const id = idOf(ev);
    if (id) useStore.getState().set({ hover: { kind: 'edge', id } });
  };

  return (
    <group>
      {geometry.spill && <mesh geometry={geometry.spill} material={materials.spill} renderOrder={1} />}
      {geometry.cut && (
        <mesh geometry={geometry.cut} material={materials.cut} onPointerMove={over} onPointerOut={() => useStore.getState().set({ hover: null })}
          onClick={(ev) => {
            const id = idOf(ev);
            if (id && ev.delta <= 6) useStore.getState().set({ pin: { kind: 'edge', id } });
          }} />
      )}
      {runnerGeometry && (
        <>
          <mesh geometry={runnerGeometry.spill} material={materials.spill} renderOrder={1} frustumCulled={false} />
          <mesh geometry={runnerGeometry.cut} material={materials.cut} frustumCulled={false} />
        </>
      )}
      <instancedMesh key={`f${ends.length}`} ref={frames} args={[parts.frame, materials.iron, Math.max(1, ends.length)]} count={ends.length} frustumCulled={false} />
      <instancedMesh key={`p${ends.length}`} ref={plates} args={[parts.plate, materials.iron, Math.max(1, ends.length)]} count={ends.length} frustumCulled={false} />
      <instancedMesh key={`b${layout.bridges.length}`} ref={bridges} args={[parts.bridge, materials.iron, Math.max(1, layout.bridges.length)]}
        count={layout.bridges.length} frustumCulled={false} />
    </group>
  );
}
