// Where crucibles stand and how channels run across the floor. Pure and seeded by database id,
// so a database always looks the same.
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force-3d';
import type { Schema } from '../api/types';

export interface Point { x: number; z: number }
export interface Layout {
  tables: Map<string, Point>;
  channels: Map<string, Point[]>;
  bridges: (Point & { angle: number })[];
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
}

/** Size of a crucible in the hall; its geometry is modelled at radius 1. */
export const VESSEL = 1.75;
const narrow = () => typeof matchMedia === 'function' && matchMedia('(max-width: 768px)').matches;
const RIM = 1.12 * VESSEL;

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
export function seeded(seed: number): () => number {
  let a = seed || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Node { name: string; x: number; y: number }

function placeTables(schema: Schema): Map<string, Point> {
  const linked = new Set(schema.edges.flatMap((e) => [e.from_table, e.to_table]));
  const connected = schema.tables.filter((t) => linked.has(t.name));
  const loose = schema.tables.filter((t) => !linked.has(t.name));
  const random = seeded(hashString(schema.id));
  const nodes: Node[] = connected.map((t, i) => {
    const a = (i / connected.length) * Math.PI * 2 + random() * 0.6;
    const r = 5 + random() * 3;
    return { name: t.name, x: Math.cos(a) * r * 1.6, y: Math.sin(a) * r };
  });
  const links = schema.edges
    .filter((e) => e.from_table !== e.to_table)
    .map((e) => ({ source: e.from_table, target: e.to_table }));
  const sim = forceSimulation(nodes, 2)
    .randomSource(random)
    .force('link', forceLink(links).id((n: Node) => n.name).distance(7).strength(0.4))
    .force('charge', forceManyBody().strength(-48).distanceMax(20))
    .force('collide', forceCollide(3.45).iterations(3))
    .force('x', forceX(0).strength(narrow() ? 0.16 : 0.035))
    .force('y', forceY(0).strength(narrow() ? 0.07 : 0.22))
    .stop();
  sim.tick(400);

  const out = new Map<string, Point>();
  // Centre, then turn so that the widest direction runs left to right.
  const n = nodes.length || 1;
  const cx = nodes.reduce((s, p) => s + p.x, 0) / n;
  const cy = nodes.reduce((s, p) => s + p.y, 0) / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of nodes) {
    sxx += (p.x - cx) ** 2;
    syy += (p.y - cy) ** 2;
    sxy += (p.x - cx) * (p.y - cy);
  }
  const turn = -0.5 * Math.atan2(2 * sxy, sxx - syy);
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  for (const p of nodes) out.set(p.name, { x: (p.x - cx) * c - (p.y - cy) * s, z: (p.x - cx) * s + (p.y - cy) * c });

  // Tables without keys stand along the back wall.
  const backZ = Math.min(0, ...[...out.values()].map((p) => p.z)) - (connected.length ? 4.6 : 0);
  const perRow = Math.max(8, Math.ceil(Math.sqrt(loose.length) * 2));
  loose.forEach((t, i) => {
    const row = Math.floor(i / perRow);
    const inRow = Math.min(perRow, loose.length - row * perRow);
    out.set(t.name, { x: ((i % perRow) - (inRow - 1) / 2) * 4.4, z: backZ - row * 4.4 });
  });
  const zs = [...out.values()].map((p) => p.z);
  const shift = (Math.min(...zs) + Math.max(...zs)) / 2;
  // A little deeper than the force layout leaves it: the camera looks down at a slant.
  for (const p of out.values()) p.z = (p.z - shift) * (narrow() ? 1.1 : 1.32);
  return out;
}

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);

/** A channel from a to b that bends around every other crucible. */
export function route(a: Point, b: Point, others: Point[], side: number): Point[] {
  const N = 40;
  const len = dist(a, b) || 1;
  const ux = (b.x - a.x) / len;
  const uz = (b.z - a.z) / len;
  const bend = side * Math.min(2.2, len * 0.18);
  let pts: Point[] = Array.from({ length: N + 1 }, (_, i) => {
    const t = i / N;
    const k = Math.sin(Math.PI * t) * bend;
    return { x: a.x + (b.x - a.x) * t - uz * k, z: a.z + (b.z - a.z) * t + ux * k };
  });
  const clear = 2.8;
  for (let pass = 0; pass < 60; pass++) {
    for (let i = 1; i < N; i++) {
      const p = pts[i];
      for (const o of others) {
        const d = dist(p, o);
        if (d >= clear) continue;
        const nx = d > 1e-4 ? (p.x - o.x) / d : -uz;
        const nz = d > 1e-4 ? (p.z - o.z) / d : ux;
        p.x += nx * (clear - d) * 0.5;
        p.z += nz * (clear - d) * 0.5;
      }
    }
    pts = pts.map((p, i) =>
      i === 0 || i === N ? p : { x: (pts[i - 1].x + p.x * 2 + pts[i + 1].x) / 4, z: (pts[i - 1].z + p.z * 2 + pts[i + 1].z) / 4 },
    );
  }
  return trimEnds(pts, a, b);
}

