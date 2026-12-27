// Shared GLSL. Every material is its own shader so that the only light in the hall is the metal:
// uSpots holds one (x, z, heat, presence) per crucible and lights the floor, the iron and the glass.
import * as THREE from 'three';

export const MAX_SPOTS = 48;

export const shared = {
  uTime: { value: 0 },
  uSpots: { value: Array.from({ length: MAX_SPOTS }, () => new THREE.Vector4()) },
  uSpotCount: { value: 0 },
  /** The metal that is being poured or cast right now, as one extra light: (x, z, strength, unused). */
  uPourLight: { value: new THREE.Vector4() },
};

export const COMMON = /* glsl */ `
uniform float uTime;

float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { return noise(p) * 0.55 + noise(p * 2.13 + 7.1) * 0.3 + noise(p * 4.37 + 3.3) * 0.15; }

/* Heat ramp in linear light: #2A0F0A, #B3240F, #FF6A1A, #FFB347, #FFF3DC. */
vec3 ramp(float h) {
  h = clamp(h, 0.0, 1.0) * 4.0;
  vec3 c = mix(vec3(0.023, 0.005, 0.003), vec3(0.45, 0.018, 0.005), clamp(h, 0.0, 1.0));
  c = mix(c, vec3(1.0, 0.144, 0.01), clamp(h - 1.0, 0.0, 1.0));
  c = mix(c, vec3(1.0, 0.451, 0.063), clamp(h - 2.0, 0.0, 1.0));
  return mix(c, vec3(1.0, 0.9, 0.72), clamp(h - 3.0, 0.0, 1.0));
}

/* A small dim foundry, seen in reflections: warm horizon, a cool window high left, a warm door right. */
vec3 envColor(vec3 d) {
  vec3 c = mix(vec3(0.004, 0.004, 0.005), vec3(0.02, 0.022, 0.027), clamp(d.y * 0.5 + 0.5, 0.0, 1.0));
  c += vec3(0.11, 0.035, 0.008) * pow(1.0 - abs(d.y), 6.0);
  float cool = max(dot(d, normalize(vec3(-0.65, 0.55, 0.5))), 0.0);
  c += vec3(0.32, 0.5, 0.68) * (pow(cool, 60.0) * 1.6 + pow(cool, 8.0) * 0.12);
  float warm = max(dot(d, normalize(vec3(0.85, 0.22, 0.35))), 0.0);
  c += vec3(1.0, 0.42, 0.12) * (pow(warm, 90.0) * 1.2 + pow(warm, 6.0) * 0.06);
  float top = max(dot(d, normalize(vec3(0.1, 0.9, -0.4))), 0.0);
  c += vec3(0.5, 0.46, 0.4) * pow(top, 30.0) * 0.5;
  return c;
}
`;

export const LIGHTS = /* glsl */ `
#define MAX_SPOTS ${MAX_SPOTS}
uniform vec4 uSpots[MAX_SPOTS];
uniform int uSpotCount;
uniform vec4 uPourLight;

vec3 hallLight(vec3 p, vec3 n) {
  vec3 sum = vec3(0.07, 0.07, 0.078);
  sum += vec3(0.26, 0.28, 0.31) * max(dot(n, normalize(vec3(-0.5, 0.75, 0.35))), 0.0);
  sum += vec3(0.14, 0.09, 0.06) * max(dot(n, normalize(vec3(0.7, 0.4, 0.6))), 0.0);
  for (int i = 0; i < MAX_SPOTS; i++) {
    if (i >= uSpotCount) break;
    vec4 s = uSpots[i];
    vec3 d = vec3(s.x, 3.0, s.y) - p;
    float d2 = dot(d, d);
    if (d2 > 110.0) continue;
    float nl = 0.3 + 0.7 * max(dot(n, d * inversesqrt(d2)), 0.0);
    sum += ramp(0.3 + s.z * 0.42) * s.w * (0.42 + s.z * s.z * 3.2) * nl / (1.0 + 0.3 * d2) * smoothstep(110.0, 30.0, d2);
  }
  vec3 q = vec3(uPourLight.x, 1.2, uPourLight.y) - p;
  float q2 = dot(q, q);
  sum += vec3(1.0, 0.42, 0.09) * uPourLight.z * (0.3 + 0.7 * max(dot(n, normalize(q)), 0.0)) * 3.2 / (1.0 + 0.16 * q2);
  return sum;
}
`;

export const OUTPUT = /* glsl */ `
#include <tonemapping_fragment>
#include <colorspace_fragment>
`;

export function material(params: THREE.ShaderMaterialParameters & { uniforms?: Record<string, THREE.IUniform> }, lit = true) {
  return new THREE.ShaderMaterial({
    ...params,
    uniforms: { uTime: shared.uTime, ...(lit ? { uSpots: shared.uSpots, uSpotCount: shared.uSpotCount, uPourLight: shared.uPourLight } : {}), ...params.uniforms },
  });
}
