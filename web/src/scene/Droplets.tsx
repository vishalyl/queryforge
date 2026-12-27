import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { GateStep } from '../state/pour';
import { clamp01, ease, progressOf } from '../state/pour';
import { useStore } from '../state/store';
import { along } from './geometry';
import { seeded, type Layout, type Point } from './layout';
import { clock } from './live';

const PER_JOIN_HIGH = 200;
const PER_JOIN_LOW = 40;
const m = new THREE.Matrix4();
const colour = new THREE.Color();
const HOT = new THREE.Color(1, 0.62, 0.24);
const WARM = new THREE.Color(1, 0.3, 0.05);
const DULL = new THREE.Color('#8c7f76');
const at = { x: 0, z: 0, nx: 0, nz: 0 };

interface Drop { step: GateStep; line: Point[]; k: number; n: number; jitter: number; size: number; a: number | null; b: number | null; air: boolean }

/** One droplet per real row pair of each join. They come to rest along the channel so they can be read. */
export function Droplets({ layout, low }: { layout: Layout; low: boolean }) {
  const pour = useStore((s) => s.pour);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const ladle = useRef<THREE.Mesh>(null);
  const drops = useMemo<Drop[]>(() => {
    if (!pour) return [];
    const random = seeded(7);
    return pour.steps.flatMap((step) => {
      if (step.kind !== 'gate' || !step.pairs.length) return [];
      const air = !step.edgeId;
      const from = layout.tables.get(step.from);
      const to = layout.tables.get(step.to);
      let line = step.edgeId ? (layout.channels.get(step.edgeId) ?? []) : [];
      if (step.reverse) line = [...line].reverse();
      if (air && from && to) line = [from, { x: (from.x + to.x) / 2, z: (from.z + to.z) / 2 }, to];
      if (!line.length) return [];
      const pairs = step.pairs.slice(0, low ? PER_JOIN_LOW : PER_JOIN_HIGH);
      return pairs.map((pair, k) => ({
        step, line, k, n: pairs.length, jitter: (random() - 0.5) * 0.34, size: 0.7 + random() * 0.6, a: pair[0], b: pair[1], air,
      }));
    });
  }, [pour, layout, low]);
  const geometry = useMemo(() => new THREE.IcosahedronGeometry(0.1, 1), []);
  const material = useMemo(() => new THREE.MeshBasicMaterial({ toneMapped: true }), []);
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);

  useFrame(() => {
    const t = clock.t;
    let carrying: Drop | null = null;
    let carried = 0;
    drops.forEach((d, i) => {
      const p = pour ? progressOf(pour, d.step, t) : 0;
      const unmatched = d.a == null || d.b == null;
      const rest = 0.08 + (0.84 * (d.k + 0.5)) / d.n;
      // Unmatched rows of a left join never leave their own side.
      const goal = unmatched ? 0.06 + rest * 0.12 : rest;
      const own = clamp01(p * 1.7 - (d.k / d.n) * 0.7);
      const f = goal * ease(own);
      const show = t >= d.step.t0 && own > 0;
      along(d.line, f, at);
      let y = 0.1;
      if (d.air) {
        y = 5 + Math.sin(Math.PI * f) * 2.2;
        if (p > 0 && p < 1) { carrying = d; carried = ease(p); }
      }
      const moving = own < 1 ? 1 : 0;
      const size = show ? d.size * (1 + moving * 0.5) : 0;
      m.makeScale(size, size * (moving ? 1.25 : 0.8), size).setPosition(at.x + at.nx * d.jitter, y, at.z + at.nz * d.jitter);
      mesh.current?.setMatrixAt(i, m);
      mesh.current?.setColorAt(i, unmatched ? colour.copy(DULL).multiplyScalar(0.5) : colour.copy(moving ? HOT : WARM).multiplyScalar(moving ? 3.2 : 1.5));
    });
    if (mesh.current) {
      mesh.current.instanceMatrix.needsUpdate = true;
      if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true;
      mesh.current.computeBoundingSphere();
    }
    if (ladle.current) {
      const c = carrying as Drop | null;
      ladle.current.visible = !!c;
      if (c) {
        along(c.line, carried, at);
        ladle.current.position.set(at.x, 5.2 + Math.sin(Math.PI * carried) * 2.2, at.z);
        ladle.current.rotation.z = -0.5 * carried;
      }
    }
  });

  const move = (ev: ThreeEvent<PointerEvent>) => {
    const d = ev.instanceId == null ? undefined : drops[ev.instanceId];
    if (!d) return;
    ev.stopPropagation();
    useStore.getState().set({ droplet: { from: d.step.from, to: d.step.to, a: d.a, b: d.b, x: ev.nativeEvent.clientX, y: ev.nativeEvent.clientY } });
  };

  return (
    <group>
      <instancedMesh key={drops.length} ref={mesh} args={[geometry, material, Math.max(1, drops.length)]} count={drops.length} frustumCulled={false}
        onPointerMove={move} onPointerOut={() => useStore.getState().set({ droplet: null })} />
      <mesh ref={ladle} visible={false}>
        <sphereGeometry args={[0.5, 24, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2]} />
        <meshBasicMaterial color="#8a4a22" side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}
