/** DOM nodes of the floating labels, by anchor id. */
export const labelNodes = new Map<string, HTMLElement>();

// One callback per id, for good. A new function on each render would make React detach and attach
// again, hiding the label under the pointer until the next frame: it then flickers and cannot be clicked.
const refs = new Map<string, (node: HTMLElement | null) => void>();

export function labelRef(id: string) {
  let ref = refs.get(id);
  if (!ref) {
    ref = (node) => {
      if (node) {
        node.style.visibility = 'hidden';
        labelNodes.set(id, node);
      } else labelNodes.delete(id);
    };
    refs.set(id, ref);
  }
  return ref;
}

/** A label's centre and size on the screen, in pixels. */
export interface Plate { x: number; y: number; w: number; h: number }

const GAP = 4;
const MOST = 36;

/** Slides neighbouring names apart sideways, each by at most a little, so that both stay readable. */
export function separate(plates: Plate[]): void {
  const home = plates.map((p) => p.x);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < plates.length; i++) {
      for (let j = i + 1; j < plates.length; j++) {
        const [a, b] = plates[i].x <= plates[j].x ? [i, j] : [j, i];
        const p = plates[a];
        const q = plates[b];
        const over = (p.w + q.w) / 2 + GAP - (q.x - p.x);
        if (!p.w || !q.w || over <= 0 || Math.abs(p.y - q.y) >= (p.h + q.h) / 2) continue;
        p.x = Math.max(home[a] - MOST, p.x - over / 2);
        q.x = Math.min(home[b] + MOST, q.x + over / 2);
      }
    }
  }
}
