// The way from the last crucible to the casting floor: past the sieve and the moulds, into the bed.
import type { Pour, Step } from '../state/pour';
import { progressOf } from '../state/pour';
import { route, stations, type Layout, type Point } from './layout';

export interface Runner {
  points: Point[];
  /** Length fraction at which each step's station is reached, in time order. */
  marks: { step: Step; at: number }[];
}

const lengthOf = (p: Point[]) => p.reduce((sum, q, i) => (i ? sum + Math.hypot(q.x - p[i - 1].x, q.z - p[i - 1].z) : 0), 0);

export function buildRunner(pour: Pour, layout: Layout): Runner | null {
  const cast = pour.steps.find((s) => s.kind === 'cast');
  const last = pour.chain[pour.chain.length - 1];
  const from = last ? layout.tables.get(last) : undefined;
  if (!cast || !from) return null;
  const st = stations(layout.bounds);
  const sieve = pour.steps.find((s) => s.kind === 'sieve');
  const moulds = pour.steps.find((s) => s.kind === 'moulds');
  const stops: { step: Step; to: Point }[] = [];
  if (sieve) stops.push({ step: sieve, to: st.sieve });
  if (moulds) stops.push({ step: moulds, to: { x: st.moulds.x - 7.4, z: st.moulds.z + 1.3 } });
  stops.push({ step: cast, to: { x: st.bed.x - 5, z: st.bed.z } });
  const others = [...layout.tables].filter(([name]) => name !== last).map(([, p]) => p);
  const points: Point[] = [];
  const ends: number[] = [];
  let at = from;
  for (const stop of stops) {
    const leg = route(at, stop.to, others, 0.3);
    // route() stops short of both ends, as it does at a crucible rim; close the gap at stations.
    points.push(...(points.length ? [at, ...leg] : leg), stop.to);
    ends.push(lengthOf(points));
    at = stop.to;
  }
  const total = lengthOf(points) || 1;
  return { points, marks: stops.map((s, i) => ({ step: s.step, at: ends[i] / total })) };
}

/** How far along the runner the metal has got at time t (0..1). */
export function runnerFront(runner: Runner, pour: Pour, t: number): number {
  let front = 0;
  let previous = 0;
  for (const { step, at } of runner.marks) {
    if (t >= step.t0) front = previous + (at - previous) * Math.min(1, progressOf(pour, step, t) * 1.6);
    previous = at;
  }
  return front;
}
