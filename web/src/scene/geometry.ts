import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Lathe from [radius, y, wear] rows. */
export function lathe(profile: [number, number, number][], segments = 40): THREE.BufferGeometry {
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments);
  const count = g.getAttribute('position').count;
  const wear = new Float32Array(count);
  for (let i = 0; i < count; i++) wear[i] = profile[i % profile.length][2];
  g.setAttribute('aWear', new THREE.BufferAttribute(wear, 1));
  return g;
}

export function withWear(g: THREE.BufferGeometry, wear = 0): THREE.BufferGeometry {
  g.setAttribute('aWear', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count).fill(wear), 1));
  return g;
}

export function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  const out = mergeGeometries(flat)!;
  parts.forEach((p) => p.dispose());
  return out;
}

/** The cast iron cradle, lip and trunnions that hold one glass vessel. */
export function crucibleIron(): THREE.BufferGeometry {
  const base = lathe([
    [0.001, 0, 0], [1.1, 0, 0], [1.17, 0.07, 0.9], [1.13, 0.17, 0.1], [0.99, 0.2, 0], [0.95, 0.34, 0.1], [1.0, 0.39, 0.8], [0.93, 0.43, 0.2], [0.78, 0.42, 0],
  ]);
  const lip = lathe([
    [0.99, 2.36, 0], [1.075, 2.37, 0.3], [1.095, 2.43, 1], [1.065, 2.49, 0.6], [0.975, 2.49, 0.8], [0.955, 2.42, 0],
  ]);
  const parts = [base, lip];
  for (const side of [-1, 1]) {
    const pin = withWear(new THREE.CylinderGeometry(0.085, 0.11, 0.26, 12).rotateZ(Math.PI / 2).translate(side * 1.17, 2.3, 0), 0.25);
    const cap = withWear(new THREE.CylinderGeometry(0.14, 0.14, 0.05, 12).rotateZ(Math.PI / 2).translate(side * 1.31, 2.3, 0), 0.8);
    const strap = withWear(new THREE.BoxGeometry(0.06, 2.04, 0.13).rotateZ(-side * 0.098).translate(side * 0.99, 1.38, 0), 0.15);
    parts.push(pin, cap, strap);
  }
  return merge(parts);
}

/** The thick wall of the vessel. */
export function crucibleGlass(): THREE.BufferGeometry {
  const profile = [
    [0.8, 0.4], [0.83, 0.55], [0.875, 0.9], [0.915, 1.3], [0.955, 1.7], [0.995, 2.1], [1.02, 2.33], [1.035, 2.4], [1.0, 2.44], [0.96, 2.41],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const g = new THREE.LatheGeometry(profile, 48);
  g.computeVertexNormals();
  return g;
}

/** A ribbon along a floor polyline, with the attributes the channel shader reads. */
export function ribbon(points: { x: number; z: number }[], width: number, y: number, edge: number, inferred: boolean): THREE.BufferGeometry {
  const position: number[] = [];
  const side: number[] = [];
  const s: number[] = [];
  const index: number[] = [];
  let length = 0;
  points.forEach((p, i) => {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const d = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const nx = -(b.z - a.z) / d;
    const nz = (b.x - a.x) / d;
    if (i) length += Math.hypot(p.x - points[i - 1].x, p.z - points[i - 1].z);
    for (const k of [-1, 1]) {
      position.push(p.x + nx * k * width * 0.5, y, p.z + nz * k * width * 0.5);
      side.push(k);
      s.push(length);
    }
    if (i) {
      const v = i * 2;
      index.push(v - 2, v - 1, v, v - 1, v + 1, v);
    }
  });
  const g = new THREE.BufferGeometry();
  const count = points.length * 2;
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
  g.setAttribute('aS', new THREE.Float32BufferAttribute(s, 1));
  g.setAttribute('aLength', new THREE.Float32BufferAttribute(new Array(count).fill(length), 1));
  g.setAttribute('aEdge', new THREE.Float32BufferAttribute(new Array(count).fill(edge), 1));
  g.setAttribute('aInferred', new THREE.Float32BufferAttribute(new Array(count).fill(inferred ? 1 : 0), 1));
  g.setIndex(index);
  return g;
}

/** Position at fraction f of a polyline's length. */
export function along(points: { x: number; z: number }[], f: number, out: { x: number; z: number; nx: number; nz: number }) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  let left = Math.min(1, Math.max(0, f)) * total;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dz = points[i].z - points[i - 1].z;
    const d = Math.hypot(dx, dz);
    if (left <= d || i === points.length - 1) {
      const k = d ? Math.min(1, left / d) : 0;
      out.x = points[i - 1].x + dx * k;
      out.z = points[i - 1].z + dz * k;
      out.nx = d ? -dz / d : 0;
      out.nz = d ? dx / d : 0;
      return out;
    }
    left -= d;
  }
  return out;
}
