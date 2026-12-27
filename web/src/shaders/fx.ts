import * as THREE from 'three';
import { COMMON, OUTPUT, material } from './common';

/** Burner flames: an open drum around the base of a crucible. aLevel: 0 off, 0.25 pilot, 1 full. */
export const flameMaterial = () =>
  material(
    {
      vertexShader: /* glsl */ `
        attribute float aLevel;
        varying float vLevel; varying vec2 vUv; varying float vSeed;
        void main() {
          vLevel = aLevel; vUv = uv; vSeed = instanceMatrix[3][0];
          vec3 p = position;
          p.y *= 0.35 + aLevel * 0.9;
          gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(aLevel > 0.001 ? p : vec3(0.0), 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying float vLevel; varying vec2 vUv; varying float vSeed;
        ${COMMON}
        void main() {
          float jets = pow(abs(sin(vUv.x * 3.14159 * 22.0)), 3.0);
          float lick = noise(vec2(vUv.x * 44.0 + vSeed, vUv.y * 3.0 - uTime * 7.0));
          float h = (1.0 - vUv.y) - lick * 0.55;
          float a = clamp(h * 1.8, 0.0, 1.0) * jets;
          vec3 base = mix(vec3(0.05, 0.22, 0.6), vec3(1.0, 0.3, 0.03), smoothstep(0.05, 0.45, vUv.y));
          gl_FragColor = vec4(base * a * (0.6 + vLevel * 2.6), 1.0);
          ${OUTPUT}
        }`,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    },
    false,
  );

/** Soft round sprite for sparks and, in low quality, for the glow that bloom would give. */
export const glowMaterial = () =>
  material(
    {
      vertexShader: /* glsl */ `
        attribute float aSize; attribute vec3 aColor;
        varying vec3 vColor;
        uniform float uScale;
        void main() {
          vColor = aColor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uScale / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = pow(max(0.0, 1.0 - d), 2.0);
          if (a <= 0.0) discard;
          gl_FragColor = vec4(vColor * a, 1.0);
          ${OUTPUT}
        }`,
      uniforms: { uScale: { value: 1000 } },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    },
    false,
  );

/** Flat molten surface for the casting bed and the moulds; uHeat cools it, uTint is its resting colour. */
export const pourSurfaceMaterial = () =>
  material(
    {
      vertexShader: /* glsl */ `
        attribute vec2 aPour;
        varying vec3 vP; varying vec2 vPour;
        void main() {
          vec4 lp = vec4(position, 1.0);
          #ifdef USE_INSTANCING
            lp = instanceMatrix * lp;
          #endif
          vec4 wp = modelMatrix * lp;
          vP = wp.xyz; vPour = aPour;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vP; varying vec2 vPour;
        ${COMMON}
        void main() {
          float heat = vPour.x;
          float flow = fbm(vP.xz * 2.2 + vec2(uTime * (0.05 + heat * 0.3), vP.y));
          float skin = smoothstep(0.1, 0.0, abs(flow - 0.5));
          vec3 hot = ramp(0.42 + heat * 0.45 + skin * 0.2) * (0.35 + heat * heat * 2.2 + skin * 0.4);
          vec3 cold = vec3(0.42, 0.27, 0.075) * (0.14 + 0.2 * flow);
          gl_FragColor = vec4(mix(cold, hot, smoothstep(0.0, 0.55, heat)) * vPour.y + vec3(0.003) * (1.0 - vPour.y), 1.0);
          ${OUTPUT}
        }`,
    },
    false,
  );
