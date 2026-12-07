import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

// Assets live in `public/`, so every URL is resolved against Vite's base (`./` in production) instead of the
// site root. That keeps the build playable from any sub-path, e.g. a GitHub Pages project site.
const BASE = import.meta.env.BASE_URL;
const asset = (path) => `${BASE}${path}`;

const model = (id, res = '1k') => asset(`assets/models/${id}/${id}_${res}.gltf`);

export const MANIFEST = {
  models: {
    service_pistol: model('service_pistol', '2k'),
    modular_factory_facade: model('modular_factory_facade'),
    modular_urban_apartments_facade: model('modular_urban_apartments_facade'),
    modular_fire_escape: model('modular_fire_escape'),
    modular_industrial_pipes_01: model('modular_industrial_pipes_01'),
    modular_metal_gutter: model('modular_metal_gutter'),
    modular_electric_cables: model('modular_electric_cables'),
    modular_chainlink_fence: model('modular_chainlink_fence'),
    rollershutter_window_02: model('rollershutter_window_02'),
    exterior_aircon_unit: model('exterior_aircon_unit'),
    street_lamp_01: model('street_lamp_01'),
    street_lamp_02: model('street_lamp_02'),
    security_light: model('security_light'),
    security_camera_01: model('security_camera_01'),
    utility_box_01: model('utility_box_01'),
    concrete_road_barrier: model('concrete_road_barrier'),
    covered_car: model('covered_car'),
    metal_trash_can: model('metal_trash_can'),
    barrel_stove: model('barrel_stove'),
    old_tyre: model('old_tyre'),
    rusted_wheel_rim_01: model('rusted_wheel_rim_01'),
    water_manhole_cover: model('water_manhole_cover'),
    spray_paint_bottles_02: model('spray_paint_bottles_02'),
    Barrel_01: model('Barrel_01'),
    wooden_crate_02: model('wooden_crate_02'),
    old_military_crate: model('old_military_crate'),
    ammo_box: model('ammo_box'),
    hanging_industrial_lamp: model('hanging_industrial_lamp'),
    wine_bottles_01: model('wine_bottles_01'),
    propane_tank: model('propane_tank'),
    metal_jerrycan_green: model('metal_jerrycan_green'),
    flood_lights: model('flood_lights'),
    trashbag: model('trashbag'),
  },
  textures: {
    asphalt_02: { res: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
    concrete_wall_006: { res: '2k', maps: ['Diffuse', 'nor_gl', 'arm'] },
    dark_brick_wall: { res: '2k', maps: ['Diffuse', 'nor_gl', 'arm'] },
  },
  hdri: asset('assets/hdri/rooftop_night/rooftop_night_2k.hdr'),
};

function loadTexture(loader, url, { srgb = false, anisotropy = 8 } = {}) {
  return loader.loadAsync(url).then((texture) => {
    texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = anisotropy;
    return texture;
  });
}

// A transmissive material makes three.js render every opaque object a second time, into a transmission
// buffer, on every frame. Three wine bottles were costing half the frame's geometry that way, so glass in
// the kits becomes ordinary alpha-blended glass: same silhouette and reflections, no extra scene pass.
function dropTransmission(root) {
  root.traverse((object) => {
    const material = object.material;
    if (!material || !material.transmission) return;
    const { r, g, b } = material.color;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    material.transmission = 0;
    material.thickness = 0;
    material.transparent = true;
    material.depthWrite = false;
    material.opacity = THREE.MathUtils.clamp(0.3 + (1 - luma) * 0.55, 0.3, 0.85);
    material.needsUpdate = true;
  });
}

// Loading is tuned for slow or flaky links (the published build is about 95 MB of assets): only a few jobs run
// at a time so the connection is not split across dozens of half-finished requests, every attempt has a
// deadline so a stalled request cannot hang the whole load for ever, and a failed attempt is retried before
// the load gives up. A deadline is generous because a large file on a slow link legitimately takes minutes.
const CONCURRENCY = 6;
const ATTEMPT_TIMEOUT = 180_000;
const ATTEMPTS = 3;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function withDeadline(promise, ms, label) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function withRetry(label, start) {
  let lastError;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      return await withDeadline(start(), ATTEMPT_TIMEOUT, label);
    } catch (error) {
      lastError = error;
      if (attempt < ATTEMPTS) await delay(1000 * attempt);
    }
  }
  throw new Error(`${label}: ${lastError?.message ?? lastError}`);
}

async function runPool(jobs, worker, concurrency) {
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next];
      next += 1;
      await worker(job);
    }
  });
  await Promise.all(runners);
}

export async function loadAssets(onProgress = () => {}) {
  const gltfLoader = new GLTFLoader();
  const textureLoader = new THREE.TextureLoader();
  const hdrLoader = new HDRLoader();

  const models = {};
  const textures = {};
  let envMap = null;
  let arms = null;
  let dummy = null;

  // Every job is { label, start, apply }: `start` must create a fresh request so a retry is a real retry.
  const jobs = [];

  for (const [id, url] of Object.entries(MANIFEST.models)) {
    jobs.push({
      label: url,
      start: () => gltfLoader.loadAsync(url),
      apply: (gltf) => {
        dropTransmission(gltf.scene);
        models[id] = gltf.scene;
      },
    });
  }

  for (const [id, spec] of Object.entries(MANIFEST.textures)) {
    textures[id] = {};
    for (const map of spec.maps) {
      const url = asset(`assets/textures/${id}/${id}_${map}_${spec.res}.jpg`);
      jobs.push({
        label: url,
        start: () => loadTexture(textureLoader, url, { srgb: map === 'Diffuse' }),
        apply: (texture) => (textures[id][map] = texture),
      });
    }
  }

  jobs.push({
    label: MANIFEST.hdri,
    start: () => hdrLoader.loadAsync(MANIFEST.hdri),
    apply: (texture) => (envMap = texture),
  });

  // The first-person arms ship as FBX (rig only, no texture), with the skin texture beside it. They are kept
  // out of `models` because the level builder treats every entry there as a kit of static parts.
  const armsUrl = asset('assets/models/fps_arms/fps_arms.fbx');
  const armsMapUrl = asset('assets/models/fps_arms/fps_arms_diffuse.png');
  jobs.push({
    label: armsUrl,
    start: () =>
      Promise.all([
        new FBXLoader().loadAsync(armsUrl),
        loadTexture(textureLoader, armsMapUrl, { srgb: true, anisotropy: 4 }),
      ]),
    apply: ([scene, map]) => {
      arms = { scene, map };
    },
  });

  // The range dummy: one CC0 mannequin - Mint's "Male Display Mannequin"
  // (https://mint.gg/free-3d-models/male-display-mannequin), split into body and base and simplified offline.
  // Kept out of `models` because the level builder treats every entry there as a kit of static parts.
  const dummyUrl = asset('assets/models/dummy/dummy.glb');
  jobs.push({
    label: dummyUrl,
    start: () => gltfLoader.loadAsync(dummyUrl),
    apply: (gltf) => (dummy = gltf.scene),
  });

  const total = jobs.length;
  let done = 0;
  const pending = new Set();
  const report = () => onProgress(done / total, { done, total, pending: [...pending] });

  await runPool(
    jobs,
    async (job) => {
      pending.add(job.label);
      report();
      try {
        job.apply(await withRetry(job.label, job.start));
      } finally {
        pending.delete(job.label);
        done += 1;
        report();
      }
    },
    CONCURRENCY,
  );

  return { models, textures, envMap, arms, dummy };
}
