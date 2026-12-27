import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { glowMaterial } from '../shaders/fx';
import { useStore } from '../state/store';
import { along } from './geometry';
import { seeded, stations, type Layout } from './layout';
import { clock } from './live';
import type { SceneModel } from './model';

const N = 420;
const at = { x: 0, z: 0, nx: 0, nz: 0 };

/** Sparks jump only where metal is moving: the head of a flowing channel, a lit burner, the casting bed. */
export function Sparks({ model, layout }: { model: SceneModel; layout: Layout }) {
  const size = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);
  const sim = useMemo(() => ({
    position: new Float32Array(N * 3), velocity: new Float32Array(N * 3), life: new Float32Array(N), colour: new Float32Array(N * 3), size: new Float32Array(N),
    random: seeded(3), next: 0,
  }), []);
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(sim.position, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aColor', new THREE.BufferAttribute(sim.colour, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(sim.size, 1).setUsage(THREE.DynamicDrawUsage));
    return g;
  }, [sim]);
  const material = useMemo(glowMaterial, []);
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  const carry = useRef(0);

  useFrame((_, delta) => {
    material.uniforms.uScale.value = (size.height * dpr) / 0.63;
    const dt = Math.min(0.05, delta);
    const emit = (x: number, y: number, z: number, spread: number) => {
      const i = sim.next++ % N;
      const r = sim.random;
      sim.position.set([x + (r() - 0.5) * spread, y, z + (r() - 0.5) * spread], i * 3);
      sim.velocity.set([(r() - 0.5) * 2.4, 1.2 + r() * 3.4, (r() - 0.5) * 2.4], i * 3);
      sim.life[i] = 0.35 + r() * 0.65;
    };
    const { pour } = useStore.getState();
    const running = clock.playing && pour && !pour.reduced;
    if (running) {
      carry.current += dt * 60;
      const bursts = Math.floor(carry.current);
      carry.current -= bursts;
      for (const e of model.edges) {
        if (e.front <= 0 || e.front >= 0.999 || e.unmeasured) continue;
        const line = layout.channels.get(e.id);
        if (!line) continue;
        along(line, e.reverse ? 1 - e.front : e.front, at);
        for (let k = 0; k < bursts * 2; k++) emit(at.x, 0.14, at.z, 0.2);
      }
      for (const t of model.tables) if (t.burner > 0.3 && sim.random() < bursts * 0.35) emit(t.x, 4.3, t.z, 2);
      const cast = pour.steps.find((s) => s.kind === 'cast');
      if (cast && clock.t > cast.t0 && clock.t < cast.t1 + 0.2) {
        const st = stations(layout.bounds);
        const f = Math.min(1, (clock.t - cast.t0) / (cast.t1 - cast.t0));
        for (let k = 0; k < bursts * 5; k++) emit(st.bed.x - 4.8 + f * 9.6 * sim.random(), 0.3, st.bed.z, 1.2);
      }
    }
    for (let i = 0; i < N; i++) {
      if (sim.life[i] <= 0) {
        sim.size[i] = 0;
        continue;
      }
      sim.life[i] -= dt;
      sim.velocity[i * 3 + 1] -= 9 * dt;
      for (let a = 0; a < 3; a++) sim.position[i * 3 + a] += sim.velocity[i * 3 + a] * dt;
      if (sim.position[i * 3 + 1] < 0.05) sim.velocity[i * 3 + 1] = Math.abs(sim.velocity[i * 3 + 1]) * 0.3;
      const heat = Math.max(0, sim.life[i]);
      sim.colour.set([3.5 * heat + 0.6, 1.8 * heat * heat + 0.12, 0.7 * heat * heat * heat], i * 3);
      sim.size[i] = 0.05 + heat * 0.09;
    }
    for (const name of ['position', 'aColor', 'aSize']) geometry.getAttribute(name).needsUpdate = true;
  });

  return <points geometry={geometry} material={material} frustumCulled={false} renderOrder={6} />;
}
