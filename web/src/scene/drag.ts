// Dragging a crucible across the floor, started from its glass or from its name.
import * as THREE from 'three';
import { useStore } from '../state/store';
import { orbit, wake } from './live';

export const view: { camera: THREE.Camera | null; element: HTMLElement | null } = { camera: null, element: null };
export const drag = { moved: false };

const ray = new THREE.Raycaster();
const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const hit = new THREE.Vector3();
const ndc = new THREE.Vector2();

function onFloor(clientX: number, clientY: number) {
  if (!view.camera || !view.element) return null;
  const r = view.element.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, 1 - ((clientY - r.top) / r.height) * 2);
  ray.setFromCamera(ndc, view.camera);
  return ray.ray.intersectPlane(floor, hit) ? { x: hit.x, z: hit.z } : null;
}

export function startDrag(name: string, clientX: number, clientY: number) {
  const layout = useStore.getState().layout;
  const table = layout?.tables.get(name);
  const at = onFloor(clientX, clientY);
  drag.moved = false;
  if (!table || !at) return;
  const offset = { x: table.x - at.x, z: table.z - at.z };
  orbit.dragging = true;
  let frame = 0;
  let next: { x: number; z: number } | null = null;
  const move = (e: PointerEvent) => {
    if (!drag.moved && Math.hypot(e.clientX - clientX, e.clientY - clientY) < 6) return;
    drag.moved = true;
    document.body.style.cursor = 'grabbing';
    const p = onFloor(e.clientX, e.clientY);
    if (!p) return;
    next = { x: p.x + offset.x, z: p.z + offset.z };
    wake();
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (next) useStore.getState().moveTable(name, next.x, next.z);
    });
  };
  const stop = () => {
    orbit.dragging = false;
    // The last move still counts when the button is let go before the next frame.
    cancelAnimationFrame(frame);
    if (next) useStore.getState().moveTable(name, next.x, next.z);
    document.body.style.cursor = '';
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', stop);
    removeEventListener('pointercancel', stop);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', stop);
  addEventListener('pointercancel', stop);
}
