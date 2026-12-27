// World positions that HTML labels hang on. The scene writes them, the label layer reads them.
export interface Anchor { x: number; y: number; z: number; show: number }

export const anchors = new Map<string, Anchor>();

export function anchor(id: string, x: number, y: number, z: number, show: number) {
  const a = anchors.get(id);
  if (a) Object.assign(a, { x, y, z, show });
  else anchors.set(id, { x, y, z, show });
}
