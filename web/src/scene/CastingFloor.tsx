import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { shared } from '../shaders/common';
import { pourSurfaceMaterial } from '../shaders/fx';
import { ironMaterial } from '../shaders/iron';
import { clamp01, ease, progressOf, type CastStep, type CrackStep, type MouldStep, type PressStep, type ShearStep, type SieveStep, type SlideStep, type Step } from '../state/pour';
import { useStore } from '../state/store';
import { anchor } from './anchors';
import { merge, withWear } from './geometry';
import { seeded, stations, type Layout } from './layout';
import { clock } from './live';
import { mouldSlots } from './mouldPlan';

const PELLETS = 120;
const MAX_MOULDS = 24;
const m = new THREE.Matrix4();
const q = new THREE.Quaternion();
const v = new THREE.Vector3();
const s = new THREE.Vector3();
const e = new THREE.Euler();
const colour = new THREE.Color();

const frame = (w: number, d: number, h: number, t: number) =>
  merge([
    withWear(new THREE.BoxGeometry(w + t * 2, h, t).translate(0, h / 2, d / 2 + t / 2), 0.35),
    withWear(new THREE.BoxGeometry(w + t * 2, h, t).translate(0, h / 2, -d / 2 - t / 2), 0.35),
    withWear(new THREE.BoxGeometry(t, h, d).translate(w / 2 + t / 2, h / 2, 0), 0.35),
    withWear(new THREE.BoxGeometry(t, h, d).translate(-w / 2 - t / 2, h / 2, 0), 0.35),
    withWear(new THREE.BoxGeometry(w + t * 2, 0.05, d + t * 2).translate(0, 0.025, 0), 0),
  ]);

const pourAttr = (n: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2).setUsage(THREE.DynamicDrawUsage);

