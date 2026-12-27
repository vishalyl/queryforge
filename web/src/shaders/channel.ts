import * as THREE from 'three';
import { COMMON, LIGHTS, OUTPUT, material } from './common';

export const MAX_EDGES = 96;

export function channelUniforms() {
  return {
    /** (filled front 0..1, heat, reverse, unmeasured) per channel */
    uEdge: { value: Array.from({ length: MAX_EDGES }, () => new THREE.Vector4()) },
    /** (how far the idle light has run 0..1, highlight 0..1, dim 0..1, hidden) per channel */
    uShow: { value: Array.from({ length: MAX_EDGES }, () => new THREE.Vector4()) },
  };
}
export type ChannelUniforms = ReturnType<typeof channelUniforms>;

const VERTEX = /* glsl */ `
#define MAX_EDGES ${MAX_EDGES}
uniform vec4 uEdge[MAX_EDGES]; uniform vec4 uShow[MAX_EDGES];
attribute float aEdge; attribute float aSide; attribute float aS; attribute float aLength; attribute float aInferred;
varying vec3 vP; varying float vSide; varying float vS; varying float vLength; varying float vInferred; varying vec4 vEdge; varying vec4 vShow;
void main() {
  int e = int(aEdge + 0.5);
  vEdge = uEdge[e]; vShow = uShow[e];
  vSide = aSide; vS = aS; vLength = aLength; vInferred = aInferred;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vP = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

/** The cut channel itself: iron lips and the liquid light lying in the trough. */
export const channelMaterial = (uniforms: ChannelUniforms) =>
  material({
    uniforms,
    vertexShader: VERTEX,
    fragmentShader: /* glsl */ `
      varying vec3 vP; varying float vSide; varying float vS; varying float vLength; varying float vInferred; varying vec4 vEdge; varying vec4 vShow;
      ${COMMON}
      ${LIGHTS}
      void main() {
        if (vShow.w > 0.5) discard;
        float t = vS / max(vLength, 0.001);
        if (t > vShow.x + 0.001) discard;
        float side = abs(vSide);
        float s = vEdge.z > 0.5 ? 1.0 - t : t;
        /* iron lips */
        float lip = smoothstep(0.52, 0.6, side);
        vec3 n = normalize(vec3(0.0, 1.0, 0.0) + vec3(noise(vP.xz * 9.0) - 0.5, 0.0, noise(vP.zx * 9.0) - 0.5) * 0.5);
        vec3 iron = vec3(0.022, 0.024, 0.026) * (0.6 + fbm(vP.xz * 6.0)) * hallLight(vP, n) * 9.0;
        iron += vec3(0.02, 0.024, 0.03) * smoothstep(0.12, 0.0, abs(side - 0.62));
        /* the trough */
        float speed = 0.35 + vEdge.y * 1.4;
        vec2 uv = vec2(vS * 1.4 - uTime * speed * (vEdge.z > 0.5 ? -1.0 : 1.0), vSide * 1.6);
        float flow = fbm(uv + fbm(uv * 0.7));
        float thread = smoothstep(0.52, 0.0, side);
        vec3 idle = ramp(0.3 + flow * 0.22) * thread * thread * (0.28 + flow * 0.62);
        if (vInferred > 0.5) {
          float dash = step(fract(vS * 1.6), 0.55);
          idle = vec3(0.11, 0.27, 0.39) * thread * dash * (0.9 + flow);
        }
        idle += vec3(0.16, 0.34, 0.45) * vShow.y * thread;
        idle *= 1.0 - vShow.z * 0.85;
        vec3 trough = vec3(0.006, 0.004, 0.004) + idle;
        float filled = step(s, vEdge.x) * step(0.001, vEdge.x);
        if (filled > 0.5) {
          if (vEdge.w > 0.5) {
            trough = vec3(0.16, 0.15, 0.14) * smoothstep(0.34, 0.2, side);
          } else {
            float head = smoothstep(0.12, 0.0, (vEdge.x - s) * vLength / 4.0) * step(vEdge.x, 0.999);
            float h = 0.42 + vEdge.y * 0.3 + flow * 0.3 + head * 0.35 - side * 0.3;
            trough = ramp(h) * (0.35 + vEdge.y * vEdge.y * 1.7 + head * 2.0) * smoothstep(0.56, 0.3, side);
          }
        }
        /* the running light of the opening */
        float front = smoothstep(0.9, 0.0, (vShow.x - t) * vLength) * step(vShow.x, 0.999);
        trough += vec3(1.0, 0.7, 0.35) * front * thread * 2.2;
        gl_FragColor = vec4(mix(trough, iron, lip), 1.0);
        ${OUTPUT}
      }`,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

/** The light the channel spills on the sand beside it. */
export const spillMaterial = (uniforms: ChannelUniforms) =>
  material(
    {
      uniforms,
      vertexShader: VERTEX,
      fragmentShader: /* glsl */ `
        varying vec3 vP; varying float vSide; varying float vS; varying float vLength; varying float vInferred; varying vec4 vEdge; varying vec4 vShow;
        ${COMMON}
        void main() {
          if (vShow.w > 0.5) discard;
          float t = vS / max(vLength, 0.001);
          if (t > vShow.x) discard;
          float s = vEdge.z > 0.5 ? 1.0 - t : t;
          float fall = pow(max(0.0, 1.0 - abs(vSide)), 2.2);
          float filled = step(s, vEdge.x) * step(0.001, vEdge.x) * (1.0 - vEdge.w);
          vec3 col = (vInferred > 0.5 ? vec3(0.02, 0.06, 0.1) : vec3(0.05, 0.011, 0.002)) * (1.0 - vShow.z * 0.85);
          col += vec3(0.03, 0.09, 0.13) * vShow.y;
          col += vec3(0.6, 0.17, 0.025) * filled * vEdge.y * vEdge.y;
          gl_FragColor = vec4(col * fall, 1.0);
          ${OUTPUT}
        }`,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    },
    false,
  );
