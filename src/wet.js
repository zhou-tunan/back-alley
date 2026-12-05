import * as THREE from 'three';

// Rain-soaked surfaces. Every level material is patched in the shader: albedo darkens and roughness drops,
// more so on faces that look up. The ground additionally gets puddles (low spots of the asphalt's height
// map fill first), rain ripples in them, and a planar reflection that replaces the environment reflection.

const NOISE = /* glsl */ `
float wetHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float wetNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(wetHash(i), wetHash(i + vec2(1.0, 0.0)), u.x), mix(wetHash(i + vec2(0.0, 1.0)), wetHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float wetFbm(vec2 p) {
  return wetNoise(p) * 0.62 + wetNoise(p * 2.07 + 11.3) * 0.38;
}
`;

// Walls, trims, props. Vertical faces get streaky run-off rather than a uniform sheen.
const SURFACE = /* glsl */ `
{
  vec3 wetN = inverseTransformDirection(normal, viewMatrix);
  float wetUp = smoothstep(0.15, 0.75, wetN.y);
  float wetStreak = wetFbm(vec2((vWetPos.x + vWetPos.z) * 2.3, vWetPos.y * 0.3));
  float wetAmount = uWet * mix(mix(0.25, 0.8, smoothstep(0.35, 0.7, wetStreak)), 1.0, wetUp);
  diffuseColor.rgb *= mix(1.0, 0.58, wetAmount);
  roughnessFactor = mix(roughnessFactor, max(roughnessFactor * 0.45, 0.06), wetAmount);
}
`;

const GROUND_PARS = /* glsl */ `
uniform sampler2D uReflMap;
uniform mat4 uReflMatrix;
uniform float uReflOn;
uniform sampler2D uHeightMap;
uniform float uPuddle;

vec2 wetRippleLayer(vec2 p, float t) {
  vec2 cell = floor(p);
  vec2 f = fract(p) - 0.5;
  float seed = wetHash(cell);
  float time = fract(t * (0.75 + seed * 0.6) + seed * 7.0);
  vec2 centre = (vec2(wetHash(cell + 3.1), wetHash(cell + 7.7)) - 0.5) * 0.4;
  vec2 d = f - centre;
  float dist = length(d);
  float radius = time * 0.28;
  float band = 1.0 - smoothstep(0.0, 0.06, abs(dist - radius));
  float ring = sin((dist - radius) * 70.0) * band * (1.0 - time);
  return d / max(dist, 1e-4) * ring;
}
vec2 wetRipples(vec2 p, float t) {
  return wetRippleLayer(p * 3.1, t) + wetRippleLayer(p * 4.3 + 17.0, t + 0.37) * 0.8;
}
`;

// Runs after the normal map: where the water stands, and how it bends the surface normal.
const GROUND_SURFACE = /* glsl */ `
vec3 wetN = inverseTransformDirection(normal, viewMatrix);
float wetHeight = texture2D(uHeightMap, vMapUv).r;
float wetMacro = wetFbm(vWetPos.xz * 0.42) * 0.75 + wetNoise(vWetPos.xz * 1.7 + 5.0) * 0.25;
float wetLevel = wetMacro + (wetHeight - 0.5) * 0.22;
float wetPuddle = (1.0 - smoothstep(uPuddle - 0.045, uPuddle, wetLevel)) * uWet;
diffuseColor.rgb *= mix(1.0, 0.45, uWet * mix(0.7, 1.0, wetPuddle));
roughnessFactor = mix(roughnessFactor * mix(1.0, 0.4, uWet), 0.02, wetPuddle);
vec2 wetRipple = wetRipples(vWetPos.xz, uTime) * wetPuddle * 0.22;
wetN = normalize(mix(wetN, vec3(wetRipple.x, 1.0, wetRipple.y), wetPuddle * 0.97));
normal = normalize((viewMatrix * vec4(wetN, 0.0)).xyz);
`;

