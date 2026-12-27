import { COMMON, LIGHTS, OUTPUT, material } from './common';

/** Graphite sand with fine raked lines, soft contact shadows and the pools of light under the melt. */
export const floorMaterial = () =>
  material({
    uniforms: { uCentre: { value: [0, 0] }, uExtent: { value: [20, 14] } },
    vertexShader: /* glsl */ `
      varying vec3 vP;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vP = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec2 uCentre; uniform vec2 uExtent;
      varying vec3 vP;
      ${COMMON}
      ${LIGHTS}
      void main() {
        vec2 p = vP.xz;
        /* raked lines: they swirl around each vessel, as a rake would be drawn around it */
        float nearest = 100.0; vec2 at = vec2(0.0); float shadow = 1.0;
        for (int i = 0; i < MAX_SPOTS; i++) {
          if (i >= uSpotCount) break;
          vec4 s = uSpots[i];
          float d = distance(p, s.xy);
          if (d < nearest) { nearest = d; at = s.xy; }
          shadow *= 1.0 - 0.75 * s.w * smoothstep(2.3, 1.45, d);
        }
        float warp = noise(p * 0.11) * 0.9 + noise(p * 0.9) * 0.08;
        float straight = (p.y + p.x * 0.06 + warp) * 9.0;
        float ring = nearest * 9.0;
        float k = smoothstep(4.0, 3.4, nearest);
        float phase = mix(straight, ring, k);
        float fade = clamp(1.6 - fwidth(phase) * 0.55, 0.0, 1.0);
        vec2 dir = k > 0.5 ? normalize(p - at + 0.0001) : vec2(0.0, 1.0);
        float slope = cos(phase) * 0.11 * fade;
        float grain = noise(p * 31.0);
        vec3 n = normalize(vec3(dir.x * slope + (grain - 0.5) * 0.35, 1.0, dir.y * slope + (noise(p.yx * 29.0) - 0.5) * 0.35));
        vec3 albedo = vec3(0.02, 0.017, 0.016) * (0.72 + 0.55 * fbm(p * 1.3) + 0.3 * grain);
        albedo *= 0.96 + 0.04 * sin(phase) * fade;
        vec3 col = albedo * hallLight(vP, n) * 7.0 * shadow;
        /* the iron hearth each vessel stands on: a riveted ring set into the sand */
        if (nearest < 3.0) {
          float plate = smoothstep(2.62, 2.55, nearest) * smoothstep(1.5, 1.6, nearest);
          vec2 rel = p - at;
          float ang = atan(rel.y, rel.x);
          float rivet = smoothstep(0.1, 0.05, length(vec2((fract(ang * 2.5465) - 0.5) * nearest * 0.39, nearest - 2.36)));
          float groove = smoothstep(0.05, 0.0, abs(nearest - 2.14)) + smoothstep(0.04, 0.0, abs(nearest - 2.57));
          vec3 iron = vec3(0.017, 0.018, 0.019) * (0.7 + 0.7 * fbm(p * 4.0)) * hallLight(vP, vec3(0.0, 1.0, 0.0)) * 7.0;
          iron += vec3(0.05, 0.045, 0.04) * rivet * (0.4 + hallLight(vP, vec3(0.0, 1.0, 0.0)).r);
          iron *= 1.0 - groove * 0.6;
          col = mix(col, iron * (0.45 + 0.55 * smoothstep(1.55, 2.2, nearest)), plate);
        }
        col += vec3(0.05, 0.07, 0.095) * step(0.985, hash21(floor(p * 38.0))) * shadow * 0.35;
        /* every vessel throws its heat onto the sand; a hotter one, one the query is using, throws more */
        for (int i = 0; i < MAX_SPOTS; i++) {
          if (i >= uSpotCount) break;
          vec4 s = uSpots[i];
          vec2 r = p - s.xy;
          float pool = exp(-dot(r, r) / 11.0) + 0.3 * exp(-dot(r, r) / 48.0);
          col += vec3(1.0, 0.3, 0.05) * s.z * s.w * pool * 0.05 * (0.6 + 0.8 * fbm(p * 2.2)) * smoothstep(1.45, 2.0, length(r));
        }
        float edge = length((p - uCentre) / uExtent);
        col = mix(col, vec3(0.0075, 0.0065, 0.006), smoothstep(0.5, 1.3, edge));
        gl_FragColor = vec4(col, 1.0);
        ${OUTPUT}
      }`,
  });
