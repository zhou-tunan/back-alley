import * as THREE from 'three';
import { canvasTexture } from './fx.js';

const WARM = 0xffb060;
const COOL = 0xd4e2ff;
const FIRE = 0xff7a2a;
const DOWN = new THREE.Vector3(0, -1, 0);

// Night sky, fog, the practical lights of the alley, fake light shafts and halos, and the reflection probe
// that turns the lit alley itself into the environment map.
export function setupEnvironment({ scene, renderer, assets, level, physics }) {
  const hdri = assets.envMap;
  hdri.mapping = THREE.EquirectangularReflectionMapping;
  scene.background = hdri;
  scene.backgroundIntensity = 0.3;
  scene.backgroundBlurriness = 0.3;
  scene.environment = hdri;
  scene.environmentIntensity = 0.25;
  scene.fog = new THREE.FogExp2(0x0a0d14, 0.028);

  const shadowLights = [];
  function spot(name, color, intensity, position, target, angle, penumbra, distance, shadow) {
    const light = new THREE.SpotLight(color, intensity, distance, angle, penumbra, 2);
    light.name = name;
    light.position.copy(position);
    light.target.position.copy(target);
    light.layers.enable(1); // the weapon is drawn by its own camera, on layer 1
    if (shadow) {
      light.castShadow = true;
      light.shadow.mapSize.set(2048, 2048);
      light.shadow.camera.near = 0.25;
      light.shadow.camera.far = distance;
      light.shadow.bias = -0.0005;
      light.shadow.normalBias = 0.03;
      light.shadow.autoUpdate = false; // refreshed on demand, see update()
      light.shadow.needsUpdate = true;
      shadowLights.push(light);
    }
    scene.add(light, light.target);
    return light;
  }

  const pole = spot('pole-lamp', WARM, 120, new THREE.Vector3(1.95, 2.86, -4.2), new THREE.Vector3(1.95, 0, -4.2), 1.2, 0.5, 16, true);
  const wall = spot('wall-lamp', WARM, 80, new THREE.Vector3(-1.9, 3.76, -1.2), new THREE.Vector3(-1.9, 0, -1.2), 1.2, 0.5, 16, true);
  const security = spot('security-light', COOL, 60, new THREE.Vector3(0, 3.28, -8.74), new THREE.Vector3(0, 0, -7.9), 0.95, 0.7, 14, false);

  // The flood light on the far wall that lights the target field: the dummies' shadows are thrown back
  // towards the firing line. Its shadow map is refreshed only while something out there is moving.
  const floodSpec = level.range.lights.flood;
  const flood = spot('range-flood', COOL, 340, floodSpec.position, floodSpec.target, 0.95, 0.45, 26, true);
  const roomLights = level.range.lights.rooms.map((position, index) => {
    const light = new THREE.PointLight(0xdfe8ff, 24, 9, 2);
    light.name = `room-light-${index}`;
    light.position.copy(position);
    light.layers.enable(1);
    scene.add(light);
    return light;
  });
  // A work light under the fire-escape deck, so the ladder can be found in its dark corner.
  const ladderLamp = level.ladderLamp ? new THREE.PointLight(WARM, 10, 7, 2) : null;
  if (ladderLamp) {
    ladderLamp.name = 'ladder-lamp';
    ladderLamp.position.copy(level.ladderLamp);
    ladderLamp.layers.enable(1);
    scene.add(ladderLamp);
  }

  const barrel = level.colliders.find((collider) => collider.name === 'barrel_stove');
  const firePosition = new THREE.Vector3(1.95, 0.9, 1.3);
  // The fire burns inside the barrel, on its axis: the box's max corner is 0.3 m off the axis, which put the
  // flame (and the light) in the air beside the rim. The stove is open at the top, so the flame starts below it.
  if (barrel) {
    firePosition.set(
      (barrel.box.min.x + barrel.box.max.x) / 2,
      barrel.box.max.y - 0.1,
      (barrel.box.min.z + barrel.box.max.z) / 2,
    );
  }
  const fire = new THREE.PointLight(FIRE, 14, 8, 2);
  fire.name = 'fire';
  fire.position.copy(firePosition).add(new THREE.Vector3(0, 0.28, 0));
  fire.layers.enable(1);
  scene.add(fire);

  const fill = new THREE.HemisphereLight(0x2a3550, 0x0b0907, 0.3);
  fill.layers.enable(1);
  scene.add(fill);

  const cone = (color, intensity, angle, penumbra) => ({
    position: new THREE.Vector3(),
    direction: new THREE.Vector3(0, -1, 0),
    color: new THREE.Color(color),
    intensity,
    cosOuter: Math.cos(angle),
    cosInner: Math.cos(angle * (1 - penumbra)),
  });
  // Shared with the rain and splash shaders (and with smoke tinting): where each light is and how it points.
  const lamps = [
    { ...cone(WARM, pole.intensity, pole.angle, pole.penumbra), position: pole.position.clone() },
    { ...cone(WARM, wall.intensity, wall.angle, wall.penumbra), position: wall.position.clone() },
    { ...cone(COOL, security.intensity, security.angle, security.penumbra), position: security.position.clone(), direction: security.target.position.clone().sub(security.position).normalize() },
    { ...cone(FIRE, fire.intensity, 3.1, 0), position: fire.position.clone(), cosOuter: -2, cosInner: -1 },
    { ...cone(COOL, flood.intensity, flood.angle, flood.penumbra), position: flood.position.clone(), direction: flood.target.position.clone().sub(flood.position).normalize() },
    ...(ladderLamp ? [{ ...cone(WARM, ladderLamp.intensity, 3.1, 0), position: ladderLamp.position.clone(), cosOuter: -2, cosInner: -1 }] : []),
  ];

  /* ---- light shafts and halos (layer 2: main view only) ---- */
  const shaftGeometryCache = new Map();
  function addShaft(light, color, strength) {
    const length = light.position.y / Math.max(0.2, -light.target.position.clone().sub(light.position).normalize().y);
    const radius = Math.tan(light.angle) * length;
    const key = `${radius.toFixed(2)}x${length.toFixed(2)}`;
    let geometry = shaftGeometryCache.get(key);
    if (!geometry) {
      geometry = new THREE.ConeGeometry(radius, length, 48, 1, true);
      geometry.translate(0, -length / 2, 0); // apex at the light, opening downwards
      shaftGeometryCache.set(key, geometry);
    }
    const material = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(color) }, uStrength: { value: strength } },
      vertexShader: /* glsl */ `
        varying vec3 vNormalView;
        varying vec3 vView;
        varying float vHeight;
        void main() {
          vHeight = uv.y;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vNormalView = normalMatrix * normal;
          vView = -mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uStrength;
        varying vec3 vNormalView;
        varying vec3 vView;
        varying float vHeight;
        void main() {
          float facing = abs(dot(normalize(vNormalView), normalize(vView)));
          float glow = pow(facing, 2.4) * pow(vHeight, 1.5) * uStrength;
          gl_FragColor = vec4(uColor * glow, 1.0);
        }`,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.layers.set(2);
    mesh.position.copy(light.position);
    mesh.quaternion.setFromUnitVectors(DOWN, light.target.position.clone().sub(light.position).normalize());
    mesh.renderOrder = 5;
    scene.add(mesh);
  }
  addShaft(pole, WARM, 0.05);
  addShaft(wall, WARM, 0.04);
  addShaft(security, COOL, 0.06);

  const haloTexture = canvasTexture(128, (g, c) => {
    const gradient = g.createRadialGradient(c, c, 0, c, c, c);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.15, 'rgba(255,255,255,0.45)');
    gradient.addColorStop(0.45, 'rgba(255,255,255,0.1)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gradient;
    g.fillRect(0, 0, c * 2, c * 2);
  });
  function addHalo(position, color, strength, size) {
    const material = new THREE.SpriteMaterial({
      map: haloTexture,
      color: new THREE.Color(color).multiplyScalar(strength),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      fog: false,
      toneMapped: false,
    });
    const sprite = new THREE.Sprite(material);
    sprite.position.copy(position);
    sprite.scale.setScalar(size);
    sprite.layers.set(2);
    sprite.renderOrder = 6;
    scene.add(sprite);
  }
  addHalo(pole.position.clone().add(new THREE.Vector3(0, 0.4, 0)), WARM, 1.6, 1.7);
  addHalo(wall.position.clone().add(new THREE.Vector3(0, 0.45, 0)), WARM, 1.4, 1.5);
  addHalo(security.position.clone(), COOL, 1.8, 1.3);
  addHalo(flood.position.clone(), COOL, 2.2, 1.8);
  if (ladderLamp) addHalo(ladderLamp.position.clone(), WARM, 1.3, 0.8);

  /* ---- reflection / ambient probe ---- */
  // The alley lights itself: render it into a cube map from eye height and use that (prefiltered) as the
  // environment. A second pass picks up one bounce of that first result.
  function captureProbe() {
    const target = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
    const cubeCamera = new THREE.CubeCamera(0.1, 80, target);
    cubeCamera.position.set(0, 1.7, 0);
    cubeCamera.layers.set(0);
    const pmrem = new THREE.PMREMGenerator(renderer);
    renderer.shadowMap.needsUpdate = true;
    cubeCamera.update(renderer, scene);
    const first = pmrem.fromCubemap(target.texture);
    scene.environment = first.texture;
    scene.environmentIntensity = 1;
    cubeCamera.update(renderer, scene);
    const second = pmrem.fromCubemap(target.texture);
    scene.environment = second.texture;
    first.dispose();
    target.dispose();
    pmrem.dispose();
    renderer.setRenderTarget(null);
  }

  let cursor = 0;
  let sinceRefresh = 0;
  let sinceFlood = 0;
  let lampInterval = 0.2;
  let floodInterval = 0.1;
  const fireBase = fire.intensity;

  return {
    lamps,
    lights: { pole, wall, security, fire, fill, flood, rooms: roomLights, ladder: ladderLamp },
    firePosition,
    captureProbe,

    // Shadow maps of the fixed lamps are rendered once and only refreshed (one lamp per tick) while
    // something in the scene is moving. The flood light over the target field is refreshed more often, since
    // that is where the dummies fall and ride their rails.
    update(dt, elapsed, moving = false) {
      fire.intensity = fireBase * (0.82 + 0.12 * Math.sin(elapsed * 11.3) * Math.sin(elapsed * 7.1 + 1.3) + 0.1 * Math.sin(elapsed * 23.7));
      sinceRefresh += dt;
      if (sinceRefresh >= lampInterval && physics.anyAwake()) {
        sinceRefresh = 0;
        shadowLights[cursor++ % shadowLights.length].shadow.needsUpdate = true;
      }
      sinceFlood += dt;
      if (sinceFlood >= floodInterval && (moving || physics.anyAwake())) {
        sinceFlood = 0;
        flood.shadow.needsUpdate = true;
      }
    },

    setQuality(quality) {
      // Every shadow refresh draws the scene again, so the preset decides how often one may happen.
      lampInterval = quality.shadowInterval ?? 0.2;
      floodInterval = quality.floodInterval ?? 0.1;
      for (const light of shadowLights) {
        if (light.shadow.mapSize.x === quality.shadowSize) continue;
        light.shadow.mapSize.set(quality.shadowSize, quality.shadowSize);
        if (light.shadow.map) {
          light.shadow.map.dispose();
          light.shadow.map = null;
        }
        light.shadow.needsUpdate = true;
      }
    },
  };
}
