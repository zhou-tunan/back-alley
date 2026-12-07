import * as THREE from 'three';
import { GROUP } from './physics.js';

// Everything that is light or dust rather than matter: rain, splashes, sparks, smoke, bullet holes,
// ejected casings, glass shards and the fire in the barrel. Particle visuals live on layer 2 so the
// mirrored reflection and the environment probe do not pay for them.

const MAX_LAMPS = 8;
const MAX_RAIN = 9000;
const MAX_SPLASH = 1400;
const MAX_SPARKS = 700;
const MAX_PUFFS = 28;
const MAX_CASINGS = 24;
const MAX_SHARDS = 36;

const LAMP_GLSL = /* glsl */ `
#define NUM_LAMPS ${MAX_LAMPS}
uniform vec3 uLampPos[NUM_LAMPS];
uniform vec3 uLampDir[NUM_LAMPS];
uniform vec3 uLampColor[NUM_LAMPS];
uniform vec2 uLampCone[NUM_LAMPS];
vec3 lampLight(vec3 p) {
  vec3 light = vec3(0.0);
  for (int i = 0; i < NUM_LAMPS; i++) {
    vec3 L = p - uLampPos[i];
    float d2 = dot(L, L);
    float spot = smoothstep(uLampCone[i].x, uLampCone[i].y, dot(L * inversesqrt(max(d2, 1e-4)), uLampDir[i]));
    light += uLampColor[i] * spot / (1.0 + d2);
  }
  return light;
}
`;

const HASH_GLSL = /* glsl */ `
float fxHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
`;

// Rain does not fall under a roof - except through the openings left in it.
const SHELTER_HOLES = 6;
const SHELTER_GLSL = /* glsl */ `
uniform vec3 uShelterMin;
uniform vec3 uShelterSize;
uniform vec4 uShelterHoles[${SHELTER_HOLES}];
float sheltered(vec3 p) {
  vec3 q = p - uShelterMin;
  float inside = step(0.0, q.x) * step(q.x, uShelterSize.x) * step(0.0, q.y) * step(q.y, uShelterSize.y) * step(0.0, q.z) * step(q.z, uShelterSize.z);
  float open = 0.0;
  for (int i = 0; i < ${SHELTER_HOLES}; i++) {
    vec4 h = uShelterHoles[i];
    open = max(open, step(h.x, p.x) * step(p.x, h.z) * step(h.y, p.z) * step(p.z, h.w));
  }
  return inside * (1.0 - open);
}
`;

