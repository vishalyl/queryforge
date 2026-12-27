declare module 'd3-force-3d' {
  /* The package ships no types; only what layout.ts calls is declared. */
  /* eslint-disable @typescript-eslint/no-explicit-any */
  export const forceSimulation: (nodes: any[], dimensions?: number) => any;
  export const forceLink: (links: any[]) => any;
  export const forceManyBody: () => any;
  export const forceCollide: (radius: number) => any;
  export const forceX: (x: number) => any;
  export const forceY: (y: number) => any;
}