/** Cut the parts of the line that lie inside the two crucibles. */
function trimEnds(pts: Point[], a: Point, b: Point): Point[] {
  const inner = pts.filter((p) => dist(p, a) > RIM && dist(p, b) > RIM);
  const first = inner[0] ?? pts[Math.floor(pts.length / 2)];
  const last = inner[inner.length - 1] ?? first;
  const onRim = (c: Point, toward: Point) => {
    const d = dist(c, toward) || 1;
    return { x: c.x + ((toward.x - c.x) / d) * RIM, z: c.z + ((toward.z - c.z) / d) * RIM };
  };
  return [onRim(a, first), ...inner, onRim(b, last)];
}

/** A key that points into its own table is drawn as a loop beside the crucible. */
function loop(c: Point, k: number): Point[] {
  return Array.from({ length: 25 }, (_, i) => {
    const a = -0.9 + (i / 24) * 1.8 + Math.PI * (0.75 + k * 0.5);
    const r = RIM + Math.sin((i / 24) * Math.PI) * 0.9;
    return { x: c.x + Math.cos(a) * r, z: c.z + Math.sin(a) * r };
  });
}

function crossing(a: Point, b: Point, c: Point, d: Point): Point | null {
  const den = (b.x - a.x) * (d.z - c.z) - (b.z - a.z) * (d.x - c.x);
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * (d.z - c.z) - (c.z - a.z) * (d.x - c.x)) / den;
  const u = ((c.x - a.x) * (b.z - a.z) - (c.z - a.z) * (b.x - a.x)) / den;
  return t > 0 && t < 1 && u > 0 && u < 1 ? { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t } : null;
}

function connect(schema: Schema, tables: Map<string, Point>): Pick<Layout, 'channels' | 'bridges'> {
  const channels = new Map<string, Point[]>();
  const pairSeen = new Map<string, number>();
  for (const e of schema.edges) {
    const a = tables.get(e.from_table);
    const b = tables.get(e.to_table);
    if (!a || !b) continue;
    const key = [e.from_table, e.to_table].sort().join('|');
    const k = pairSeen.get(key) ?? 0;
    pairSeen.set(key, k + 1);
    if (e.from_table === e.to_table) {
      channels.set(e.id, loop(a, k));
      continue;
    }
    const others = [...tables].filter(([name]) => name !== e.from_table && name !== e.to_table).map(([, p]) => p);
    // Parallel keys between the same two tables fan out to both sides.
    const side = k === 0 ? 0.25 : (k % 2 ? 1 : -1) * Math.ceil(k / 2);
    channels.set(e.id, route(a, b, others, side * (e.from_table < e.to_table ? 1 : -1)));
  }

  const bridges: Layout['bridges'] = [];
  const list = [...channels.values()];
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++)
      for (let p = 1; p < list[i].length; p++)
        for (let q = 1; q < list[j].length; q++) {
          const hit = crossing(list[i][p - 1], list[i][p], list[j][q - 1], list[j][q]);
          if (hit && ![...tables.values()].some((t) => dist(t, hit) < 3) && !bridges.some((b) => dist(b, hit) < 1)) {
            bridges.push({ ...hit, angle: Math.atan2(list[i][p].z - list[i][p - 1].z, list[i][p].x - list[i][p - 1].x) });
          }
        }

  return { channels, bridges };
}

export function layoutSchema(schema: Schema): Layout {
  const tables = placeTables(schema);
  const { channels, bridges } = connect(schema, tables);
  const all = [...tables.values(), ...[...channels.values()].flat()];
  const xs = all.map((p) => p.x);
  const zs = all.map((p) => p.z);
  const bounds = { minX: Math.min(-6, ...xs) - 2, maxX: Math.max(6, ...xs) + 2, minZ: Math.min(-3, ...zs) - 2, maxZ: Math.max(3, ...zs) + 2 };
  return { tables, channels, bridges, bounds };
}

/** The casting floor in front of the hall: sieve and slag, mould rack, casting bed. */
export function stations(bounds: Layout['bounds']) {
  const front = bounds.maxZ;
  const cx = (bounds.minX + bounds.maxX) / 2;
  return {
    sieve: { x: cx - 10.4, z: front + 4.4 },
    slag: { x: cx - 11.6, z: front + 7.2 },
    moulds: { x: cx, z: front + 3.4 },
    bed: { x: cx, z: front + 8.2 },
  };
}

/** The visitor has dragged a crucible: it stands there now and its channels follow. The frame stays put. */
export function moveTable(schema: Schema, layout: Layout, name: string, to: Point): Layout {
  const b = layout.bounds;
  const tables = new Map(layout.tables);
  tables.set(name, { x: Math.min(b.maxX, Math.max(b.minX, to.x)), z: Math.min(b.maxZ, Math.max(b.minZ, to.z)) });
  return { tables, bounds: b, ...connect(schema, tables) };
}