export function canvasTexture(size, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d'), size / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function decalTexture(kind) {
  return canvasTexture(128, (g, c) => {
    let seed = kind === 'concrete' ? 11 : kind === 'metal' ? 23 : 37;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    if (kind === 'concrete') {
      g.fillStyle = 'rgba(158,153,144,0.92)';
      g.beginPath();
      for (let i = 0; i <= 16; i++) {
        const angle = (i / 16) * Math.PI * 2;
        const radius = c * (0.4 + random() * 0.34);
        const x = c + Math.cos(angle) * radius;
        const y = c + Math.sin(angle) * radius;
        if (i) g.lineTo(x, y);
        else g.moveTo(x, y);
      }
      g.closePath();
      g.fill();
      g.strokeStyle = 'rgba(26,25,23,0.75)';
      g.lineWidth = 1.2;
      for (let i = 0; i < 6; i++) {
        let angle = random() * Math.PI * 2;
        let x = c + Math.cos(angle) * c * 0.12;
        let y = c + Math.sin(angle) * c * 0.12;
        g.beginPath();
        g.moveTo(x, y);
        for (let step = 0; step < 5; step++) {
          angle += (random() - 0.5) * 0.7;
          x += Math.cos(angle) * c * 0.13;
          y += Math.sin(angle) * c * 0.13;
          g.lineTo(x, y);
        }
        g.stroke();
      }
      const crater = g.createRadialGradient(c, c, 0, c, c, c * 0.5);
      crater.addColorStop(0, 'rgba(6,6,6,1)');
      crater.addColorStop(0.26, 'rgba(18,17,16,0.96)');
      crater.addColorStop(0.5, 'rgba(64,61,57,0.55)');
      crater.addColorStop(1, 'rgba(64,61,57,0)');
      g.fillStyle = crater;
      g.fillRect(0, 0, c * 2, c * 2);
    } else if (kind === 'metal') {
      const scorch = g.createRadialGradient(c, c, c * 0.1, c, c, c * 0.62);
      scorch.addColorStop(0, 'rgba(8,8,8,0.6)');
      scorch.addColorStop(1, 'rgba(8,8,8,0)');
      g.fillStyle = scorch;
      g.fillRect(0, 0, c * 2, c * 2);
      g.strokeStyle = 'rgba(198,198,204,0.96)';
      g.lineWidth = c * 0.1;
      g.beginPath();
      g.arc(c, c, c * 0.2, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = '#040404';
      g.beginPath();
      g.arc(c, c, c * 0.13, 0, Math.PI * 2);
      g.fill();
    } else {
      g.strokeStyle = 'rgba(228,238,244,0.88)';
      g.lineWidth = 1.3;
      for (let i = 0; i < 13; i++) {
        let angle = (i / 13) * Math.PI * 2 + random() * 0.3;
        let x = c + Math.cos(angle) * c * 0.06;
        let y = c + Math.sin(angle) * c * 0.06;
        g.beginPath();
        g.moveTo(x, y);
        const reach = c * (0.45 + random() * 0.5);
        while (Math.hypot(x - c, y - c) < reach) {
          angle += (random() - 0.5) * 0.35;
          x += Math.cos(angle) * c * 0.09;
          y += Math.sin(angle) * c * 0.09;
          g.lineTo(x, y);
        }
        g.stroke();
      }
      for (const radius of [0.28, 0.52, 0.78]) {
        for (let i = 0; i < 4; i++) {
          const start = random() * Math.PI * 2;
          g.beginPath();
          g.arc(c, c, c * radius, start, start + 0.5 + random() * 0.9);
          g.stroke();
        }
      }
      g.fillStyle = 'rgba(10,12,14,0.95)';
      g.beginPath();
      g.arc(c, c, c * 0.07, 0, Math.PI * 2);
      g.fill();
    }
  });
}

export function createFx(scene, physics, lamps, materials) {
  const group = new THREE.Group();
  group.name = 'fx';
  scene.add(group);

  /* ---- lamp data shared by the rain and splash shaders ---- */
  const lampUniforms = {
    uLampPos: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Vector3()) },
    uLampDir: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Vector3(0, -1, 0)) },
    uLampColor: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Vector3()) },
    uLampCone: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Vector2(-2, -1)) },
  };
  const time = { value: 0 };
  const ambient = { value: new THREE.Vector3(0.012, 0.016, 0.024) };
  const temporary = new THREE.Vector3();

  function setLamps() {
    for (let i = 0; i < MAX_LAMPS; i++) {
      const lamp = lamps[i];
      if (!lamp) {
        lampUniforms.uLampColor.value[i].set(0, 0, 0);
        continue;
      }
      lampUniforms.uLampPos.value[i].copy(lamp.position);
      lampUniforms.uLampDir.value[i].copy(lamp.direction);
      lampUniforms.uLampColor.value[i].set(lamp.color.r, lamp.color.g, lamp.color.b).multiplyScalar(lamp.intensity);
      lampUniforms.uLampCone.value[i].set(lamp.cosOuter, lamp.cosInner);
    }
  }

  // CPU copy of lampLight(), for tinting smoke and dust so they sit in the scene's light.
  // `target` is a Color while `ambient` is the Vector3 the shaders read, so its components are taken by hand:
  // copying one into the other would leave r, g and b undefined, and a NaN colour in the HDR buffer is
  // smeared across the whole frame by the bloom mip chain.
  function lightAt(point, target) {
    target.setRGB(ambient.value.x, ambient.value.y, ambient.value.z);
    for (const lamp of lamps) {
      temporary.subVectors(point, lamp.position);
      const d2 = temporary.lengthSq();
      const cos = temporary.normalize().dot(lamp.direction);
      const k = (THREE.MathUtils.smoothstep(cos, lamp.cosOuter, lamp.cosInner) * lamp.intensity) / (1 + d2);
      target.r += lamp.color.r * k;
      target.g += lamp.color.g * k;
      target.b += lamp.color.b * k;
    }
    return target;
  }

  /* ---- rain ---- */
  // One set of shelter uniforms, shared by the rain and the splashes.
  const shelterUniforms = {
    uShelterMin: { value: new THREE.Vector3(0, -100, 0) },
    uShelterSize: { value: new THREE.Vector3(0, 0, 0) },
    uShelterHoles: { value: Array.from({ length: SHELTER_HOLES }, () => new THREE.Vector4(0, 0, 0, 0)) },
  };
  const rainUniforms = {
    ...lampUniforms,
    ...shelterUniforms,
    uTime: time,
    uEye: { value: new THREE.Vector3() },
    uBox: { value: new THREE.Vector3(13, 7, 13) },
    uWind: { value: new THREE.Vector3(0.9, 0, 0.35) },
    uLength: { value: 0.34 },
    uWidth: { value: 0.0045 },
    uPixel: { value: 0.001 },
    uGain: { value: 0.02 },
    uAmbient: ambient,
  };
  const rainQuad = new THREE.PlaneGeometry(1, 1);
  rainQuad.translate(0, 0.5, 0);
  const rainGeometry = new THREE.InstancedBufferGeometry();
  rainGeometry.index = rainQuad.index;
  rainGeometry.setAttribute('position', rainQuad.attributes.position);
  {
    const seeds = new Float32Array(MAX_RAIN * 4);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    rainGeometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  }
  rainGeometry.instanceCount = 5000;
  const rain = new THREE.Mesh(
    rainGeometry,
    new THREE.ShaderMaterial({
      uniforms: rainUniforms,
      transparent: true,
      depthWrite: false,
      // The streak is built from `side = cross(dir, toEye)` and runs back up the fall line, which winds it
      // clockwise as seen from the eye: without this it is back-face culled and no drop is ever drawn.
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        uniform float uTime;
        uniform vec3 uEye;
        uniform vec3 uBox;
        uniform vec3 uWind;
        uniform float uLength;
        uniform float uWidth;
        uniform float uPixel;
        uniform float uGain;
        uniform vec3 uAmbient;
        varying vec3 vColor;
        varying vec2 vQuad;
        ${LAMP_GLSL}
        ${SHELTER_GLSL}
        void main() {
          float speed = mix(7.5, 10.5, aSeed.w);
          vec3 p0 = aSeed.xyz * uBox;
          p0.y -= uTime * speed;
          p0.xz += uWind.xz * uTime;
          // each drop keeps a fixed world position and wraps around the camera
          vec3 p = mod(p0 - uEye + uBox * 0.5, uBox) - uBox * 0.5 + uEye;
          vec3 dir = normalize(vec3(uWind.x, -speed, uWind.z));
          vec3 toEye = uEye - p;
          float dist = length(toEye);
          vec3 side = normalize(cross(dir, toEye));
          float width = max(uWidth, dist * uPixel * 1.1); // never thinner than about a pixel
          vec3 world = p - dir * (position.y * uLength * mix(0.7, 1.3, aSeed.w)) + side * (position.x * width);
          gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
          float fade = smoothstep(0.35, 1.2, dist) * (1.0 - smoothstep(uBox.x * 0.36, uBox.x * 0.5, dist));
          float roof = sheltered(p);
          fade *= 1.0 - roof;
          // Under the roof the drop is thrown out of clip space rather than drawn black: a black additive
          // quad still writes alpha, and that leaves a faint streak in the finished frame.
          if (roof > 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          vColor = (lampLight(p) * uGain + uAmbient) * fade * (uWidth / width);
          vQuad = vec2(position.x * 2.0, position.y);
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying vec2 vQuad;
        void main() {
          float across = 1.0 - abs(vQuad.x);
          float along = smoothstep(0.0, 0.2, vQuad.y) * (1.0 - smoothstep(0.55, 1.0, vQuad.y));
          gl_FragColor = vec4(vColor * across * along, 1.0);
        }`,
    }),
  );
  rain.frustumCulled = false;
  rain.layers.set(2);
  rain.renderOrder = 10;
  group.add(rain);

  /* ---- splashes where drops hit the ground ---- */
  const splashUniforms = {
    ...lampUniforms,
    ...shelterUniforms,
    uTime: time,
    uArea: { value: new THREE.Vector4(-2.5, -9, 18, 18) },
    uGain: { value: 0.05 },
    uAmbient: ambient,
  };
  const splashQuad = new THREE.PlaneGeometry(1, 1);
  const splashGeometry = new THREE.InstancedBufferGeometry();
  splashGeometry.index = splashQuad.index;
  splashGeometry.setAttribute('position', splashQuad.attributes.position);
  {
    const seeds = new Float32Array(MAX_SPLASH * 4);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    splashGeometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  }
  splashGeometry.instanceCount = MAX_SPLASH;
  const splashes = new THREE.Mesh(
    splashGeometry,
    new THREE.ShaderMaterial({
      uniforms: splashUniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        uniform float uTime;
        uniform vec4 uArea;
        uniform float uGain;
        uniform vec3 uAmbient;
        varying vec3 vColor;
        varying vec2 vQuad;
        ${HASH_GLSL}
        ${LAMP_GLSL}
        ${SHELTER_GLSL}
        void main() {
          float t = uTime * mix(1.5, 2.6, aSeed.z) + aSeed.w * 13.0;
          float cycle = floor(t);
          float phase = fract(t);
          vec2 rnd = vec2(fxHash(aSeed.xy * 91.7 + cycle * 0.731), fxHash(aSeed.yx * 57.3 + cycle * 1.377));
          vec2 xz = uArea.xy + rnd * uArea.zw; // a new spot every cycle
          float size = mix(0.035, 0.1, aSeed.w) * (0.35 + phase);
          vec3 world = vec3(xz.x + position.x * size, 0.015, xz.y + position.y * size);
          gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
          float open = 1.0 - sheltered(world);
          if (open < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // under the roof: never rasterised
          vColor = (lampLight(world) * uGain + uAmbient * 1.5) * (1.0 - phase) * (1.0 - phase) * open;
          vQuad = position.xy * 2.0;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying vec2 vQuad;
        void main() {
          float r = length(vQuad);
          float ring = smoothstep(0.5, 0.75, r) * (1.0 - smoothstep(0.8, 1.0, r));
          float crown = (1.0 - smoothstep(0.0, 0.25, r)) * 0.6;
          gl_FragColor = vec4(vColor * (ring + crown), 1.0);
        }`,
    }),
  );
  splashes.frustumCulled = false;
  splashes.layers.set(2);
  splashes.renderOrder = 9;
  group.add(splashes);

  /* ---- sparks: short bright streaks with gravity ---- */
  const sparkPositions = new Float32Array(MAX_SPARKS * 6);
  const sparkColors = new Float32Array(MAX_SPARKS * 6);
  const sparkGeometry = new THREE.BufferGeometry();
  sparkGeometry.setAttribute('position', new THREE.BufferAttribute(sparkPositions, 3).setUsage(THREE.DynamicDrawUsage));
  sparkGeometry.setAttribute('color', new THREE.BufferAttribute(sparkColors, 3).setUsage(THREE.DynamicDrawUsage));
  const sparkLines = new THREE.LineSegments(
    sparkGeometry,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
  );
  sparkLines.frustumCulled = false;
  sparkLines.layers.set(2);
  group.add(sparkLines);
  const sparks = Array.from({ length: MAX_SPARKS }, () => ({
    life: 0,
    span: 1,
    position: new THREE.Vector3(0, -1000, 0),
    velocity: new THREE.Vector3(),
    color: new THREE.Color(),
    gravity: 9.8,
  }));
  let sparkCursor = 0;
  for (let i = 0; i < MAX_SPARKS; i++) sparkPositions.fill(-1000, i * 6, i * 6 + 6);

  function emitSparks(point, normal, count, { color = 0xffb060, speed = 4, spread = 0.8, life = 0.5, gravity = 9.8 } = {}) {
    for (let n = 0; n < count; n++) {
      const spark = sparks[sparkCursor];
      sparkCursor = (sparkCursor + 1) % MAX_SPARKS;
      spark.position.copy(point);
      spark.velocity
        .set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1)
        .multiplyScalar(spread)
        .add(normal)
        .normalize()
        .multiplyScalar(speed * (0.35 + Math.random() * 0.9));
      spark.color.set(color).multiplyScalar(3 + Math.random() * 5);
      spark.life = spark.span = life * (0.4 + Math.random() * 0.9);
      spark.gravity = gravity;
    }
  }

  function updateSparks(dt) {
    for (let i = 0; i < MAX_SPARKS; i++) {
      const spark = sparks[i];
      if (spark.life <= 0) continue;
      spark.life -= dt;
      const o = i * 6;
      if (spark.life <= 0) {
        sparkPositions.fill(-1000, o, o + 6);
        continue;
      }
      spark.velocity.y -= spark.gravity * dt;
      spark.velocity.multiplyScalar(Math.max(0, 1 - 1.2 * dt));
      spark.position.addScaledVector(spark.velocity, dt);
      if (spark.position.y < 0.012 && spark.velocity.y < 0) {
        spark.position.y = 0.012;
        spark.velocity.y *= -0.35;
        spark.velocity.x *= 0.6;
        spark.velocity.z *= 0.6;
      }
      const glow = Math.pow(spark.life / spark.span, 1.5);
      sparkPositions[o] = spark.position.x;
      sparkPositions[o + 1] = spark.position.y;
      sparkPositions[o + 2] = spark.position.z;
      sparkPositions[o + 3] = spark.position.x - spark.velocity.x * 0.03;
      sparkPositions[o + 4] = spark.position.y - spark.velocity.y * 0.03;
      sparkPositions[o + 5] = spark.position.z - spark.velocity.z * 0.03;
      sparkColors[o] = spark.color.r * glow;
      sparkColors[o + 1] = spark.color.g * glow;
      sparkColors[o + 2] = spark.color.b * glow;
      sparkColors[o + 3] = spark.color.r * glow * 0.15;
      sparkColors[o + 4] = spark.color.g * glow * 0.15;
      sparkColors[o + 5] = spark.color.b * glow * 0.15;
    }
    sparkGeometry.attributes.position.needsUpdate = true;
    sparkGeometry.attributes.color.needsUpdate = true;
  }

  /* ---- smoke and dust: soft sprites tinted by the light they sit in ---- */
  const puffTexture = canvasTexture(64, (g, c) => {
    const gradient = g.createRadialGradient(c, c, 0, c, c, c);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.45, 'rgba(255,255,255,0.45)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gradient;
    g.fillRect(0, 0, c * 2, c * 2);
  });
  const puffs = Array.from({ length: MAX_PUFFS }, () => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: puffTexture, transparent: true, depthWrite: false, opacity: 0 }));
    sprite.visible = false;
    sprite.layers.set(2);
    group.add(sprite);
    return { sprite, life: 0, span: 1, velocity: new THREE.Vector3(), size: 0.1, growth: 0.4, opacity: 0.3 };
  });
  let puffCursor = 0;
  const puffLight = new THREE.Color();

  function emitPuffs(point, normal, count, { albedo = 0.5, size = 0.1, speed = 0.6, life = 1, opacity = 0.3, growth = 0.5 } = {}) {
    lightAt(point, puffLight);
    for (let n = 0; n < count; n++) {
      const puff = puffs[puffCursor];
      puffCursor = (puffCursor + 1) % MAX_PUFFS;
      puff.sprite.position.copy(point).addScaledVector(normal, 0.03);
      puff.velocity.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).multiplyScalar(0.5).add(normal).multiplyScalar(speed * (0.4 + Math.random()));
      puff.life = puff.span = life * (0.7 + Math.random() * 0.6);
      puff.size = size * (0.7 + Math.random() * 0.6);
      puff.growth = growth;
      puff.opacity = opacity;
      puff.sprite.material.color.copy(puffLight).multiplyScalar(albedo);
      puff.sprite.material.rotation = Math.random() * Math.PI * 2;
      puff.sprite.visible = true;
    }
  }

  function updatePuffs(dt) {
    for (const puff of puffs) {
      if (puff.life <= 0) continue;
      puff.life -= dt;
      if (puff.life <= 0) {
        puff.sprite.visible = false;
        continue;
      }
      const age = 1 - puff.life / puff.span;
      puff.velocity.multiplyScalar(Math.max(0, 1 - 2.2 * dt));
      puff.velocity.y += 0.25 * dt; // warm dust drifts up a little
      puff.sprite.position.addScaledVector(puff.velocity, dt);
      puff.sprite.scale.setScalar(puff.size * (1 + age * puff.growth * 3));
      puff.sprite.material.opacity = puff.opacity * Math.min(age * 12, 1) * (1 - age) * (1 - age);
    }
  }

  /* ---- bullet holes: instanced decals, oldest replaced ---- */
  const DECAL_TYPES = {
    concrete: { size: 0.1, material: { roughness: 0.9, metalness: 0 } },
    metal: { size: 0.05, material: { roughness: 0.35, metalness: 0.7 } },
    glass: { size: 0.24, material: { roughness: 0.1, metalness: 0 } },
  };
  const DECAL_COUNT = 40;
  const decalQuad = new THREE.PlaneGeometry(1, 1);
  const decals = {};
  for (const [kind, spec] of Object.entries(DECAL_TYPES)) {
    const mesh = new THREE.InstancedMesh(
      decalQuad,
      new THREE.MeshStandardMaterial({
        map: decalTexture(kind),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
        ...spec.material,
      }),
      DECAL_COUNT,
    );
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.renderOrder = 2;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < DECAL_COUNT; i++) mesh.setMatrixAt(i, zero);
    group.add(mesh);
    decals[kind] = { mesh, cursor: 0, size: spec.size };
  }
  const Z_AXIS = new THREE.Vector3(0, 0, 1);
  const decalMatrix = new THREE.Matrix4();
  const decalQuaternion = new THREE.Quaternion();
  const rollQuaternion = new THREE.Quaternion();
  const decalPosition = new THREE.Vector3();
  const decalScale = new THREE.Vector3();

  function addDecal(point, normal, surface) {
    const kind = DECAL_TYPES[surface] ? surface : 'concrete';
    const decal = decals[kind];
    decalQuaternion.setFromUnitVectors(Z_AXIS, normal);
    rollQuaternion.setFromAxisAngle(Z_AXIS, Math.random() * Math.PI * 2);
    decalQuaternion.multiply(rollQuaternion);
    decalPosition.copy(point).addScaledVector(normal, 0.004);
    decalScale.setScalar(decal.size * (0.85 + Math.random() * 0.3));
    decalMatrix.compose(decalPosition, decalQuaternion, decalScale);
    decal.mesh.setMatrixAt(decal.cursor, decalMatrix);
    decal.mesh.instanceMatrix.needsUpdate = true;
    decal.cursor = (decal.cursor + 1) % DECAL_COUNT;
  }

  /* ---- ejected casings: brass, simulated ---- */
  const casingGeometry = new THREE.CylinderGeometry(0.0048, 0.0048, 0.019, 8);
  const casingMesh = new THREE.InstancedMesh(
    casingGeometry,
    new THREE.MeshStandardMaterial({ name: 'brass', color: 0xb8923f, metalness: 1, roughness: 0.32 }),
    MAX_CASINGS,
  );
  casingMesh.frustumCulled = false;
  casingMesh.castShadow = false;
  const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < MAX_CASINGS; i++) casingMesh.setMatrixAt(i, zeroMatrix);
  group.add(casingMesh);
  const casings = Array.from({ length: MAX_CASINGS }, () => ({ entry: null, life: 0 }));
  let casingCursor = 0;
  const bodyMatrix = new THREE.Matrix4();
  const bodyPosition = new THREE.Vector3();
  const bodyQuaternion = new THREE.Quaternion();
  const ONE = new THREE.Vector3(1, 1, 1);

  function syncInstance(mesh, index, body) {
    const t = body.translation();
    const r = body.rotation();
    bodyMatrix.compose(bodyPosition.set(t.x, t.y, t.z), bodyQuaternion.set(r.x, r.y, r.z, r.w), ONE);
    mesh.setMatrixAt(index, bodyMatrix);
  }

  function spawnCasing(position, velocity, quaternion, onImpact) {
    const slot = casings[casingCursor];
    casingCursor = (casingCursor + 1) % MAX_CASINGS;
    if (slot.entry) physics.remove(slot.entry);
    slot.entry = physics.addDynamic({
      shape: { type: 'cylinder', radius: 0.005, height: 0.019 },
      mass: 0.008,
      group: GROUP.DEBRIS,
      filter: GROUP.WORLD | GROUP.PROP,
      surface: 'metal',
      kind: 'casing',
      position,
      quaternion,
      linearDamping: 0.1,
      angularDamping: 0.3,
      ccd: true,
      onImpact,
    });
    slot.entry.body.setLinvel(velocity, true);
    slot.entry.body.setAngvel({ x: (Math.random() - 0.5) * 60, y: (Math.random() - 0.5) * 60, z: (Math.random() - 0.5) * 60 }, true);
    slot.life = 12;
    return slot;
  }

  function updateCasings(dt) {
    let dirty = false;
    for (let i = 0; i < MAX_CASINGS; i++) {
      const slot = casings[i];
      if (!slot.entry) continue;
      slot.life -= dt;
      if (slot.life <= 0) {
        physics.remove(slot.entry);
        slot.entry = null;
        casingMesh.setMatrixAt(i, zeroMatrix);
        dirty = true;
      } else if (!slot.entry.body.isSleeping()) {
        syncInstance(casingMesh, i, slot.entry.body);
        dirty = true;
      }
    }
    if (dirty) casingMesh.instanceMatrix.needsUpdate = true;
  }

  /* ---- glass shards ---- */
  const shardGeometry = new THREE.TetrahedronGeometry(0.024);
  const shards = Array.from({ length: MAX_SHARDS }, () => {
    const mesh = new THREE.Mesh(shardGeometry, materials.bottle);
    mesh.visible = false;
    mesh.scale.set(1, 0.22, 0.75);
    group.add(mesh);
    return { mesh, entry: null, life: 0 };
  });
  let shardCursor = 0;
  const shardVelocity = new THREE.Vector3();

  function spawnShards(position, direction, count) {
    for (let n = 0; n < count; n++) {
      const shard = shards[shardCursor];
      shardCursor = (shardCursor + 1) % MAX_SHARDS;
      if (shard.entry) physics.remove(shard.entry);
      shard.mesh.position.set(position.x + (Math.random() - 0.5) * 0.06, position.y + (Math.random() - 0.5) * 0.2, position.z + (Math.random() - 0.5) * 0.06);
      shard.mesh.quaternion.set(Math.random(), Math.random(), Math.random(), Math.random()).normalize();
      shard.mesh.visible = true;
      shard.entry = physics.addDynamic({
        object: shard.mesh,
        shape: { type: 'box', size: new THREE.Vector3(0.036, 0.012, 0.03) },
        mass: 0.02,
        group: GROUP.DEBRIS,
        filter: GROUP.WORLD | GROUP.PROP,
        surface: 'glass',
        kind: 'shard',
        position: shard.mesh.position,
        quaternion: shard.mesh.quaternion,
        linearDamping: 0.1,
        angularDamping: 0.2,
      });
      shardVelocity
        .set(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5)
        .multiplyScalar(2.4)
        .addScaledVector(direction, 1.6 + Math.random() * 2.2);
      shard.entry.body.setLinvel(shardVelocity, true);
      shard.entry.body.setAngvel({ x: (Math.random() - 0.5) * 40, y: (Math.random() - 0.5) * 40, z: (Math.random() - 0.5) * 40 }, true);
      shard.life = 7;
    }
  }

  function updateShards(dt) {
    for (const shard of shards) {
      if (!shard.entry) continue;
      shard.life -= dt;
      if (shard.life <= 0) {
        physics.remove(shard.entry);
        shard.entry = null;
        shard.mesh.visible = false;
      }
    }
  }

  /* ---- fire in the barrel: two crossed flame cards and the odd ember ---- */
  const fireUniforms = { uTime: time };
  const flameGeometry = new THREE.PlaneGeometry(0.42, 0.6);
  flameGeometry.translate(0, 0.3, 0);
  const flameMaterial = new THREE.ShaderMaterial({
    uniforms: fireUniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      ${HASH_GLSL}
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(fxHash(i), fxHash(i + vec2(1.0, 0.0)), u.x), mix(fxHash(i + vec2(0.0, 1.0)), fxHash(i + vec2(1.0, 1.0)), u.x), u.y);
      }
      void main() {
        float n = noise(vec2(vUv.x * 4.0, vUv.y * 2.6 - uTime * 2.6)) * 0.6 + noise(vec2(vUv.x * 9.0 + 3.0, vUv.y * 5.0 - uTime * 4.4)) * 0.4;
        float taper = 1.0 - abs(vUv.x - 0.5) * 2.0 * (0.7 + vUv.y * 1.6);
        float body = taper * (1.0 - vUv.y * 0.85);
        float flame = smoothstep(0.32, 0.8, n * 0.9 + body * 0.75) * smoothstep(0.0, 0.08, vUv.y);
        vec3 color = mix(vec3(1.0, 0.22, 0.02), vec3(1.0, 0.72, 0.28), flame) * flame * 5.0;
        gl_FragColor = vec4(color, 1.0);
      }`,
  });
  const fire = new THREE.Group();
  for (let i = 0; i < 2; i++) {
    const card = new THREE.Mesh(flameGeometry, flameMaterial);
    card.rotation.y = (i * Math.PI) / 2;
    card.layers.set(2);
    fire.add(card);
  }
  group.add(fire);
  const fireTop = new THREE.Vector3();
  const fireUp = new THREE.Vector3(0, 1, 0);
  let emberClock = 0;

  return {
    group,
    rain,
    setRainCount(count) {
      rainGeometry.instanceCount = Math.min(count, MAX_RAIN);
      splashGeometry.instanceCount = Math.min(Math.round(count * 0.14), MAX_SPLASH);
    },
    setFire(position) {
      fire.position.copy(position);
      fireTop.copy(position);
    },
    // Where rain must not fall: a box (min corner and size), with openings in its roof (x0, z0, x1, z1 each).
    setShelter(min, size, holes = []) {
      shelterUniforms.uShelterMin.value.copy(min);
      shelterUniforms.uShelterSize.value.copy(size);
      const slots = shelterUniforms.uShelterHoles.value;
      for (let i = 0; i < slots.length; i++) {
        const hole = holes[i];
        if (hole) slots[i].set(hole.x0, hole.z0, hole.x1, hole.z1);
        else slots[i].set(1, 1, -1, -1); // a rectangle no point can be in (a zero rectangle is the corner x <= 0, z <= 0)
      }
    },
    lightAt,
    emitSparks,
    emitPuffs,
    addDecal,
    spawnCasing,
    spawnShards,

    // What a bullet does to a surface, by what the surface is made of.
    impact(point, normal, surface) {
      if (surface === 'metal' || surface === 'steel') {
        emitSparks(point, normal, 14, { color: 0xffc070, speed: 5.5, spread: 0.9, life: 0.45 });
        emitPuffs(point, normal, 1, { albedo: 0.4, size: 0.05, speed: 0.4, life: 0.5, opacity: 0.2 });
      } else if (surface === 'glass') {
        emitSparks(point, normal, 8, { color: 0xcfe6ff, speed: 2.5, spread: 1.0, life: 0.35 });
      } else if (surface === 'rubber') {
        emitPuffs(point, normal, 1, { albedo: 0.25, size: 0.05, speed: 0.4, life: 0.5, opacity: 0.25 });
      } else if (surface === 'dummy') {
        // A mannequin's plastic shell: a puff of dust and a few pale chips, no sparks.
        emitPuffs(point, normal, 2, { albedo: 0.55, size: 0.05, speed: 0.7, life: 0.6, opacity: 0.3 });
        emitSparks(point, normal, 5, { color: 0xfff0d8, speed: 2.2, spread: 1.0, life: 0.22 });
      } else {
        emitPuffs(point, normal, 3, { albedo: surface === 'wood' ? 0.45 : 0.6, size: 0.07, speed: 0.9, life: 1.1, opacity: 0.34 });
        emitSparks(point, normal, 3, { color: 0xffd9a0, speed: 2.2, spread: 1.0, life: 0.25 });
      }
    },

    update(dt, elapsed, camera, pixelHeight) {
      time.value = elapsed;
      setLamps();
      rainUniforms.uEye.value.copy(camera.position);
      rainUniforms.uPixel.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / pixelHeight;
      updateSparks(dt);
      updatePuffs(dt);
      updateCasings(dt);
      updateShards(dt);
      emberClock -= dt;
      if (emberClock <= 0 && fire.visible) {
        emberClock = 0.12 + Math.random() * 0.35;
        emitSparks(fireTop, fireUp, 1, { color: 0xff8a30, speed: 1.3, spread: 0.6, life: 1.3, gravity: -1.2 });
      }
    },
  };
}