// Runs after lighting: swap the environment reflection for the mirrored scene. Rough wet asphalt is sampled
// with a vertical smear, which is what stretches lamp reflections into streaks towards the viewer.
const GROUND_REFLECTION = /* glsl */ `
if (uReflOn > 0.5) {
  vec3 wetV = normalize(cameraPosition - vWetPos);
  float wetNoV = clamp(dot(wetN, wetV), 0.0, 1.0);
  vec3 wetF0 = mix(vec3(0.04), diffuseColor.rgb, metalnessFactor);
  vec3 wetF = wetF0 + (1.0 - wetF0) * pow(1.0 - wetNoV, 5.0);
  vec4 wetClip = uReflMatrix * vec4(vWetPos + vec3(wetN.x, 0.0, wetN.z) * 0.4, 1.0);
  vec2 wetUv = wetClip.xy / wetClip.w;
  float wetStretch = roughnessFactor * 0.12;
  float wetLod = roughnessFactor * 7.5;
  vec3 wetRefl = vec3(0.0);
  float wetSum = 0.0;
  for (int i = 0; i < 5; i++) {
    float t = (float(i) - 2.0) * 0.5;
    float w = exp(-t * t * 1.6);
    wetRefl += textureLod(uReflMap, wetUv + vec2(0.0, t * wetStretch), wetLod).rgb * w;
    wetSum += w;
  }
  wetRefl /= wetSum;
  reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, wetRefl * wetF, mix(0.55, 1.0, wetPuddle));
}
`;

export function createWetness(textures) {
  const uniforms = {
    uWet: { value: 1 },
    uTime: { value: 0 },
    uPuddle: { value: 0.44 },
    uHeightMap: { value: textures.asphalt_02.Displacement },
    uReflMap: { value: null },
    uReflMatrix: { value: new THREE.Matrix4() },
    uReflOn: { value: 0 },
  };

  function apply(material, ground = false) {
    if (material.userData.wet) return;
    material.userData.wet = true;
    material.customProgramCacheKey = () => (ground ? 'wet-ground' : 'wet-surface');
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWetPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWetPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      let fragment = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\n${NOISE}\nvarying vec3 vWetPos;\nuniform float uWet;\nuniform float uTime;\n${ground ? GROUND_PARS : ''}`,
        )
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${ground ? GROUND_SURFACE : SURFACE}`);
      if (ground) fragment = fragment.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${GROUND_REFLECTION}`);
      shader.fragmentShader = fragment;
    };
    material.needsUpdate = true;
  }

  return {
    uniforms,
    apply,
    update(time) {
      uniforms.uTime.value = time;
    },
  };
}

// Mirror image of the scene about the ground plane y = 0, rendered at reduced resolution with mipmaps
// (the mip chain is the roughness blur). Nothing in the level sits below the plane, so no clip plane is needed.
export function createReflection() {
  const target = new THREE.WebGLRenderTarget(8, 8, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const camera = new THREE.PerspectiveCamera();
  camera.layers.set(0);
  camera.matrixAutoUpdate = true;
  const matrix = new THREE.Matrix4();
  const eye = new THREE.Vector3();
  const look = new THREE.Vector3();
  const rotation = new THREE.Matrix4();

  return {
    target,
    matrix,
    setSize(width, height) {
      target.setSize(Math.max(2, Math.round(width)), Math.max(2, Math.round(height)));
    },
    update(mainCamera) {
      eye.setFromMatrixPosition(mainCamera.matrixWorld);
      if (eye.y < 0.02) return false;
      rotation.extractRotation(mainCamera.matrixWorld);
      look.set(0, 0, -1).applyMatrix4(rotation).add(eye);
      camera.position.set(eye.x, -eye.y, eye.z);
      camera.up.set(0, 1, 0).applyMatrix4(rotation);
      camera.up.y *= -1;
      camera.lookAt(look.x, -look.y, look.z);
      camera.near = mainCamera.near;
      camera.far = mainCamera.far;
      camera.updateMatrixWorld();
      camera.projectionMatrix.copy(mainCamera.projectionMatrix);
      camera.projectionMatrixInverse.copy(mainCamera.projectionMatrixInverse);
      matrix
        .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
        .multiply(camera.projectionMatrix)
        .multiply(camera.matrixWorldInverse);
      return true;
    },
    render(renderer, scene, hidden = []) {
      const previous = renderer.getRenderTarget();
      const visibility = hidden.map((object) => object.visible);
      for (const object of hidden) object.visible = false;
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(previous);
      hidden.forEach((object, index) => {
        object.visible = visibility[index];
      });
    },
  };
}
