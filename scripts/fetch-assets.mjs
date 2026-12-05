// Downloads the CC0 Poly Haven assets listed below into public/assets/<type>/<id>/.
// Usage: node scripts/fetch-assets.mjs [id ...]   (no ids = everything in the manifest)
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'assets');
const API = 'https://api.polyhaven.com/files/';
const UA = 'alley-fps-asset-fetch/1.0';

// id -> texture resolution
const MODELS = {
  service_pistol: '2k',
  modular_factory_facade: '1k',
  modular_urban_apartments_facade: '1k',
  street_lamp_01: '1k',
  street_lamp_02: '1k',
  security_light: '1k',
  rollershutter_window_02: '1k',
  modular_fire_escape: '1k',
  exterior_aircon_unit: '1k',
  modular_industrial_pipes_01: '1k',
  modular_metal_gutter: '1k',
  modular_electric_cables: '1k',
  utility_box_01: '1k',
  concrete_road_barrier: '1k',
  covered_car: '1k',
  metal_trash_can: '1k',
  barrel_stove: '1k',
  old_tyre: '1k',
  rusted_wheel_rim_01: '1k',
  water_manhole_cover: '1k',
  security_camera_01: '1k',
  spray_paint_bottles_02: '1k',
  Barrel_01: '1k',
  wooden_crate_02: '1k',
  old_military_crate: '1k',
  ammo_box: '1k',
  hanging_industrial_lamp: '1k',
  wine_bottles_01: '1k',
  propane_tank: '1k',
  metal_jerrycan_green: '1k',
  flood_lights: '1k',
  trashbag: '1k',
  modular_chainlink_fence: '1k',
};

// id -> { res, maps }
const TEXTURES = {
  asphalt_02: { res: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  concrete_wall_006: { res: '2k', maps: ['Diffuse', 'nor_gl', 'arm'] },
  dark_brick_wall: { res: '2k', maps: ['Diffuse', 'nor_gl', 'arm'] },
};

// id -> resolution
const HDRIS = {
  rooftop_night: '2k',
  vignaioli_night: '2k',
};

const only = new Set(process.argv.slice(2));

async function getJSON(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

function safeJoin(dir, rel) {
  const p = path.resolve(dir, rel);
  if (!p.startsWith(dir + path.sep)) throw new Error(`unsafe path in manifest: ${rel}`);
  return p;
}

async function isCached(dest, size) {
  try {
    return (await stat(dest)).size === size;
  } catch {
    return false;
  }
}

async function download({ url, dest, size, md5 }) {
  if (await isCached(dest, size)) return 'cached';
  await mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const hash = createHash('md5');
  await pipeline(
    Readable.fromWeb(res.body),
    async function* (source) {
      for await (const chunk of source) {
        hash.update(chunk);
        yield chunk;
      }
    },
    createWriteStream(tmp),
  );
  if (md5 && hash.digest('hex') !== md5) {
    await rm(tmp, { force: true });
    throw new Error(`md5 mismatch for ${url}`);
  }
  await rename(tmp, dest);
  return 'downloaded';
}

async function modelJobs(id, res) {
  const files = await getJSON(API + id);
  const gltf = files.gltf?.[res]?.gltf;
  if (!gltf) throw new Error(`no ${res} glTF for ${id}`);
  const dir = path.join(OUT, 'models', id);
  const jobs = [{ url: gltf.url, dest: safeJoin(dir, path.basename(gltf.url)), size: gltf.size, md5: gltf.md5 }];
  for (const [rel, inc] of Object.entries(gltf.include ?? {})) {
    jobs.push({ url: inc.url, dest: safeJoin(dir, rel), size: inc.size, md5: inc.md5 });
  }
  return jobs;
}

async function textureJobs(id, { res, maps }) {
  const files = await getJSON(API + id);
  const dir = path.join(OUT, 'textures', id);
  const jobs = [];
  for (const map of maps) {
    const entry = files[map]?.[res]?.jpg;
    if (!entry) throw new Error(`no ${res} jpg ${map} for ${id}`);
    jobs.push({ url: entry.url, dest: safeJoin(dir, `${id}_${map}_${res}.jpg`), size: entry.size, md5: entry.md5 });
  }
  return jobs;
}

async function hdriJobs(id, res) {
  const files = await getJSON(API + id);
  const entry = files.hdri?.[res]?.hdr;
  if (!entry) throw new Error(`no ${res} hdr for ${id}`);
  const dir = path.join(OUT, 'hdri', id);
  return [{ url: entry.url, dest: safeJoin(dir, path.basename(entry.url)), size: entry.size, md5: entry.md5 }];
}

async function runPool(jobs, limit = 6) {
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      try {
        job.result = await download(job);
      } catch (err) {
        job.result = `FAILED: ${err.message}`;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
}

const groups = [
  ['models', MODELS, modelJobs],
  ['textures', TEXTURES, textureJobs],
  ['hdri', HDRIS, hdriJobs],
];

let failures = 0;
let totalBytes = 0;
for (const [type, manifest, collect] of groups) {
  for (const [id, spec] of Object.entries(manifest)) {
    if (only.size && !only.has(id)) continue;
    let jobs;
    try {
      jobs = await collect(id, spec);
    } catch (err) {
      console.log(`${type}/${id}: FAILED (${err.message})`);
      failures++;
      continue;
    }
    await runPool(jobs);
    const bad = jobs.filter((j) => String(j.result).startsWith('FAILED'));
    const fresh = jobs.filter((j) => j.result === 'downloaded');
    totalBytes += fresh.reduce((sum, j) => sum + j.size, 0);
    console.log(
      `${type}/${id}: ${jobs.length} files, ${fresh.length} downloaded, ${jobs.length - fresh.length - bad.length} cached` +
        (bad.length ? `, ${bad.length} FAILED -> ${bad[0].result}` : ''),
    );
    failures += bad.length;
  }
}
console.log(`\n${(totalBytes / 1048576).toFixed(1)} MB downloaded, ${failures} failure(s)`);
process.exit(failures ? 1 : 0);
