import { useFrame, useThree } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { isPhone, useStore } from '../state/store';
import { stations, type Layout } from './layout';
import { clock, insets, intro, orbit } from './live';
import type { SceneModel } from './model';

// Steeper on a phone, where the free space is nearly square.
const elevation = (phone: boolean) => THREE.MathUtils.degToRad(phone ? 52 : 35);
const FOV = 35;

/** Frames the whole hall in the part of the screen the plates leave free. */
export function CameraRig({ layout, model }: { layout: Layout; model: SceneModel }) {
  const size = useThree((s) => s.size);
  const get = useThree((s) => s.get);
  const state = useRef({ target: new THREE.Vector3(), distance: 0, offsetX: 0, offsetY: 0, started: false });
  const probe = useMemo(() => new THREE.PerspectiveCamera(FOV, 1, 0.5, 600), []);
  const points = useMemo(() => {
    const b = layout.bounds;
    const st = stations(b);
    const out: THREE.Vector3[] = [];
    for (const p of layout.tables.values()) out.push(new THREE.Vector3(p.x - 2.2, 0, p.z + 3), new THREE.Vector3(p.x + 2.2, 0, p.z + 3), new THREE.Vector3(p.x, 5.4, p.z - 1.7));
    return { hall: out, floor: [
      new THREE.Vector3(st.bed.x - 5.2, 0, st.bed.z + 2), new THREE.Vector3(st.bed.x + 5.2, 0, st.bed.z + 3),
      new THREE.Vector3(st.slag.x - 0.8, 0, st.slag.z), new THREE.Vector3(st.sieve.x - 2, 1.8, st.sieve.z),
    ] };
    // The frame follows the hall's bounds, not each drag of a table.
  }, [layout.bounds]); // eslint-disable-line react-hooks/exhaustive-deps

  useFrame((_, delta) => {
    const camera = get().camera as THREE.PerspectiveCamera;
    const phone = isPhone();
    const freeW = Math.max(200, size.width - insets.left - insets.right);
    const freeH = Math.max(160, size.height - insets.top - insets.bottom);
    const { pour } = useStore.getState();
    // The casting floor in front is framed only once there is something to pour onto it.
    let use = points.hall;
    // Once there is a query the camera comes in on the tables it uses and the floor they pour onto.
    if (pour) {
      const used = model.tables.filter((t) => pour.chain.includes(t.name));
      const near = used.flatMap((t) => [new THREE.Vector3(t.x - 3.4, 0, t.z + 3.2), new THREE.Vector3(t.x + 3.4, 5.4, t.z - 1.7)]);
      // On a phone there is only room for the tables while they pour.
      const pouringTables = phone && clock.playing && clock.t < pour.duration * 0.55;
      // When the pour is over it draws back, so that every table can be seen and touched again.
      const over = !clock.playing || clock.t >= pour.duration;
      use = !used.length || over ? [...points.hall, ...points.floor] : pouringTables ? near : [...near, ...points.floor];
    }
    const box = new THREE.Box3().setFromPoints(use);
    const target = box.getCenter(new THREE.Vector3());
    target.y = 0;
    const az = orbit.azimuth;
    const el = elevation(phone);
    const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));

    probe.aspect = size.width / size.height;
    probe.updateProjectionMatrix();
    const limitX = freeW / size.width;
    const limitY = freeH / size.height;
    const measure = (distance: number) => {
      probe.position.copy(target).addScaledVector(dir, distance);
      probe.lookAt(target);
      probe.updateMatrixWorld();
      let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
      for (const p of use) {
        const v = p.clone().project(probe);
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
      }
      return { fits: (x1 - x0) / 2 <= limitX && (y1 - y0) / 2 <= limitY, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
    };
    let lo = 6;
    let hi = 400;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (measure(mid).fits) hi = mid;
      else lo = mid;
    }
    const { cx, cy } = measure(hi);
    // Shift the picture so that what was framed lands in the middle of the free part.
    const freeCx = insets.left + freeW / 2;
    const freeCy = insets.top + freeH / 2;
    const offsetX = (cx * size.width) / 2 + size.width / 2 - freeCx;
    const offsetY = (-cy * size.height) / 2 + size.height / 2 - freeCy;

    const s = state.current;
    const reduced = useStore.getState().reducedMotion;
    const k = !s.started || reduced ? 1 : 1 - Math.exp(-delta * 3.2);
    s.started = true;
    s.target.lerp(target, k);
    s.distance += (hi * orbit.zoom - s.distance) * k;
    s.offsetX += (offsetX - s.offsetX) * k;
    s.offsetY += (offsetY - s.offsetY) * k;
    // The opening settles the camera from a little further back.
    const settle = reduced ? 0 : Math.max(0, 1 - intro.t / 3.4) ** 2;
    camera.fov = FOV;
    camera.aspect = size.width / size.height;
    camera.position.copy(s.target).addScaledVector(dir, s.distance * (1 + settle * 0.22));
    camera.lookAt(s.target);
    camera.setViewOffset(size.width, size.height, s.offsetX, s.offsetY, size.width, size.height);
  });
  return null;
}