/** Sieve, slag heap, moulds, press, shear and casting bed. Each appears only for a step the query has. */
export function CastingFloor({ layout }: { layout: Layout }) {
  const pour = useStore((x) => x.pour);
  const st = useMemo(() => stations(layout.bounds), [layout]);
  const steps = useMemo(() => {
    const find = <T extends Step>(kind: T['kind']) => pour?.steps.find((x) => x.kind === kind) as T | undefined;
    return {
      sieve: find<SieveStep>('sieve'), moulds: find<MouldStep>('moulds'), press: find<PressStep>('press'), crack: find<CrackStep>('crack'),
      slide: find<SlideStep>('slide'), shear: find<ShearStep>('shear'), cast: find<CastStep>('cast'),
    };
  }, [pour]);

  const parts = useMemo(() => {
    const surface = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const mouldPour = pourAttr(MAX_MOULDS);
    surface.setAttribute('aPour', mouldPour);
    const bed = new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0.5, 0);
    const bedPour = pourAttr(1);
    bed.setAttribute('aPour', bedPour);
    const bar = (len: number, x: number, z: number, turn: number) => withWear(new THREE.BoxGeometry(len, 0.03, 0.035).rotateY(turn).translate(x, 0, z), 0.7);
    const mesh = [];
    for (let i = -5; i <= 5; i++) {
      const half = Math.sqrt(Math.max(0, 1.02 - (i * 0.19) ** 2));
      mesh.push(bar(half * 2, 0, i * 0.19, 0), bar(half * 2, i * 0.19, 0, Math.PI / 2));
    }
    return {
      mouldFrame: frame(1, 1.15, 0.3, 0.08),
      surface, mouldPour, bed, bedPour,
      bedFrame: frame(9.6, 2.5, 0.45, 0.26),
      press: withWear(new THREE.BoxGeometry(0.8, 0.45, 0.95), 0.45),
      blade: withWear(new THREE.BoxGeometry(0.07, 0.9, 1.5), 1),
      sieve: merge([withWear(new THREE.TorusGeometry(1.08, 0.09, 8, 48).rotateX(Math.PI / 2), 0.7), ...mesh]),
      arm: withWear(new THREE.CylinderGeometry(0.055, 0.075, 1.5, 10).translate(0, 0.75, 0), 0.3),
      pellet: withWear(new THREE.IcosahedronGeometry(0.085, 0), 0.4),
    };
  }, []);
  const materials = useMemo(() => ({
    iron: ironMaterial('#35383b', 0.45),
    bright: ironMaterial('#74787c', 0.25),
    surface: pourSurfaceMaterial(),
    pellet: new THREE.MeshBasicMaterial(),
  }), []);
  useEffect(() => () => Object.values(materials).forEach((x) => x.dispose()), [materials]);

  const sieve = useRef<THREE.Group>(null);
  const pellets = useRef<THREE.InstancedMesh>(null);
  const frames = useRef<THREE.InstancedMesh>(null);
  const melts = useRef<THREE.InstancedMesh>(null);
  const presses = useRef<THREE.InstancedMesh>(null);
  const blade = useRef<THREE.Mesh>(null);
  const bed = useRef<THREE.Mesh>(null);
  const frameRef = useRef<THREE.Mesh>(null);
  const seeds = useMemo(() => {
    const r = seeded(11);
    return Array.from({ length: PELLETS }, () => [r(), r(), r(), r()]);
  }, []);

  useFrame(() => {
    const t = clock.t;
    const p = (step?: Step) => (pour && step && t >= 0 ? progressOf(pour, step, t) : 0);

    // Sieve: swings in over its spot; pellets fall through in the measured proportion, the rest become slag.
    const sp = p(steps.sieve);
    if (sieve.current) {
      const inward = steps.sieve ? ease(clamp01(sp * 3)) : 0;
      sieve.current.position.set(st.sieve.x, 1.5, st.sieve.z);
      sieve.current.rotation.y = (1 - inward) * -1.9;
      sieve.current.visible = !!steps.sieve && t >= (steps.sieve?.t0 ?? 0);
    }
    const keep = steps.sieve?.keep;
    let count = 0;
    if (keep != null && sp > 0 && pellets.current) {
      const removed = keep >= 1 ? 0 : Math.max(1, Math.round((1 - keep) * PELLETS));
      seeds.forEach(([a, b, c, d], i) => {
        const rejected = i < removed;
        const own = clamp01((sp - 0.12 - a * 0.45) / 0.4);
        if (sp < 0.12 + a * 0.45) return;
        const sx = st.sieve.x + (b - 0.5) * 2;
        const sz = st.sieve.z + (c - 0.5) * 2;
        const fall = clamp01(own * 2.2);
        const after = clamp01(own * 1.8 - 0.8);
        let x = sx;
        let y = 3.6 - fall * fall * 2;
        let z = sz;
        if (after > 0 && rejected) {
          const heapR = Math.sqrt(d) * (0.6 + (1.5 * removed) / PELLETS);
          const hx = st.slag.x + Math.cos(b * 6.28) * heapR;
          const hz = st.slag.z + Math.sin(b * 6.28) * heapR * 0.7;
          x = sx + (hx - sx) * after;
          z = sz + (hz - sz) * after;
          y = 1.6 + Math.sin(after * Math.PI) * 1 - after * 1.5 + after * c * Math.max(0, 0.5 - heapR * 0.5);
        } else if (after > 0) {
          y = 1.6 - after * 1.45;
          if (after >= 1) return;
        }
        const size = 1 + d * 0.9;
        m.compose(v.set(x, y, z), q.setFromEuler(e.set(a * 6, b * 6, c * 6)), s.setScalar(size));
        pellets.current!.setMatrixAt(count, m);
        const cooled = rejected ? after : 0;
        pellets.current!.setColorAt(count, colour.setRGB(2.6, 0.9, 0.16).lerp(SLAG, cooled));
        count++;
      });
    }
    if (pellets.current) {
      pellets.current.count = count;
      pellets.current.instanceMatrix.needsUpdate = true;
      if (pellets.current.instanceColor) pellets.current.instanceColor.needsUpdate = true;
    }
    anchor('station:sieve', st.sieve.x, 3.6, st.sieve.z, steps.sieve && t >= steps.sieve.t0 ? 1 : 0);
    anchor('station:slag', st.slag.x, 0.9, st.slag.z + 1.4, keep != null && keep < 1 && sp > 0.7 ? 1 : 0);

    // Moulds: one per group, filled by group size.
    const mouldStep = steps.moulds;
    const shown = mouldStep?.labels.length ?? 0;
    const slots = mouldSlots(shown);
    const mp = p(mouldStep);
    const sorted = steps.slide?.order;
    const slide = ease(p(steps.slide));
    const crack = ease(p(steps.crack));
    const shearP = ease(p(steps.shear));
    const biggest = Math.max(1, ...(mouldStep?.sizes ?? [1]));
    const matched = steps.press?.values.filter((x) => x != null).length ?? 0;
    const cut = steps.shear?.keep != null ? Math.min(steps.shear.keep, matched || steps.shear.keep) : null;
    for (let i = 0; i < MAX_MOULDS; i++) {
      const visible = i < shown && mp > 0;
      const from = slots.at(i);
      const to = sorted ? slots.at(sorted.indexOf(i)) : from;
      const x = st.moulds.x + from.x + (to.x - from.x) * slide;
      let z = st.moulds.z + from.z + (to.z - from.z) * slide + Math.sin(slide * Math.PI) * ((i % 2) * 0.5 - 0.25);
      const slot = sorted && slide > 0.5 ? sorted.indexOf(i) : i;
      const cracked = steps.crack?.which?.includes(i) ? crack : 0;
      const sheared = cut != null && slot >= cut ? shearP : 0;
      const gone = Math.max(cracked, sheared);
      z += sheared * 0.35;
      const rise = visible ? ease(clamp01(mp * 2.2 - (i / Math.max(1, shown)) * 1.2)) : 0;
      q.setFromEuler(e.set(cracked * 0.35, 0, cracked * (i % 2 ? 0.5 : -0.5)));
      m.compose(v.set(x, (rise - 1) * 0.6 - gone * 0.14, z), q, s.set(visible ? slots.width : 0, visible ? 1 : 0, visible ? 1 : 0));
      frames.current?.setMatrixAt(i, m);
      const level = visible ? (0.07 + 0.48 * ((mouldStep?.sizes[i] ?? 0) / biggest)) * ease(clamp01(mp * 1.8 - (i / Math.max(1, shown)) * 0.8)) : 0;
      m.compose(v.set(x, 0.05 - gone * 0.14, z), q, s.set(visible ? slots.width * 0.96 : 0, level, visible ? 1.1 : 0));
      melts.current?.setMatrixAt(i, m);
      const stamped = clamp01(p(steps.press) * (shown + 2) - i - 1);
      parts.mouldPour.setXY(i, 0.95 - clamp01((mp - 0.4) * 1.2) * 0.45 + stamped * 0.12 - gone * 0.6, 1 - gone * 0.75);
      // The press comes down on each mould in turn.
      const hit = p(steps.press) * (shown + 2) - i;
      const down = hit > 0 && hit < 2 ? Math.sin((hit / 2) * Math.PI) : 0;
      m.compose(v.set(x, 2.1 - down * 1.35, z), q.identity(), s.set(down > 0 ? slots.width * 1.05 : 0, down > 0 ? 1 : 0, down > 0 ? 1 : 0));
      presses.current?.setMatrixAt(i, m);
      anchor(`mould:${i}`, x, 1.6 + level, z, visible && rise > 0.9 && gone < 0.5 ? 1 : 0);
    }
    for (const mesh of [frames.current, melts.current, presses.current]) if (mesh) mesh.instanceMatrix.needsUpdate = true;
    parts.mouldPour.needsUpdate = true;
    if (blade.current) {
      blade.current.visible = shearP > 0 && cut != null && cut < shown;
      if (blade.current.visible && cut != null) {
        const a = slots.at(Math.max(0, cut - 1));
        blade.current.position.set(st.moulds.x + a.x + slots.spacing / 2, 2.6 - shearP * 2.2, st.moulds.z + a.z);
      }
    }
    // The rack's counters stand off its right-hand end, clear of the sieve and the moulds.
    anchor('station:moulds', st.moulds.x + slots.at(slots.perRow - 1).x + slots.spacing + 1.2, 0.6, st.moulds.z, mouldStep && mp > 0.2 ? 1 : 0);

    // Casting bed: fills from one end, then cools to its resting colour. It stays empty for zero rows.
    const rows = useStore.getState().run?.result?.row_count ?? 0;
    const cp = rows > 0 ? p(steps.cast) : 0;
    const cooling = steps.cast && t >= 0 ? clamp01((t - steps.cast.t1) / 0.9) : 0;
    const fill = ease(cp);
    parts.bedPour.setXY(0, cp > 0 ? 1 - cooling * 0.82 : 0, cp > 0 ? 1 : 0);
    parts.bedPour.needsUpdate = true;
    if (bed.current) {
      bed.current.scale.set(Math.max(0.001, fill * 9.58), 0.17 * (cp > 0 ? 1 : 0.01), 2.48);
      bed.current.position.set(st.bed.x - 4.79, 0.06, st.bed.z);
      bed.current.visible = cp > 0;
    }
    // Before the first question there is no casting floor: nothing is framed for it yet.
    anchor('station:bed', st.bed.x, 0.3, st.bed.z + 1.8, useStore.getState().pour ? 1 : 0);
    if (frameRef.current) frameRef.current.visible = !!useStore.getState().pour;
    shared.uPourLight.value.set(st.bed.x - 4.8 + fill * 4.8, st.bed.z, cp > 0 ? (1 - cooling * 0.75) * clamp01(cp * 3) : 0, 0);
  });

  return (
    <group>
      <group ref={sieve} visible={false} scale={1.45}>
        <mesh geometry={parts.sieve} material={materials.bright} />
        <mesh geometry={parts.arm} material={materials.iron} position={[-1.3, -0.75, 0]} />
      </group>
      <instancedMesh ref={pellets} args={[parts.pellet, materials.pellet, PELLETS]} frustumCulled={false} />
      <instancedMesh ref={frames} args={[parts.mouldFrame, materials.iron, MAX_MOULDS]} frustumCulled={false} />
      <instancedMesh ref={melts} args={[parts.surface, materials.surface, MAX_MOULDS]} frustumCulled={false} />
      <instancedMesh ref={presses} args={[parts.press, materials.bright, MAX_MOULDS]} frustumCulled={false} />
      <mesh ref={blade} geometry={parts.blade} material={materials.bright} visible={false} />
      <mesh ref={frameRef} geometry={parts.bedFrame} material={materials.iron} position={[st.bed.x, 0, st.bed.z]} visible={false} />
      <mesh ref={bed} geometry={parts.bed} material={materials.surface} visible={false} frustumCulled={false} />
    </group>
  );
}

const SLAG = new THREE.Color('#8c7f76').multiplyScalar(0.28);
