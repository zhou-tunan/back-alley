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

export async function loadAssets(onProgress = () => {}) {
  const gltfLoader = new GLTFLoader();
  const textureLoader = new THREE.TextureLoader();
  const hdrLoader = new HDRLoader();

  const models = {};
  const textures = {};
  let envMap = null;
  const jobs = [];
  let done = 0;
  const track = (promise) =>
    promise.then((value) => {
      done += 1;
      onProgress(done / jobs.length);
      return value;
    });

  for (const [id, url] of Object.entries(MANIFEST.models)) {
    jobs.push(track(gltfLoader.loadAsync(url).then((gltf) => (models[id] = gltf.scene))));
  }

  for (const [id, spec] of Object.entries(MANIFEST.textures)) {
    textures[id] = {};
    for (const map of spec.maps) {
      const url = asset(`assets/textures/${id}/${id}_${map}_${spec.res}.jpg`);
      jobs.push(
        track(
          loadTexture(textureLoader, url, { srgb: map === 'Diffuse' }).then(
            (texture) => (textures[id][map] = texture),
          ),
        ),
      );
    }
  }

  jobs.push(track(hdrLoader.loadAsync(MANIFEST.hdri).then((texture) => (envMap = texture))));

  // The first-person arms ship as FBX (rig only, no texture), with the skin texture beside it. They are kept
  // out of `models` because the level builder treats every entry there as a kit of static parts.
  let arms = null;
  jobs.push(
    track(
      Promise.all([
        new FBXLoader().loadAsync(asset('assets/models/fps_arms/fps_arms.fbx')),
        loadTexture(textureLoader, asset('assets/models/fps_arms/fps_arms_diffuse.png'), { srgb: true, anisotropy: 4 }),
      ]).then(([scene, map]) => {
        arms = { scene, map };
      }),
    ),
  );

  // The range dummy: one CC0 mannequin - Mint's "Male Display Mannequin"
  // (https://mint.gg/free-3d-models/male-display-mannequin), split into body and base and simplified offline.
  // Kept out of `models` because the level builder treats every entry there as a kit of static parts.
  let dummy = null;
  jobs.push(track(gltfLoader.loadAsync(asset('assets/models/dummy/dummy.glb')).then((gltf) => (dummy = gltf.scene))));

  await Promise.all(jobs);
  return { models, textures, envMap, arms, dummy };
}
