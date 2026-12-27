import * as THREE from 'three';
import { COMMON, LIGHTS, OUTPUT, material } from './common';

/** Blackened cast iron with worn edges. aWear (0..1) marks edges; instanceColor tints a part. */
export const ironMaterial = (color = '#2b2d2f', rough = 0.45) =>
  material({
    uniforms: { uColor: { value: new THREE.Color(color) }, uRough: { value: rough } },
    vertexShader: /* glsl */ `
      attribute float aWear;
      varying vec3 vP; varying vec3 vN; varying float vWear; varying vec3 vTint; varying vec3 vLocal;
      void main() {
        vec4 lp = vec4(position, 1.0); vec3 n = normal;
        #ifdef USE_INSTANCING
          lp = instanceMatrix * lp; n = mat3(instanceMatrix) * n;
        #endif
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #else
          vTint = vec3(1.0);
        #endif
        vec4 wp = modelMatrix * lp;
        vP = wp.xyz; vN = normalize(mat3(modelMatrix) * n); vWear = aWear; vLocal = position;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uRough;
      varying vec3 vP; varying vec3 vN; varying float vWear; varying vec3 vTint; varying vec3 vLocal;
      ${COMMON}
      ${LIGHTS}
      void main() {
        vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
        vec3 v = normalize(cameraPosition - vP);
        float grain = fbm(vP.xz * 7.0 + vP.y * 5.0);
        n = normalize(n + (vec3(noise(vP.xy * 23.0), noise(vP.yz * 23.0), noise(vP.zx * 23.0)) - 0.5) * 0.18);
        vec3 albedo = uColor * vTint * (0.7 + 0.6 * grain);
        albedo = mix(albedo, vec3(0.2, 0.17, 0.14), vWear * smoothstep(0.35, 0.75, grain));
        vec3 light = hallLight(vP, n);
        vec3 col = albedo * light * 3.2;
        float fres = pow(1.0 - max(dot(n, v), 0.0), 4.0);
        col += envColor(reflect(-v, n)) * (0.16 + 0.5 * fres + 0.35 * vWear) * (1.0 - uRough * 0.5);
        col += light * fres * 0.25;
        gl_FragColor = vec4(col, 1.0);
        ${OUTPUT}
      }`,
    side: THREE.DoubleSide,
  });
