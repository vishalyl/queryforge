import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { Schema } from '../api/types';
import { MAX_SPOTS, shared } from '../shaders/common';
import { flameMaterial } from '../shaders/fx';
import { glassMaterial } from '../shaders/glass';
import { ironMaterial } from '../shaders/iron';
import { meltGeometry, meltMaterial } from '../shaders/melt';
import { useStore } from '../state/store';
import { drag, startDrag } from './drag';
import { VESSEL } from './layout';
import { crucibleGlass, crucibleIron, withWear } from './geometry';
import { TICK_ROWS, fillOf, type SceneModel } from './model';

const MAX_RIBS = 48;
const m = new THREE.Matrix4();
const q = new THREE.Quaternion();
const e = new THREE.Euler();
const v = new THREE.Vector3();
const s = new THREE.Vector3();
const colour = new THREE.Color();

const RIB = new THREE.Color('#6f8490');
const RIB_PK = new THREE.Color('#d8b45a');
const RIB_LIT = new THREE.Color('#fff3dc');

const dynamic = (n: number, size: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * size), size).setUsage(THREE.DynamicDrawUsage);

export function Crucibles({ model, schema, low }: { model: SceneModel; schema: Schema; low: boolean }) {
  const n = schema.tables.length;
  const iron = useRef<THREE.InstancedMesh>(null);
  const back = useRef<THREE.InstancedMesh>(null);
  const front = useRef<THREE.InstancedMesh>(null);
  const melt = useRef<THREE.InstancedMesh>(null);
  const flame = useRef<THREE.InstancedMesh>(null);
  const ribs = useRef<THREE.InstancedMesh>(null);
  const ticks = useRef<THREE.InstancedMesh>(null);
  const hit = useRef<THREE.InstancedMesh>(null);

  const ribList = useMemo(
    () => schema.tables.flatMap((t, i) => t.columns.slice(0, MAX_RIBS).map((c, k) => ({
      table: i, column: c.name, pk: c.pk, angle: Math.PI / 2 + ((k + 0.5) / Math.min(t.columns.length, MAX_RIBS)) * Math.PI * 2,
    }))),
    [schema],
  );

  const parts = useMemo(() => {
    const glass = crucibleGlass();
    const info = dynamic(n, 3);
    glass.setAttribute('aInfo', info);
    const meltG = meltGeometry();
    const meltAttr = dynamic(n, 4);
    meltG.setAttribute('aMelt', meltAttr);
    const flameG = new THREE.CylinderGeometry(1.24, 1.16, 0.5, 64, 1, true).translate(0, 0.25, 0);
    const level = dynamic(n, 1);
    flameG.setAttribute('aLevel', level);
    return {
      glass, info, meltG, meltAttr, flameG, level,
      iron: crucibleIron(),
      rib: withWear(new THREE.BoxGeometry(0.032, 1, 0.032)),
      tick: withWear(new THREE.TorusGeometry(1, 0.009, 4, 24, Math.PI * 0.34).rotateZ(Math.PI * 0.33).rotateX(Math.PI / 2), 0.6),
      proxy: new THREE.CylinderGeometry(1.15, 1.2, 2.5, 12).translate(0, 1.25, 0),
    };
  }, [n]);
  const materials = useMemo(() => ({
    iron: ironMaterial('#34373a', 0.45),
    back: glassMaterial(THREE.BackSide, low),
    front: glassMaterial(THREE.FrontSide, low),
    melt: meltMaterial(),
    flame: flameMaterial(),
    rib: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }),
    tick: ironMaterial('#8b8f93', 0.3),
    proxy: new THREE.MeshBasicMaterial({ visible: false }),
  }), [low]);
  useEffect(() => () => Object.values(materials).forEach((x) => x.dispose()), [materials]);
  useEffect(() => () => [parts.glass, parts.meltG, parts.flameG, parts.iron, parts.rib, parts.tick, parts.proxy].forEach((g) => g.dispose()), [parts]);

  useLayoutEffect(() => {
    ribs.current?.setColorAt(0, RIB);
    iron.current?.setColorAt(0, colour.set('#ffffff'));
  }, [ribList]);

  useFrame(() => {
    const meshes = [iron.current, back.current, front.current, melt.current, flame.current, hit.current];
    if (meshes.some((x) => !x)) return;
    model.tables.forEach((t, i) => {
      const rise = (t.appear - 1) * 2.7 * VESSEL;
      m.makeScale(VESSEL, VESSEL, VESSEL).setPosition(t.x, rise, t.z);
      for (const mesh of meshes) mesh!.setMatrixAt(i, m);
      const on = t.appear > 0.001 ? 1 : 0;
      parts.info.setXYZ(i, t.heat, t.fill, on * (0.25 + 0.75 * t.visibility));
      parts.meltAttr.setXYZW(i, t.heat, t.fill * on, t.band, t.visibility);
      parts.level.setX(i, t.burner * on);
      iron.current!.setColorAt(i, colour.setScalar(0.35 + 0.65 * t.visibility));
      TICK_ROWS.forEach((rows, k) => {
        const y = 0.42 + fillOf(rows) * 1.9;
        const r = THREE.MathUtils.lerp(0.8, 1.0, (y - 0.4) / 2) + 0.012;
        m.compose(v.set(t.x, y * VESSEL + rise, t.z), q.identity(), s.set(r * VESSEL, VESSEL, r * VESSEL));
        ticks.current?.setMatrixAt(i * TICK_ROWS.length + k, m);
      });
      shared.uSpots.value[i]?.set(t.x, t.z, t.heat * t.appear * (0.55 + 0.45 * t.visibility), t.appear * (t.fill > 0 ? 1 : 0.2));
    });
    shared.uSpotCount.value = Math.min(n, MAX_SPOTS);
    ribList.forEach((rib, i) => {
      const t = model.tables[rib.table];
      const lit = t.lit.has(rib.column);
      const radius = 0.912 * VESSEL;
      e.set(0, Math.PI / 2 - rib.angle, 0, 'YXZ');
      q.setFromEuler(e);
      // Lean with the taper of the wall.
      q.multiply(new THREE.Quaternion().setFromAxisAngle(v.set(1, 0, 0), 0.1));
      m.compose(v.set(t.x + Math.cos(rib.angle) * radius, (1.36 + (t.appear - 1) * 2.7) * VESSEL, t.z + Math.sin(rib.angle) * radius), q,
        s.set((lit ? 2.4 : rib.pk ? 1.7 : 1) * VESSEL, 1.72 * VESSEL, (lit ? 2.4 : 1) * VESSEL));
      ribs.current?.setMatrixAt(i, m);
      ribs.current?.setColorAt(i, colour.copy(lit ? RIB_LIT : rib.pk ? RIB_PK : RIB).multiplyScalar((lit ? 2.6 : rib.pk ? 1.1 : 0.42) * t.visibility));
    });
    for (const mesh of [...meshes, ribs.current, ticks.current]) if (mesh) mesh.instanceMatrix.needsUpdate = true;
    // Vessels can be dragged: the pick volume is worked out again when next needed.
    hit.current!.boundingSphere = null;
    for (const mesh of [ribs.current, iron.current]) if (mesh?.instanceColor) mesh.instanceColor.needsUpdate = true;
    parts.info.needsUpdate = parts.meltAttr.needsUpdate = parts.level.needsUpdate = true;
  });

  const nameAt = (ev: ThreeEvent<PointerEvent | MouseEvent>) => (ev.instanceId == null ? null : (schema.tables[ev.instanceId]?.name ?? null));
  const over = (ev: ThreeEvent<PointerEvent>) => {
    ev.stopPropagation();
    const name = nameAt(ev);
    if (name) useStore.getState().set({ hover: { kind: 'table', id: name } });
    document.body.style.cursor = 'pointer';
  };
  const out = () => {
    useStore.getState().set({ hover: null });
    document.body.style.cursor = '';
  };
  const click = (ev: ThreeEvent<MouseEvent>) => {
    ev.stopPropagation();
    const name = nameAt(ev);
    if (!name || ev.delta > 6 || drag.moved) return;
    const { pin } = useStore.getState();
    const same = pin?.kind === 'table' && pin.id === name;
    useStore.getState().set({ pin: same ? null : { kind: 'table', id: name }, inspect: same ? null : name });
  };

  return (
    <group key={n}>
      <instancedMesh ref={iron} args={[parts.iron, materials.iron, n]} frustumCulled={false} />
      <instancedMesh ref={melt} args={[parts.meltG, materials.melt, n]} frustumCulled={false} />
      <instancedMesh ref={back} args={[parts.glass, materials.back, n]} frustumCulled={false} renderOrder={2} />
      <instancedMesh ref={ribs} args={[parts.rib, materials.rib, ribList.length]} frustumCulled={false} renderOrder={3} />
      <instancedMesh ref={front} args={[parts.glass, materials.front, n]} frustumCulled={false} renderOrder={4} />
      <instancedMesh ref={ticks} args={[parts.tick, materials.tick, n * TICK_ROWS.length]} frustumCulled={false} />
      <instancedMesh ref={flame} args={[parts.flameG, materials.flame, n]} frustumCulled={false} renderOrder={5} />
      <instancedMesh ref={hit} args={[parts.proxy, materials.proxy, n]} frustumCulled={false} onPointerMove={over} onPointerOut={out} onClick={click}
        onPointerDown={(ev) => { const name = nameAt(ev); if (name) { ev.stopPropagation(); startDrag(name, ev.clientX, ev.clientY); } }} />
    </group>
  );
}
