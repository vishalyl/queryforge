import * as THREE from 'three';
import { COMMON, OUTPUT, material } from './common';

/**
 * The melt inside a crucible. Geometry is a unit column: y in [0,1] up the side, aTop = 1 on the surface.
 * aMelt = (heat, fill, band, visibility). band > 0 means only one vertical slice of the vessel is hot,
 * which is how an index search reads differently from a full scan.
 */
export const meltMaterial = () =>
  material(
    {
      vertexShader: /* glsl */ `
        attribute float aTop; attribute vec4 aMelt;
        varying vec3 vP; varying vec3 vL; varying vec4 vMelt; varying float vTop; varying float vY; varying float vSeed;
        void main() {
          float level = aMelt.y * 1.9;
          float y = 0.42 + position.y * level;
          float r = mix(0.80, 1.0, clamp((y - 0.4) / 2.0, 0.0, 1.0)) * 0.915;
          vec3 p = vec3(position.x * r, y, position.z * r);
          if (aTop > 0.5) p.y += 0.004;
          mat4 m = modelMatrix * instanceMatrix;
          vec4 wp = m * vec4(aMelt.y > 0.0 ? p : vec3(0.0), 1.0);
          vP = wp.xyz; vL = p; vMelt = aMelt; vTop = aTop; vY = position.y;
          vSeed = fract(instanceMatrix[3][0] * 0.137 + instanceMatrix[3][2] * 0.291);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vP; varying vec3 vL; varying vec4 vMelt; varying float vTop; varying float vY; varying float vSeed;
        ${COMMON}
        /* distance to the nearest cell border: the cracks in the skin */
        float cracks(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          float d1 = 8.0, d2 = 8.0;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            vec2 g = vec2(x, y);
            vec2 o = vec2(hash21(i + g), hash21(i + g + 19.19));
            o = 0.5 + 0.4 * sin(uTime * 0.35 + 6.2831 * o);
            float d = length(g + o - f);
            if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
          }
          return d2 - d1;
        }
        void main() {
          float heat = vMelt.x;
          float ang = atan(vL.z, vL.x);
          if (vMelt.z > 0.5) {
            float band = smoothstep(0.5, 0.36, abs(ang - 1.5708));
            heat = mix(0.22, max(heat, 0.6), band);
          }
          vec3 col;
          if (vTop > 0.5) {
            float c = cracks(vL.xz * 2.4 + vSeed * 17.0);
            float open = smoothstep(0.05 + heat * 0.35, 0.0, c);
            float plate = fbm(vL.xz * 5.0 + vSeed * 9.0 + uTime * 0.05);
            float t = mix(0.14 + plate * 0.2 + heat * heat * 0.6, 0.55 + heat * 0.45, open);
            col = ramp(t) * (0.55 + open * (0.7 + heat * 1.4) + heat * heat * 0.7);
            col += ramp(0.5 + heat * 0.5) * smoothstep(0.62, 0.95, length(vL.xz)) * (0.2 + heat);
          } else {
            vec2 uv = vec2(ang * 1.35 + vSeed * 11.0, vL.y * 1.7 - uTime * (0.03 + heat * 0.16));
            float flow = fbm(uv * 1.7 + vec2(fbm(uv * 0.9 + uTime * 0.04), 0.0) * 1.6);
            float vein = smoothstep(0.11, 0.0, abs(flow - 0.5));
            float depth = smoothstep(0.0, 1.0, vY);
            float t = 0.2 + depth * 0.13 + flow * 0.12 + vein * (0.2 + heat * 0.2) + heat * 0.42;
            col = ramp(t) * (0.55 + depth * 0.3 + vein * 0.5 + heat * heat * 0.75);
            /* bright meniscus where the surface meets the wall */
            col += ramp(0.45 + heat * 0.55) * smoothstep(0.93, 1.0, vY) * (0.5 + heat);
          }
          gl_FragColor = vec4(col * vMelt.w + vec3(0.004) * (1.0 - vMelt.w), 1.0);
          ${OUTPUT}
        }`,
    },
    false,
  );

/** Open column plus its surface, merged, with the aTop flag. */
export function meltGeometry(): THREE.BufferGeometry {
  const side = new THREE.CylinderGeometry(1, 1, 1, 40, 6, true).translate(0, 0.5, 0);
  const top = new THREE.CircleGeometry(1, 40).rotateX(-Math.PI / 2).translate(0, 1, 0);
  const parts = [side, top];
  const position: number[] = [];
  const flag: number[] = [];
  const index: number[] = [];
  let base = 0;
  parts.forEach((g, k) => {
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      position.push(p.getX(i), p.getY(i), p.getZ(i));
      flag.push(k);
    }
    for (const i of g.getIndex()!.array) index.push(base + i);
    base += p.count;
    g.dispose();
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  out.setAttribute('aTop', new THREE.Float32BufferAttribute(flag, 1));
  out.setIndex(index);
  return out;
}
