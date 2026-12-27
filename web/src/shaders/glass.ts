import * as THREE from 'three';
import { COMMON, OUTPUT, material } from './common';

/**
 * Thick cast glass: fresnel rim, reflections of the hall, small bubbles and fake thickness.
 * No transmission pass. Drawn twice (back faces, then front) with premultiplied blending.
 * aInfo = (heat of the melt inside, fill 0..1, visibility 0..1).
 */
export const glassMaterial = (side: THREE.Side, flat: boolean) =>
  material(
    {
      defines: flat ? { FLAT_GLASS: '' } : {},
      vertexShader: /* glsl */ `
        attribute vec3 aInfo;
        varying vec3 vP; varying vec3 vN; varying vec3 vL; varying vec3 vInfo;
        void main() {
          mat4 m = modelMatrix * instanceMatrix;
          vec4 wp = m * vec4(position, 1.0);
          vP = wp.xyz; vN = normalize(mat3(m) * normal); vL = position; vInfo = aInfo;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vP; varying vec3 vN; varying vec3 vL; varying vec3 vInfo;
        ${COMMON}
        void main() {
          vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
          vec3 v = normalize(cameraPosition - vP);
          float ndv = clamp(dot(n, v), 0.0, 1.0);
          float fres = pow(1.0 - ndv, 3.0);
          float level = 0.42 + vInfo.y * 1.9;
          float under = vInfo.y > 0.0 ? smoothstep(level + 0.12, level - 0.05, vL.y) : 0.0;
          float heat = vInfo.x;
          vec3 glow = ramp(0.25 + heat * 0.55) * (0.05 + heat * heat * 0.55);
          #ifdef FLAT_GLASS
            vec3 col = vec3(0.05, 0.065, 0.072) * (0.4 + fres * 2.0) + glow * (0.2 + fres) * under;
            float alpha = 0.06 + fres * 0.4;
          #else
            vec3 r = reflect(-v, n);
            vec3 col = envColor(r) * (0.35 + fres * 2.4);
            col += vec3(0.02, 0.035, 0.042) * (0.25 + fres * 3.0);
            /* light scattered through the wall from the melt, strongest at grazing angles */
            col += glow * under * (0.10 + 1.3 * pow(1.0 - ndv, 2.0));
            col += glow * smoothstep(0.22, 0.0, abs(vL.y - level)) * 0.35 * step(0.001, vInfo.y);
            float ang = atan(vL.z, vL.x);
            vec2 cell = vec2(ang * 9.0, vL.y * 11.0);
            vec2 id = floor(cell);
            float pick = hash21(id);
            float b = smoothstep(0.2, 0.06, length(fract(cell) - 0.5 - (vec2(hash21(id + 1.7), hash21(id + 5.1)) - 0.5) * 0.5));
            b *= step(0.9, pick);
            col += (vec3(0.14, 0.17, 0.2) + glow * under * 1.5) * b;
            /* two soft vertical streaks, as on a blown vessel */
            float streak = pow(max(0.0, cos(ang - 2.35)), 80.0) * 0.55 + pow(max(0.0, cos(ang - 0.55)), 200.0) * 0.3;
            col += vec3(0.35, 0.46, 0.55) * streak * smoothstep(0.45, 0.9, vL.y) * smoothstep(2.4, 1.9, vL.y) * (gl_FrontFacing ? 0.5 : 0.15);
            float alpha = 0.035 + fres * 0.5 + b * 0.2;
          #endif
          float rim = smoothstep(2.33, 2.42, vL.y);
          col += vec3(0.09, 0.11, 0.13) * rim;
          alpha = clamp(alpha + rim * 0.35, 0.0, 0.92);
          gl_FragColor = vec4(col, alpha) * vInfo.z;
          ${OUTPUT}
        }`,
      transparent: true,
      depthWrite: false,
      premultipliedAlpha: true,
      side,
    },
    false,
  );
