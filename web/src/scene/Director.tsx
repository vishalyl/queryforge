import { useFrame, useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import { shared } from '../shaders/common';
import { useStore } from '../state/store';
import { anchor, anchors } from './anchors';
import { along } from './geometry';
import { stations, type Layout } from './layout';
import { activity, clock, intro, wake } from './live';
import { selectionOf, stepModel, type SceneModel } from './model';
import type * as THREE from 'three';
import { labelNodes, separate, type Plate } from './labelNodes';

/** Advances the clocks and computes the model before anything else reads it. */
export function Director({ model, layout }: { model: SceneModel; layout: Layout }) {
  useFrame((_, delta) => {
    const dt = Math.min(0.1, delta);
    const st = useStore.getState();
    shared.uTime.value += st.reducedMotion ? 0 : dt;
    // The hall rises by the wall clock: on a slow machine it must not take longer.
    intro.t += Math.min(0.5, delta) * intro.scale * 1.7;
    if (clock.playing) {
      clock.t += dt;
      if (clock.t > clock.duration + 3) clock.playing = false;
    }
    const target = st.hover ?? st.pin;
    const selection = st.schema ? selectionOf(target, st.run, st.schema) : null;
    stepModel(model, { dt, introT: st.reducedMotion ? 99 : intro.t, pour: st.pour, t: clock.t, run: st.run, selection, still: st.reducedMotion });

    for (const t of model.tables) {
      const p = layout.tables.get(t.name);
      if (p) {
        t.x = p.x;
        t.z = p.z;
      }
    }
    for (const t of model.tables) anchor(`table:${t.name}`, t.x, 0, t.z + 2.5, t.appear > 0.8 && t.visibility > 0.5 ? t.visibility : 0);

    const stationsAt = stations(layout.bounds);
    let index = -1;
    // One join is talked about at a time: the latest one, until the rows move on to the filter.
    let talking = -1;
    let movedOn = false;
    st.pour?.steps.forEach((step, i) => {
      if (clock.t < step.t0 || clock.t < 0) return;
      if (step.kind === 'gate') talking = i;
      else if (talking >= 0) movedOn = true;
    });
    st.pour?.steps.forEach((step, i) => {
      const started = clock.t >= step.t0 && clock.t >= 0;
      if (started) index = i;
      const id = `step:${step.key}`;
      const show = started ? 1 : 0;
      if (step.kind === 'gate') {
        const line = step.edgeId ? layout.channels.get(step.edgeId) : null;
        const a = layout.tables.get(step.from)!;
        const b = layout.tables.get(step.to)!;
        const p = line ? along(line, 0.5, { x: 0, z: 0, nx: 0, nz: 0 }) : { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, nx: 0, nz: 0 };
        // Beside the pipe, on the side nearer the visitor.
        const side = p.nz < 0 ? -2 : 2;
        anchor(id, p.x + p.nx * side, line ? 0.4 : 7.4, p.z + p.nz * side, i === talking && !movedOn ? 1 : 0);
      } else if (step.kind === 'burn') {
        const p = layout.tables.get(step.tables[0])!;
        anchor(id, p.x, 5.7, p.z, show && (step.index ? 1 : clock.t < step.t1 ? 1 : 0));
      }
    });
    anchor('station:front', stationsAt.moulds.x, 1.9, stationsAt.moulds.z, 0);
    // Tell React only when the step changes: the announcer and the SQL plate listen.
    if (st.pour && clock.t >= st.pour.duration) index = st.pour.steps.length;
    if (st.pour && index !== st.stepIndex) st.set({ stepIndex: index });
  }, -1);
  return null;
}

interface Box { x0: number; x1: number; y0: number; y1: number }

/** The nearest height, above or below, at which a tag of this size covers nothing already placed. */
export function freeSpot(x: number, y: number, w: number, h: number, taken: Box[]): number {
  for (let step = 0; step < 24; step++) {
    const at = y + (step % 2 ? -1 : 1) * Math.ceil(step / 2) * 12;
    if (!taken.some((b) => x - w / 2 < b.x1 && x + w / 2 > b.x0 && at - h / 2 < b.y1 && at + h / 2 > b.y0)) return at;
  }
  return y;
}

function cardBox(canvas: HTMLElement): Box | null {
  const card = document.querySelector('.answer-cast')?.getBoundingClientRect();
  if (!card) return null;
  const at = canvas.getBoundingClientRect();
  return { x0: card.left - at.left, x1: card.right - at.left, y0: card.top - at.top, y1: card.bottom - at.top };
}

/** Positions the HTML labels after the camera has moved. */
export function Projector() {
  const size = useThree((s) => s.size);
  const get = useThree((s) => s.get);
  useFrame(() => {
    const card = cardBox(get().gl.domElement);
    const camera = get().camera as THREE.PerspectiveCamera;
    camera.updateMatrixWorld();
    const v = camera.position.clone();
    // Names stay where they are; counters are moved off them and off each other.
    const taken: Box[] = [];
    const plates: (Plate & { node: HTMLElement })[] = [];
    const tags: { node: HTMLElement; x: number; y: number; w: number; h: number }[] = [];
    for (const [id, node] of labelNodes) {
      const a = anchors.get(id);
      if (!a || a.show <= 0.01) {
        node.style.visibility = 'hidden';
        continue;
      }
      v.set(a.x, a.y, a.z).project(camera);
      node.style.visibility = 'visible';
      node.style.opacity = String(Math.min(1, a.show * 1.15));
      const x = ((v.x + 1) / 2) * size.width;
      const y = ((1 - v.y) / 2) * size.height;
      const child = node.firstElementChild as HTMLElement | null;
      const w = child?.offsetWidth ?? 0;
      const h = child?.offsetHeight ?? 0;
      if (child?.classList.contains('tag')) tags.push({ node, x, y, w, h });
      else if (id.startsWith('table:')) plates.push({ node, x, y, w, h });
      else {
        node.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
        if (w) taken.push({ x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 });
      }
    }
    separate(plates);
    for (const p of plates) {
      p.node.style.transform = `translate3d(${Math.round(p.x)}px, ${Math.round(p.y)}px, 0)`;
      // A name cut in half by the answer card is noise: it comes back when the card goes.
      if (card && p.x - p.w / 2 < card.x1 && p.x + p.w / 2 > card.x0 && p.y - p.h / 2 < card.y1 && p.y + p.h / 2 > card.y0) p.node.style.visibility = 'hidden';
      if (p.w) taken.push({ x0: p.x - p.w / 2, x1: p.x + p.w / 2, y0: p.y - p.h / 2, y1: p.y + p.h / 2 });
    }
    for (const tag of tags.sort((a, b) => a.y - b.y)) {
      const y = freeSpot(tag.x, tag.y, tag.w, tag.h, taken);
      taken.push({ x0: tag.x - tag.w / 2, x1: tag.x + tag.w / 2, y0: y - tag.h / 2, y1: y + tag.h / 2 });
      tag.node.style.transform = `translate3d(${Math.round(tag.x)}px, ${Math.round(y)}px, 0)`;
    }
  });
  return null;
}

/** Full rate while something moves, 30 frames a second otherwise, nothing when the tab is hidden. */
export function Driver() {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    let raf = 0;
    let last = 0;
    let slow = 0;
    let frames = 0;
    let previous = 0;
    wake();
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (document.hidden) return;
      const st = useStore.getState();
      const generating = st.run && !st.pour && st.run.phase !== 'done';
      const full = !generating && (clock.playing || intro.t < 6 || now - activity.last < 1500);
      // Reduced motion draws only when something changed.
      const interval = full ? 0 : st.reducedMotion ? 200 : 1000 / 30;
      if (now - last < interval - 3) return;
      last = now;
      // Auto quality: drop one step when two seconds of full-rate frames average under 50 fps.
      if (full && previous && now - previous < 200) {
        slow += now - previous;
        frames++;
        if (slow >= 2000) {
          if (st.quality === 'auto' && !st.low && !clock.playing && frames / (slow / 1000) < 50) st.set({ low: true });
          slow = 0;
          frames = 0;
        }
      }
      previous = full ? now : 0;
      invalidate();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [invalidate]);
  return null;
}
