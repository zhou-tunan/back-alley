import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RANGE, ROOF, ROOMS, YARD, ammoSpot } from './range.js';

// The alley is the west strip of the yard; the yard is a square, one facade length on a side.
export const ALLEY = { halfWidth: 2.5, halfLength: 9, floorHeight: 3, floors: 3 };

// How far behind a facade's front plane its backing box sits: deeper than the deepest door or window
// fitting (0.5 m), so nothing placed in a wall is cut off by it.
const BACKING_DEPTH = 0.62;

/* ------------------------------------------------------------------ */
/* Kit access                                                          */
/* ------------------------------------------------------------------ */

// A kit is a glTF scene whose top-level nodes are catalogue pieces laid out side by side.
// Each part remembers where it sits in the catalogue so it can be re-placed by its bounding box.
export class Kit {
  constructor(root) {
    this.parts = new Map();
    root.updateMatrixWorld(true);
    for (const node of root.children) {
      const meshes = [];
      node.traverse((object) => {
        if (object.isMesh) meshes.push(object);
      });
      if (!meshes.length) continue;
      const box = new THREE.Box3();
      for (const mesh of meshes) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
      }
      this.parts.set(node.name, { name: node.name, meshes, box });
    }
  }
}

function groupParts(kit, names) {
  const parts = [];
  const box = new THREE.Box3();
  for (const name of names) {
    const part = kit.parts.get(name);
    if (!part) continue;
    parts.push(part);
    box.union(part.box);
  }
  return { parts, box };
}

function anchorValue(box, axis, spec) {
  if (typeof spec === 'number') return spec;
  if (spec === 'max') return box.max[axis];
  if (spec === 'center') return (box.min[axis] + box.max[axis]) / 2;
  return box.min[axis];
}

// What a shell mesh is made of, from its material name: drives impact effects and sounds.
function surfaceOf(material) {
  const name = material.name.toLowerCase();
  if (name.includes('glass') || name.includes('window')) return 'glass';
  if (/fire_escape|pipes|gutter|garage|objects/.test(name)) return 'metal';
  return 'concrete';
}

// world = T(pos) · R(rot) · S(scale) · T(-anchor)
function placementMatrix(box, { pos = [0, 0, 0], rot = [0, 0, 0], scale = 1, anchor = {} }) {
  const a = new THREE.Vector3(
    anchorValue(box, 'x', anchor.x ?? 'center'),
    anchorValue(box, 'y', anchor.y ?? 'min'),
    anchorValue(box, 'z', anchor.z ?? 'center'),
  );
  const s = Array.isArray(scale) ? scale : [scale, scale, scale];
  return new THREE.Matrix4()
    .makeTranslation(pos[0], pos[1], pos[2])
    .multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0], rot[1], rot[2], 'YXZ')))
    .multiply(new THREE.Matrix4().makeScale(s[0], s[1], s[2]))
    .multiply(new THREE.Matrix4().makeTranslation(-a.x, -a.y, -a.z));
}

function toFloatAttribute(geometry, name, itemSize) {
  const attr = geometry.attributes[name];
  if (attr.array instanceof Float32Array) return;
  const out = new Float32Array(attr.count * itemSize);
  for (let i = 0; i < attr.count; i++) {
    out[i * itemSize] = attr.getX(i);
    out[i * itemSize + 1] = attr.getY(i);
    if (itemSize === 3) out[i * itemSize + 2] = attr.getZ(i);
  }
  geometry.setAttribute(name, new THREE.BufferAttribute(out, itemSize));
}

function normalizeGeometry(geometry) {
  for (const name of Object.keys(geometry.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') geometry.deleteAttribute(name);
  }
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  const count = geometry.attributes.position.count;
  if (!geometry.attributes.uv) {
    geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  toFloatAttribute(geometry, 'position', 3);
  toFloatAttribute(geometry, 'normal', 3);
  toFloatAttribute(geometry, 'uv', 2);
  if (!geometry.index) {
    const index = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
    for (let i = 0; i < count; i++) index[i] = i;
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
  }
  geometry.morphAttributes = {};
  geometry.clearGroups();
  return geometry;
}

/* ------------------------------------------------------------------ */
/* Static batching                                                     */
/* ------------------------------------------------------------------ */

// Collects transformed copies of kit pieces and merges them into one mesh per material,
// so a whole facade costs a handful of draw calls.
export class Batcher {
  constructor() {
    this.buckets = new Map();
    this.missing = new Set();
  }

  addPart(part, matrix, remap) {
    for (const mesh of part.meshes) {
      const material = remap ? remap(mesh.material, part.name) : mesh.material;
      const geometry = normalizeGeometry(
        mesh.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(matrix, mesh.matrixWorld)),
      );
      let list = this.buckets.get(material);
      if (!list) this.buckets.set(material, (list = []));
      list.push(geometry);
    }
  }

  add(kit, name, matrix, remap) {
    const part = kit.parts.get(name);
    if (!part) {
      this.missing.add(name);
      return false;
    }
    this.addPart(part, matrix, remap);
    return true;
  }

  // Geometry that is not a kit piece, already in world space.
  addGeometry(geometry, material) {
    let list = this.buckets.get(material);
    if (!list) this.buckets.set(material, (list = []));
    list.push(normalizeGeometry(geometry));
  }

  build({ castShadow = true, receiveShadow = true } = {}) {
    const group = new THREE.Group();
    for (const [material, list] of this.buckets) {
      const merged = mergeGeometries(list, false);
      for (const geometry of list) geometry.dispose();
      if (!merged) {
        console.warn(`merge failed for material ${material.name}`);
        continue;
      }
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, material);
      mesh.name = `batch:${material.name}`;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      group.add(mesh);
    }
    return group;
  }
}

// Places kit pieces in the frame given by `base`.
export class Assembler {
  constructor(kit, batcher, base = new THREE.Matrix4(), remap = null) {
    this.kit = kit;
    this.batcher = batcher;
    this.base = base;
    this.remap = remap;
  }

  place(name, options) {
    const part = this.kit.parts.get(name);
    if (!part) {
      this.batcher.missing.add(name);
      return;
    }
    // `reference` is the box the anchor is measured on, for pieces that are placed relative to another
    // piece rather than by their own bounds; `remap` replaces this piece's materials.
    const { reference = part.box, remap = this.remap, ...placement } = options;
    this.batcher.addPart(part, new THREE.Matrix4().multiplyMatrices(this.base, placementMatrix(reference, placement)), remap);
  }

  // Several catalogue pieces that belong together (a car and its wheels, a can and its handles).
  placeGroup(names, options) {
    const { parts, box } = groupParts(this.kit, names);
    if (!parts.length) {
      for (const name of names) this.batcher.missing.add(name);
      return;
    }
    const matrix = new THREE.Matrix4().multiplyMatrices(this.base, placementMatrix(box, options));
    for (const part of parts) this.batcher.addPart(part, matrix, this.remap);
  }
}

// A free-standing copy of kit pieces (for things that move), origin at the bottom centre.
export function spawnGroup(kit, names, { pos = [0, 0, 0], rot = [0, 0, 0], scale = 1, quat = null } = {}) {
  const { parts, box } = groupParts(kit, names);
  const outer = new THREE.Group();
  const inner = new THREE.Group();
  inner.position.set(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
  for (const part of parts) {
    for (const mesh of part.meshes) {
      const copy = mesh.clone();
      mesh.matrixWorld.decompose(copy.position, copy.quaternion, copy.scale);
      copy.castShadow = true;
      copy.receiveShadow = true;
      inner.add(copy);
    }
  }
  outer.add(inner);
  outer.position.set(pos[0], pos[1], pos[2]);
  if (quat) outer.quaternion.set(quat[0], quat[1], quat[2], quat[3]);
  else outer.rotation.set(rot[0], rot[1], rot[2], 'YXZ');
  outer.scale.setScalar(scale);
  outer.userData.size = box.getSize(new THREE.Vector3());
  outer.userData.names = names;
  return outer;
}

/* ------------------------------------------------------------------ */
/* Materials                                                           */
/* ------------------------------------------------------------------ */

function windowTexture(kind) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const g = canvas.getContext('2d');
  const [top, bottom] = {
    warm: ['#ffdca6', '#b8682a'],
    cool: ['#dcecff', '#5d84b6'],
    tv: ['#a9c8ff', '#243a66'],
  }[kind];
  const gradient = g.createLinearGradient(0, 0, 0, 256);
  gradient.addColorStop(0, top);
  gradient.addColorStop(1, bottom);
  g.fillStyle = gradient;
  g.fillRect(0, 0, 128, 256);
  if (kind !== 'tv') {
    g.fillStyle = 'rgba(0, 0, 0, 0.32)';
    for (let i = 0; i < 24; i++) g.fillRect(0, 5 + i * 7, 128, 3);
  }
  g.fillStyle = 'rgba(0, 0, 0, 0.5)';
  g.fillRect(8, 188, 52, 68);
  g.fillRect(82, 214, 38, 42);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function emissive(name, color, intensity) {
  return new THREE.MeshStandardMaterial({
    name,
    color: 0x000000,
    emissive: color,
    emissiveIntensity: intensity,
    roughness: 0.4,
  });
}

function litWindow(kind) {
  return new THREE.MeshStandardMaterial({
    name: `window_${kind}`,
    color: 0x000000,
    emissive: 0xffffff,
    emissiveMap: windowTexture(kind),
    emissiveIntensity: 2.4,
    roughness: 0.35,
  });
}

function textured(name, set, tile) {
  const material = new THREE.MeshStandardMaterial({
    name,
    map: set.Diffuse,
    normalMap: set.nor_gl,
    aoMap: set.arm,
    roughnessMap: set.arm,
    metalnessMap: set.arm,
    roughness: 1,
    metalness: 1,
  });
  // Metres per texture repeat, for boxes built with world-space UVs.
  material.userData.tile = tile;
  return material;
}

export function createMaterials(textures) {
  const glass = new THREE.MeshStandardMaterial({ name: 'glass_dark', color: 0x06080a, roughness: 0.07, metalness: 0 });
  const lit = { warm: litWindow('warm'), cool: litWindow('cool'), tv: litWindow('tv') };
  const lampGlass = {
    warm: emissive('lamp_warm', 0xffb060, 16),
    cool: emissive('lamp_cool', 0xdce8ff, 22),
  };
  const bulb = emissive('bulb', 0xffd9a8, 45);
  const bottle = new THREE.MeshStandardMaterial({
    name: 'bottle_glass',
    color: 0x1d3a22,
    roughness: 0.05,
    metalness: 0,
    transparent: true,
    opacity: 0.55,
  });
  // What stands behind the facades. Matte and nearly black, and flagged so the wetness pass leaves it alone:
  // it is not a rain-wet surface of the alley.
  const backing = new THREE.MeshStandardMaterial({ name: 'backing', color: 0x040506, roughness: 1, metalness: 0 });
  backing.userData.wet = true;

  // The shooting range: cast concrete for the firing line, dark brick for the training rooms, painted steel
  // for the cabinets and sills, and the light panels on the room ceilings.
  const concrete = textured('range_concrete', textures.concrete_wall_006, 2.4);
  const brick = textured('range_brick', textures.dark_brick_wall, 2.2);
  const steel = new THREE.MeshStandardMaterial({ name: 'range_steel', color: 0x3a4148, roughness: 0.55, metalness: 0.55 });
  const panel = emissive('range_panel', 0xdce8ff, 7);
  // The roof: galvanised sheet over the trusses. Nothing shines up at the roof at night, so sheet and trusses
  // carry a faint glow of their own - just enough for the steelwork to read as a silhouette against the sheet.
  const sheet = new THREE.MeshStandardMaterial({
    name: 'roof_sheet',
    color: 0x2c3238,
    roughness: 0.62,
    metalness: 0.6,
    emissive: 0x161b24,
    emissiveIntensity: 1,
  });
  const truss = new THREE.MeshStandardMaterial({
    name: 'roof_truss',
    color: 0x4a525a,
    roughness: 0.6,
    metalness: 0.35,
    emissive: 0x05070a,
    emissiveIntensity: 1,
  });

  // Replaces the catalogue's glass / bulb materials. `lit` picks a lit window, `lamp` a glowing lamp cover.
  const remap = ({ lit: litKey = null, lamp = null, bottle: isBottle = false } = {}) => (material) => {
    const name = material.name.toLowerCase();
    if (name.includes('bulb')) return bulb;
    if (name.includes('glass')) {
      if (isBottle) return bottle;
      if (lamp) return lampGlass[lamp];
      return litKey ? lit[litKey] : glass;
    }
    return material;
  };

  return { glass, lit, lampGlass, bulb, bottle, backing, concrete, brick, steel, panel, sheet, truss, remap };
}

/* ------------------------------------------------------------------ */
/* Facades                                                             */
/* ------------------------------------------------------------------ */

const FACTORY = 'modular_factory_facade';
const APARTMENTS = 'modular_urban_apartments_facade';

// Windows and doors that sit in the same catalogue cell as a wall piece.
function findPartners(kit) {
  const parts = [...kit.parts.values()];
  const walls = parts.filter((p) => p.name.startsWith('wall_'));
  const fittings = parts.filter((p) => /^(window|door)_/.test(p.name));
  const partners = new Map();
  for (const wall of walls) {
    const list = [];
    for (const fit of fittings) {
      const cx = (fit.box.min.x + fit.box.max.x) / 2;
      if (cx < wall.box.min.x - 0.05 || cx > wall.box.max.x + 0.05) continue;
      if (fit.box.min.y < wall.box.min.y - 0.05 || fit.box.min.y > wall.box.min.y + 1.6) continue;
      // The catalogue is a grid, so pieces in the rows behind share x and y with this wall. A fitting only
      // belongs to it if it also sits in the wall's own depth; otherwise it would be placed metres outside.
      if (fit.box.max.z < wall.box.min.z - 0.1 || fit.box.min.z > wall.box.max.z + 0.1) continue;
      list.push(fit.name);
    }
    partners.set(wall.name, list);
  }
  return partners;
}

const DOOR_TRIMS = {
  [FACTORY]: {
    wall_door_recessed_small_01: 'dado_door_recessed_small_01',
    wall_door_centered_large_01: 'dado_door_centered_large_01',
    wall_door_centered_small_01: 'dado_door_centered_small_01',
    wall_door_garage_door_01: 'dado_garage_door_01',
  },
  [APARTMENTS]: {
    wall_door_centered_small_01: 'dado_door_centered_small_01',
    wall_door_centered_large_01: 'dado_door_centered_large_01',
    wall_door_offset_small_01: 'dado_door_offset_small_01',
  },
};

const FACADES = [
  {
    name: 'west',
    kit: FACTORY,
    position: [-ALLEY.halfWidth, 0, ALLEY.halfLength],
    rotY: Math.PI / 2,
    floors: [
      [
        { x: 0, wall: 'wall_door_recessed_small_01' },
        { x: 3, wall: 'wall_standard_standard_01' },
        { x: 6, wall: 'wall_window_tall_large_01' },
        { x: 9, wall: 'wall_standard_standard_01' },
        { x: 12, wall: 'wall_door_centered_large_01' },
        { x: 15, wall: 'wall_standard_standard_01' },
      ],
      [
        { x: 0, wall: 'wall_window_centered_medium_02' },
        { x: 3, wall: 'wall_window_centered_large_02' },
        { x: 6, wall: 'wall_window_tall_large_02' },
        { x: 9, wall: 'wall_window_centered_medium_02' },
        { x: 12, wall: 'wall_window_centered_double_02' },
        { x: 15, wall: 'wall_window_centered_small_02' },
      ],
      [
        { x: 0, wall: 'wall_window_centered_medium_03' },
        { x: 3, wall: 'wall_window_centered_large_03' },
        { x: 6, wall: 'wall_window_tall_large_03' },
        { x: 9, wall: 'wall_window_centered_medium_03' },
        { x: 12, wall: 'wall_window_centered_double_03' },
        { x: 15, wall: 'wall_window_centered_small_03' },
      ],
    ],
    lit: { '1,3': 'warm', '2,9': 'cool', '1,12': 'warm' },
    dado: 'dado_standard_standard_01',
    base: 'base_standard_standard_01',
    cornice: 'cornice03_standard_standard_01',
    crown: 'crown_standard_standard_01',
  },
  {
    name: 'east',
    kit: APARTMENTS,
    position: [YARD.east, 0, -ALLEY.halfLength],
    rotY: -Math.PI / 2,
    floors: [
      [
        { x: 0, wall: 'wall_standard_standard_01' },
        { x: 3, wall: 'wall_standard_standard_01' },
        { x: 6, wall: 'wall_door_centered_small_01' },
        { x: 9, wall: 'wall_door_centered_large_01' },
        { x: 12, wall: 'wall_standard_standard_01' },
        { x: 15, wall: 'wall_standard_standard_01' },
      ],
      [
        { x: 0, wall: 'wall_window_centered_small_01' },
        { x: 3, wall: 'wall_window_centered_double_01' },
        { x: 6, wall: 'wall_window_centered_large_01' },
        { x: 9, wall: 'wall_window_centered_small_01' },
        { x: 12, wall: 'wall_window_centered_double_01' },
        { x: 15, wall: 'wall_window_offset_small_01' },
      ],
      [
        { x: 0, wall: 'wall_window_centered_small_03' },
        { x: 3, wall: 'wall_window_centered_double_03' },
        { x: 6, wall: 'wall_window_centered_large_03' },
        { x: 9, wall: 'wall_window_centered_small_03' },
        { x: 12, wall: 'wall_window_centered_double_03' },
        { x: 15, wall: 'wall_window_offset_small_05' },
      ],
    ],
    lit: { '1,6': 'warm', '2,0': 'tv', '1,12': 'warm', '2,9': 'cool' },
    dado: 'dado_standard_standard_01',
    base: 'base_standard_01',
    cornice: 'cornice_standard_standard_01',
    crown: 'crown_standard_standard_01',
  },
  {
    name: 'north',
    kit: FACTORY,
    position: [YARD.west, 0, -ALLEY.halfLength],
    rotY: 0,
    floors: [
      [
        { x: 0, wall: 'wall_door_garage_door_01' },
        { x: 3, wall: 'wall_standard_standard_01' },
        { x: 6, wall: 'wall_door_centered_small_01' },
        { x: 9, wall: 'wall_standard_standard_01' },
        { x: 12, wall: 'wall_standard_standard_01' },
        { x: 15, wall: 'wall_standard_standard_01' },
      ],
      [
        { x: 0, wall: 'wall_window_centered_large_02' },
        { x: 3, wall: 'wall_window_centered_medium_02' },
        { x: 6, wall: 'wall_window_tall_large_02' },
        { x: 9, wall: 'wall_window_centered_large_02' },
        { x: 12, wall: 'wall_window_centered_medium_02' },
        { x: 15, wall: 'wall_window_centered_small_02' },
      ],
      [
        { x: 0, wall: 'wall_window_centered_large_03' },
        { x: 3, wall: 'wall_window_centered_medium_03' },
        { x: 6, wall: 'wall_window_tall_large_03' },
        { x: 9, wall: 'wall_window_centered_large_03' },
        { x: 12, wall: 'wall_window_centered_medium_03' },
        { x: 15, wall: 'wall_window_centered_small_03' },
      ],
    ],
    lit: { '1,6': 'warm', '2,12': 'cool' },
    dado: 'dado_standard_standard_01',
    base: 'base_standard_standard_01',
    cornice: 'cornice03_standard_standard_01',
    crown: 'crown_standard_standard_01',
  },
  {
    name: 'south',
    kit: FACTORY,
    position: [YARD.east, 0, ALLEY.halfLength],
    rotY: Math.PI,
    floors: [
      [
        { x: 0, wall: 'wall_standard_standard_01' },
        { x: 3, wall: 'wall_window_centered_large_01' },
        { x: 6, wall: 'wall_door_centered_large_01' },
        { x: 9, wall: 'wall_window_centered_medium_01' },
        { x: 12, wall: 'wall_door_centered_small_01' },
        { x: 15, wall: 'wall_standard_standard_01' },
      ],
      [
        { x: 0, wall: 'wall_window_centered_small_02' },
        { x: 3, wall: 'wall_window_centered_medium_02' },
        { x: 6, wall: 'wall_window_centered_large_02' },
        { x: 9, wall: 'wall_window_centered_medium_02' },
        { x: 12, wall: 'wall_window_centered_small_02' },
        { x: 15, wall: 'wall_window_centered_medium_02' },
      ],
      [
        { x: 0, wall: 'wall_window_centered_small_03' },
        { x: 3, wall: 'wall_window_centered_medium_03' },
        { x: 6, wall: 'wall_window_centered_large_03' },
        { x: 9, wall: 'wall_window_centered_medium_03' },
        { x: 12, wall: 'wall_window_centered_small_03' },
        { x: 15, wall: 'wall_window_centered_medium_03' },
      ],
    ],
    lit: { '1,3': 'warm', '2,9': 'tv' },
    dado: 'dado_standard_standard_01',
    base: 'base_standard_standard_01',
    cornice: 'cornice03_standard_standard_01',
    crown: 'crown_standard_standard_01',
  },
];

function addFacade(batcher, kits, materials, spec) {
  const kit = kits[spec.kit];
  const partners = findPartners(kit);
  const base = new THREE.Matrix4().compose(
    new THREE.Vector3(...spec.position),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), spec.rotY),
    new THREE.Vector3(1, 1, 1),
  );
  const assembler = new Assembler(kit, batcher, base);
  const H = ALLEY.floorHeight;
  const doorTrims = DOOR_TRIMS[spec.kit];
  const cellAnchor = { x: 'min', y: 'min', z: 0 };

  spec.floors.forEach((cells, floor) => {
    for (const cell of cells) {
      const placement = { pos: [cell.x, floor * H, 0], anchor: cellAnchor };
      assembler.place(cell.wall, placement);
      const wall = kit.parts.get(cell.wall);
      if (!wall) continue;
      const lit = spec.lit[`${floor},${cell.x}`] ?? null;
      // A fitting sits at an offset inside its wall's catalogue cell, so it is placed with the wall's box as
      // the reference. Anchored to its own box it would slide to the cell's corner, leaving the opening
      // behind it empty and the void visible through every window and door.
      for (const name of partners.get(cell.wall) ?? []) {
        assembler.place(name, { ...placement, reference: wall.box, remap: materials.remap({ lit }) });
      }
    }
  });

  // Trim runs along every floor line; a 6 m module takes two 3 m pieces.
  const cellWidth = (cell) => {
    const part = kit.parts.get(cell.wall);
    return part ? Math.round(part.box.max.x - part.box.min.x) : 0;
  };
  const run = (name, y, cells) => {
    for (const cell of cells) {
      const width = cellWidth(cell);
      for (let x = cell.x; x < cell.x + width; x += 3) assembler.place(name, { pos: [x, y, 0], anchor: cellAnchor });
    }
  };
  const ground = spec.floors[0];
  for (const cell of ground) {
    assembler.place(doorTrims[cell.wall] ?? spec.dado, { pos: [cell.x, 0, 0], anchor: cellAnchor });
    if (!doorTrims[cell.wall]) assembler.place(spec.base, { pos: [cell.x, 0, 0], anchor: cellAnchor });
  }
  for (let floor = 0; floor < spec.floors.length; floor++) {
    run(spec.cornice, (floor + 1) * H, spec.floors[floor]);
  }
  run(spec.crown, spec.floors.length * H, ground);

  // A dark box behind the facade, so that nothing which gets past a window, a door or a seam between
  // modules shows the outside. It is deeper than the deepest fitting and stops at the top of the crown,
  // which hides it from the alley: only a gap in the facade ever reveals it.
  const width = Math.max(...spec.floors.map((cells) => cells.reduce((sum, cell) => sum + cellWidth(cell), 0)));
  const crown = kit.parts.get(spec.crown);
  const top = spec.floors.length * H + (crown ? crown.box.max.y - crown.box.min.y : 0);
  const depth = BACKING_DEPTH;
  const back = new THREE.PlaneGeometry(width, top);
  back.translate(width / 2, top / 2, -depth);
  const cap = new THREE.PlaneGeometry(width, depth);
  cap.rotateX(Math.PI / 2); // faces down, over the cavity
  cap.translate(width / 2, top, -depth / 2);
  const left = new THREE.PlaneGeometry(depth, top);
  left.rotateY(Math.PI / 2); // faces into the cavity
  left.translate(0, top / 2, -depth / 2);
  const right = new THREE.PlaneGeometry(depth, top);
  right.rotateY(-Math.PI / 2);
  right.translate(width, top / 2, -depth / 2);
  for (const geometry of [back, cap, left, right]) {
    batcher.addGeometry(geometry.applyMatrix4(base), materials.backing);
  }
}

/* ------------------------------------------------------------------ */
/* Props                                                               */
/* ------------------------------------------------------------------ */

const WALL_ANCHOR = { x: 'center', y: 'min', z: 'min' };
const AMMO_BOX = ['ammo_box', 'ammo_box_handle', 'ammo_box_handle_ring_a', 'ammo_box_handle_ring_b', 'ammo_box_latch'];
const CAR = ['covered_car', 'covered_car_wheel_01', 'covered_car_wheel_02', 'covered_car_wheel_03', 'covered_car_wheel_04'];

const STATIC_PROPS = [
  { kit: 'covered_car', names: CAR, pos: [-1.42, 0, 3.4], rot: [0, 0.04, 0], shape: 'box', surface: 'rubber' },
  { kit: 'street_lamp_01', names: ['street_lamp_01'], pos: [1.95, 0, -4.2], rot: [0, Math.PI, 0], lamp: 'warm', shape: 'cylinder', colliderRadius: 0.11 },
  { kit: 'street_lamp_02', names: ['street_lamp_02'], pos: [-ALLEY.halfWidth, 3.6, -1.2], rot: [0, Math.PI / 2, 0], anchor: WALL_ANCHOR, lamp: 'warm' },
  { kit: 'security_light', names: ['security_light', 'security_light_glass'], pos: [0, 3.3, -ALLEY.halfLength], anchor: WALL_ANCHOR, lamp: 'cool' },
  { kit: 'security_camera_01', names: ['security_camera_01'], pos: [1.9, 3.7, -ALLEY.halfLength], anchor: WALL_ANCHOR },
  { kit: 'concrete_road_barrier', names: ['concrete_road_barrier'], pos: [-0.95, 0, -6.5], rot: [0, 0.18, 0], shape: 'box', surface: 'concrete' },
  { kit: 'metal_trash_can', names: ['metal_trash_can_rust', 'metal_trash_can_rust_handle_left', 'metal_trash_can_rust_handle_right', 'metal_trash_can_rust_lid'], pos: [2.0, 0, 7.2], rot: [0, 0.3, 0], shape: 'box' },
  { kit: 'metal_trash_can', names: ['metal_trash_can', 'metal_trash_can_handle_left', 'metal_trash_can_handle_right'], pos: [-2.0, 0, -7.7], rot: [0, 2.6, 0], shape: 'box' },
  { kit: 'barrel_stove', names: ['barrel_stove'], pos: [1.95, 0, 1.3], shape: 'cylinder' },
  { kit: 'utility_box_01', names: ['utility_box_01_box'], pos: [-2.22, 0, -6.3], rot: [0, Math.PI / 2, 0], shape: 'box' },
  { kit: 'exterior_aircon_unit', names: ['exterior_aircon_unit_rusted'], pos: [-ALLEY.halfWidth, 3.35, 0.6], rot: [0, Math.PI / 2, 0], anchor: WALL_ANCHOR },
  { kit: 'exterior_aircon_unit', names: ['exterior_aircon_unit'], pos: [YARD.east, 3.4, -1.8], rot: [0, -Math.PI / 2, 0], anchor: WALL_ANCHOR },
  { kit: 'water_manhole_cover', names: ['water_manhole_cover_frame', 'water_manhole_cover'], pos: [0.35, 0, 2.2] },
  { kit: 'trashbag', names: ['trashbag'], pos: [2.1, 0, 8.0], rot: [0, 0.4, 0] },
  { kit: 'trashbag', names: ['trashbag'], pos: [1.55, 0, 8.25], rot: [0, 2.1, 0], scale: 0.9 },
  { kit: 'trashbag', names: ['trashbag'], pos: [-2.1, 0, -8.3], rot: [0, 1.2, 0], scale: 1.1 },

  // The shooting range. The flood light on the east wall throws the dummies' shadows back towards the
  // windows; everything else is cover in the field.
  { kit: 'security_light', names: ['security_light', 'security_light_glass'], pos: [YARD.east, 4.6, 1.2], rot: [0, -Math.PI / 2, 0], anchor: WALL_ANCHOR, lamp: 'cool' },
  { kit: 'covered_car', names: CAR, pos: [8.6, 0, 7.85], rot: [0, Math.PI / 2 + 0.04, 0], shape: 'box', surface: 'rubber' },
  { kit: 'concrete_road_barrier', names: ['concrete_road_barrier'], pos: [7.6, 0, -1.4], rot: [0, 0.08, 0], shape: 'box', surface: 'concrete' },
  { kit: 'wooden_crate_02', names: ['wooden_crate_02_crate', 'wooden_crate_02_lid'], pos: [7.4, 0, -4.2], rot: [0, 0.3, 0], shape: 'box', surface: 'wood' },
  { kit: 'wooden_crate_02', names: ['wooden_crate_02_crate', 'wooden_crate_02_lid'], pos: [7.45, 0.45, -4.15], rot: [0, -0.25, 0], shape: 'box', surface: 'wood' },
  { kit: 'Barrel_01', names: ['Barrel_01'], pos: [9.6, 0, 4.2], shape: 'cylinder' },
  { kit: 'Barrel_01', names: ['Barrel_01'], pos: [10.15, 0, 4.3], rot: [0, 0.9, 0], shape: 'cylinder' },
  { kit: 'old_military_crate', names: ['old_military_crate_a', 'old_military_crate_lid_a', 'old_military_crate_loop_a', 'old_military_crate_latch_a', 'old_military_crate_cloth_a'], pos: [5.6, 0, 4.2], rot: [0, -0.2, 0], shape: 'box', surface: 'wood' },
  // An ammo box on each cabinet, to the left of its window.
  ...RANGE.windows.map((window, index) => {
    const spot = ammoSpot(window);
    return { kit: 'ammo_box', names: AMMO_BOX, pos: [spot.x, spot.y, spot.z], rot: [0, 0.25 - index * 0.12, 0] };
  }),
];

// Things the player can knock around once physics is on.
const DYNAMIC_PROPS = [
  { kit: 'Barrel_01', names: ['Barrel_01'], pos: [2.05, 0, -1.15], shape: 'cylinder', mass: 18 },
  { kit: 'Barrel_01', names: ['Barrel_01'], pos: [1.72, 0, -1.62], rot: [0, 1.1, 0], shape: 'cylinder', mass: 18 },
  { kit: 'wooden_crate_02', names: ['wooden_crate_02_crate', 'wooden_crate_02_lid'], pos: [-1.75, 0, -1.5], rot: [0, 0.25, 0], shape: 'box', mass: 9 },
  { kit: 'wooden_crate_02', names: ['wooden_crate_02_crate', 'wooden_crate_02_lid'], pos: [-1.8, 0.45, -1.45], rot: [0, -0.2, 0], shape: 'box', mass: 9 },
  { kit: 'old_military_crate', names: ['old_military_crate_a', 'old_military_crate_lid_a', 'old_military_crate_loop_a', 'old_military_crate_latch_a', 'old_military_crate_cloth_a'], pos: [0.95, 0, -7.4], rot: [0, 0.5, 0], shape: 'box', mass: 6 },
  { kit: 'old_tyre', names: ['old_tyre'], pos: [-1.5, 0.08, -4.3], rot: [Math.PI / 2, 0, 0], shape: 'cylinder', axis: 'z', mass: 7 },
  { kit: 'old_tyre', names: ['old_tyre'], pos: [-2.29, 0.016, -3.4], quat: [-0.0706, 0.7036, 0.0706, 0.7036], shape: 'cylinder', axis: 'z', mass: 7 },
  { kit: 'rusted_wheel_rim_01', names: ['rusted_wheel_rim_01'], pos: [1.3, 0.075, 4.2], rot: [Math.PI / 2, 0, 0], shape: 'cylinder', axis: 'z', mass: 5 },
  { kit: 'propane_tank', names: ['propane_tank'], pos: [1.45, 0, 1.6], shape: 'cylinder', mass: 8 },
  { kit: 'metal_jerrycan_green', names: ['metal_jerrycan_green_body', 'metal_jerrycan_green_cap', 'metal_jerrycan_green_pin', 'metal_jerrycan_green_latch', 'metal_jerrycan_green_fastener'], pos: [-2.05, 0, 6.2], rot: [0, 1.4, 0], shape: 'box', mass: 4 },
  { kit: 'ammo_box', names: AMMO_BOX, pos: [0.9, 0, -7.35], rot: [0, -0.3, 0], shape: 'box', mass: 1.5 },
  { kit: 'spray_paint_bottles_02', names: ['spray_paint_bottles_02'], pos: [-0.8, 0.83, -6.4], shape: 'cylinder', mass: 0.4 },
  { kit: 'spray_paint_bottles_02', names: ['spray_paint_bottles_02_dented'], pos: [-1.1, 0.83, -6.65], shape: 'cylinder', mass: 0.4 },
  // On the barrier out in the field.
  { kit: 'wine_bottles_01', names: ['wine_bottles_01_bordeaux'], pos: [7.44, 0.83, -1.43], bottle: true, shape: 'cylinder', mass: 0.6, glass: true },
  { kit: 'wine_bottles_01', names: ['wine_bottles_01_alsace'], pos: [7.76, 0.83, -1.32], bottle: true, shape: 'cylinder', mass: 0.6, glass: true },
  { kit: 'wine_bottles_01', names: ['wine_bottles_01_burgundy'], pos: [7.21, 0.83, -1.29], bottle: true, shape: 'cylinder', mass: 0.6, glass: true },
];

// Where a placed ladder is, measured from its own geometry so the climbing code does not have to know how the
// kit piece was scaled: the plane the rungs sit in, the two rails, every rung height, and which way is "away
// from the wall" (the side a climber stands on).
function describeLadder(part, matrix, base, deckY) {
  const points = [];
  for (const mesh of part.meshes) {
    const m = new THREE.Matrix4().multiplyMatrices(matrix, mesh.matrixWorld);
    const position = mesh.geometry.attributes.position;
    for (let i = 0; i < position.count; i++) {
      points.push(new THREE.Vector3(position.getX(i), position.getY(i), position.getZ(i)).applyMatrix4(m));
    }
  }
  const box = new THREE.Box3().setFromPoints(points);
  // The rungs run along the wider horizontal axis; the ladder is only a few centimetres thick along the other.
  const alongX = box.max.x - box.min.x > box.max.z - box.min.z;
  const across = (p) => (alongX ? p.x : p.z);

  // A rung is a bar that reaches from one rail to the other. The rail positions come first: the ends of the
  // rungs are where most of the ladder's vertices sit, in two narrow bands. Then any height that has geometry
  // at both rails is a rung - which leaves out the wall brackets and the flared rail tops, that only reach
  // past the rails.
  const bands = new Map();
  for (const p of points) {
    const key = Math.round(across(p) / 0.01);
    bands.set(key, (bands.get(key) ?? 0) + 1);
  }
  const busy = [...bands.entries()].sort((a, b) => b[1] - a[1]);
  const railKey = busy[0][0];
  const otherKey = busy.find(([key]) => Math.abs(key - railKey) * 0.01 > 0.2)?.[0];
  const rungs = [];
  let railLo = Infinity;
  let railHi = -Infinity;
  if (otherKey !== undefined) {
    const lo = Math.min(railKey, otherKey) * 0.01;
    const hi = Math.max(railKey, otherKey) * 0.01;
    railLo = lo;
    railHi = hi;
    const bins = new Map();
    for (const p of points) {
      const key = Math.round(p.y / 0.01);
      const bin = bins.get(key) ?? { lo: 0, hi: 0 };
      if (Math.abs(across(p) - lo) < 0.03) bin.lo += 1;
      if (Math.abs(across(p) - hi) < 0.03) bin.hi += 1;
      bins.set(key, bin);
    }
    for (const key of [...bins.keys()].sort((a, b) => a - b)) {
      const bin = bins.get(key);
      if (bin.lo < 2 || bin.hi < 2) continue;
      const y = key * 0.01;
      const last = rungs[rungs.length - 1];
      if (last !== undefined && y - last < 0.05) rungs[rungs.length - 1] = (last + y) / 2; // the two faces of one bar
      else rungs.push(y);
    }
  }

  const centre = box.getCenter(new THREE.Vector3());
  return {
    // The middle of the rungs.
    centre: new THREE.Vector3(alongX ? (railLo + railHi) / 2 : centre.x, 0, alongX ? centre.z : (railLo + railHi) / 2),
    // Unit vector from the ladder towards the alley, i.e. the side the climber is on.
    out: new THREE.Vector3(0, 0, 1).transformDirection(base),
    alongX,
    plane: alongX ? centre.z : centre.x,
    thickness: alongX ? box.max.z - box.min.z : box.max.x - box.min.x,
    rails: [railLo, railHi],
    rungs,
    bottom: box.min.y,
    top: box.max.y,
    // Height of the deck the ladder leads to.
    deckY,
  };
}

function addFireEscape(batcher, kit) {
  // Kit pieces extend toward +Z from a wall plane at z = -0.77. Mount on the yard's east wall, facing -X.
  const base = new THREE.Matrix4().compose(
    new THREE.Vector3(YARD.east - 0.77, 0, RANGE.fireEscapeZ),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2),
    new THREE.Vector3(1, 1, 1),
  );
  const a = new Assembler(kit, batcher, base);
  const deckA = 3.15;
  const deckB = 6.15;
  const centred = { x: 'center', y: 'min', z: -0.77 };
  const top = { x: 'center', y: 'max', z: -0.77 };
  a.place('modular_fire_escape_platform_bottom', { pos: [0, deckA, 0], anchor: top });
  a.place('modular_fire_escape_railing_bottom', { pos: [0, deckA, 0], anchor: centred });
  a.place('modular_fire_escape_stairs', { pos: [-0.1, deckA, 0], scale: [1, (deckB - deckA) / 4.01, 1], anchor: centred });
  a.place('modular_fire_escape_platform_middle', { pos: [0, deckB, 0], anchor: top });
  a.place('modular_fire_escape_railing_middle', { pos: [0, deckB, 0], anchor: centred });
  const ladderPlacement = { pos: [2.0, 0.1, 0], scale: [1, 4.2 / 6.47, 1], anchor: centred };
  a.place('modular_fire_escape_ladder_bottom', ladderPlacement);
  const part = kit.parts.get('modular_fire_escape_ladder_bottom');
  if (!part) return null;
  const matrix = new THREE.Matrix4().multiplyMatrices(base, placementMatrix(part.box, ladderPlacement));
  return describeLadder(part, matrix, base, deckA);
}

function addWallRuns(batcher, kits) {
  // Vertical pipe run on the west wall.
  const pipeKit = kits.modular_industrial_pipes_01;
  const pipeBase = new THREE.Matrix4().compose(
    new THREE.Vector3(-ALLEY.halfWidth, 0, -0.4),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
    new THREE.Vector3(1, 1, 1),
  );
  const p = new Assembler(pipeKit, batcher, pipeBase);
  const wall = { x: 'center', y: 'min', z: 'min' };
  for (let i = 0; i < 4; i++) p.place('modular_industrial_pipes_01_pipe02', { pos: [0, 0.4 + i * 1.95, 0], anchor: wall });
  p.place('modular_industrial_pipes_01_pipe08', { pos: [0, 1.3, 0], anchor: wall });
  p.place('modular_industrial_pipes_01_pipe01', { pos: [0, 0, 0], anchor: wall });

  // Downpipe on the east wall. Gutter pieces hang toward -Z from the wall plane.
  const gutterKit = kits.modular_metal_gutter;
  const gutterBase = new THREE.Matrix4().compose(
    new THREE.Vector3(YARD.east, 0, 8.6),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
    new THREE.Vector3(1, 1, 1),
  );
  const g = new Assembler(gutterKit, batcher, gutterBase);
  const plane = { x: 'center', y: 'min', z: 0 };
  for (let i = 0; i < 8; i++) g.place('modular_metal_gutter_section', { pos: [0, 0.3 + i, 0], anchor: plane });
  g.place('modular_metal_gutter_outlet', { pos: [0, 0, 0], anchor: plane });
}

/* ------------------------------------------------------------------ */
/* The shooting range                                                  */
/* ------------------------------------------------------------------ */

// A box with its texture mapped in world space, so pieces that sit next to each other line up.
function worldBox(min, max, tile) {
  const size = new THREE.Vector3().subVectors(max, min);
  const geometry = new THREE.BoxGeometry(size.x, size.y, size.z);
  geometry.translate((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2);
  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  const uv = geometry.attributes.uv;
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    if (Math.abs(normal.getX(i)) > 0.5) uv.setXY(i, z / tile, y / tile);
    else if (Math.abs(normal.getY(i)) > 0.5) uv.setXY(i, x / tile, z / tile);
    else uv.setXY(i, x / tile, y / tile);
  }
  return geometry;
}

// The firing line (a wall with five windows and a cabinet under each), the training rooms in the corner, and
// where the range's own lights hang. Plain boxes, merged per material, with a box collider each.
function addRange(batcher, materials) {
  const colliders = [];
  const v = (x, y, z) => new THREE.Vector3(x, y, z);
  const box = (min, max, material, surface = 'concrete', name = 'range', collide = true) => {
    batcher.addGeometry(worldBox(min, max, material.userData.tile ?? 1), material);
    if (collide) colliders.push({ shape: 'box', box: new THREE.Box3(min, max), name, surface });
  };
  // A wall along one axis with openings cut out of it: `{ from, to, bottom, top }` measured along the run.
  const wall = (run, at, thickness, from, to, height, openings, material) => {
    const slab = (a0, a1, y0, y1) => {
      if (a1 - a0 < 1e-3 || y1 - y0 < 1e-3) return;
      const lo = at - thickness / 2;
      const hi = at + thickness / 2;
      if (run === 'z') box(v(lo, y0, a0), v(hi, y1, a1), material);
      else box(v(a0, y0, lo), v(a1, y1, hi), material);
    };
    let cursor = from;
    for (const opening of [...openings].sort((p, q) => p.from - q.from)) {
      slab(cursor, opening.from, 0, height);
      slab(opening.from, opening.to, 0, opening.bottom ?? 0);
      slab(opening.from, opening.to, opening.top, height);
      cursor = opening.to;
    }
    slab(cursor, to, 0, height);
  };

  /* ---- firing line ---- */
  const W = RANGE.wall;
  const half = RANGE.window.width / 2;
  const face = W.x - W.thickness / 2;
  const far = W.x + W.thickness / 2;
  wall(
    'z',
    W.x,
    W.thickness,
    W.zMin,
    W.zMax,
    W.height,
    RANGE.windows.map((window) => ({ from: window.z - half, to: window.z + half, bottom: window.sill, top: RANGE.window.lintel })),
    materials.concrete,
  );
  for (const window of RANGE.windows) {
    // The cabinet you shoot over, and a steel sill that overhangs the opening on both sides.
    box(v(face - RANGE.counter.depth, 0, window.z - half), v(face, window.sill, window.z + half), materials.steel, 'metal', 'range-counter');
    box(v(face - 0.06, window.sill, window.z - half), v(far + 0.06, window.sill + 0.04, window.z + half), materials.steel, 'metal', 'range-sill');
  }
  // The post the work lamp's cable is tied to, standing on the wall.
  box(v(W.x - 0.05, W.height, 2.25), v(W.x + 0.05, 5.75, 2.35), materials.steel, 'metal', 'range-post');

  /* ---- training rooms ---- */
  const R = RANGE.rooms;
  const t = R.thickness;
  // West wall: a door into room A, a window into room B.
  wall(
    'z',
    R.xMin + t / 2,
    t,
    R.zMin,
    R.zMax,
    R.height,
    [
      { from: ROOMS.door.z0, to: ROOMS.door.z1, top: ROOMS.door.top },
      { from: ROOMS.westWindow.z0, to: ROOMS.westWindow.z1, bottom: ROOMS.westWindow.sill, top: ROOMS.westWindow.top },
    ],
    materials.brick,
  );
  // The wall between the rooms, with a doorway.
  wall('x', R.zSplit, t, R.xMin + t, R.xMax, R.height, [{ from: ROOMS.innerDoor.x0, to: ROOMS.innerDoor.x1, top: ROOMS.innerDoor.top }], materials.brick);
  // South wall, with a window you can shoot through from the field.
  wall(
    'x',
    R.zMax - t / 2,
    t,
    R.xMin + t,
    R.xMax,
    R.height,
    [{ from: ROOMS.southWindow.x0, to: ROOMS.southWindow.x1, bottom: ROOMS.southWindow.sill, top: ROOMS.southWindow.top }],
    materials.brick,
  );
  // Roof, with a hole left open over room A.
  const hole = ROOMS.roofHole;
  const roof = (x0, x1, z0, z1) => box(v(x0, R.height, z0), v(x1, R.height + R.roof, z1), materials.concrete, 'concrete', 'range-roof');
  roof(R.xMin, R.xMax, R.zMin, hole.z0);
  roof(R.xMin, R.xMax, hole.z1, R.zMax);
  roof(R.xMin, hole.x0, hole.z0, hole.z1);
  roof(hole.x1, R.xMax, hole.z0, hole.z1);

  // A light panel on each ceiling, clear of the hole.
  const rooms = [
    { x: 14.5, z: (R.zMin + R.zSplit) / 2 },
    { x: (R.xMin + R.xMax) / 2, z: (R.zSplit + R.zMax) / 2 },
  ];
  for (const room of rooms) {
    box(v(room.x - 0.4, R.height - 0.04, room.z - 0.14), v(room.x + 0.4, R.height, room.z + 0.14), materials.panel, 'glass', 'range-panel', false);
  }

  return {
    colliders,
    lights: {
      rooms: rooms.map((room) => v(room.x, R.height - 0.3, room.z)),
      // The flood light on the east wall, and where it points.
      flood: { position: v(YARD.east - 0.26, 4.58, 1.2), target: v(7.6, 0, 1.0) },
    },
    // Rain only comes down through the skylights in the roof. The box reaches a little way into the
    // facades, so that drops in the window recesses (which are deeper than the wall face) are covered too.
    shelter: { min: v(YARD.west - 0.6, -1, YARD.north - 0.6), max: v(YARD.east + 0.6, ROOF.sheet.bottom, YARD.south + 0.6), holes: ROOF.skylights },
  };
}

// The roof over the yard: trusses from the west wall to the east wall, purlins along them, a sheet with the
// skylights cut out, and a curb round each skylight. Boxes again, merged per material, with a collider for
// anything a bullet could reach.
function addRoof(batcher, materials) {
  const colliders = [];
  const v = (x, y, z) => new THREE.Vector3(x, y, z);
  const box = (min, max, material, collide = true, name = 'roof') => {
    batcher.addGeometry(worldBox(min, max, 1), material);
    if (collide) colliders.push({ shape: 'box', box: new THREE.Box3(min, max), name, surface: 'metal' });
  };
  // A square bar from a to b.
  const bar = (a, b, size, material, collide = false) => {
    const direction = b.clone().sub(a);
    const geometry = new THREE.BoxGeometry(size, size, direction.length());
    geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(v(0, 0, 1), direction.normalize()));
    geometry.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    batcher.addGeometry(geometry, material);
    if (collide) colliders.push({ shape: 'box', box: new THREE.Box3().setFromPoints([a, b]).expandByScalar(size / 2), name: 'roof', surface: 'metal' });
  };

  const T = ROOF.truss;
  const S = ROOF.sheet;
  const { west, east, north, south } = YARD;
  const panels = Math.round((east - west) / T.panel);
  for (const z of T.z) {
    bar(v(west, T.bottom, z), v(east, T.bottom, z), 0.14, materials.truss, true);
    bar(v(west, T.top, z), v(east, T.top, z), 0.14, materials.truss, true);
    for (let i = 0; i <= panels; i++) {
      const x = west + i * T.panel;
      bar(v(x, T.bottom, z), v(x, T.top, z), 0.08, materials.truss);
      if (i < panels) {
        const rising = i % 2 === 0;
        bar(v(x, rising ? T.bottom : T.top, z), v(x + T.panel, rising ? T.top : T.bottom, z), 0.07, materials.truss);
      }
    }
    // A corbel under each end, where the truss sits on the wall.
    box(v(west, T.bottom - 0.32, z - 0.1), v(west + 0.34, T.bottom - 0.07, z + 0.1), materials.truss, false);
    box(v(east - 0.34, T.bottom - 0.32, z - 0.1), v(east, T.bottom - 0.07, z + 0.1), materials.truss, false);
  }

  // Purlins along the trusses, under the sheet.
  const purlins = 8;
  const purlinY = S.bottom - 0.05;
  for (let i = 0; i <= purlins; i++) {
    const x = west + ((east - west) * i) / purlins;
    bar(v(x, purlinY, north), v(x, purlinY, south), 0.1, materials.truss, true);
  }

  // The sheet: the yard cut up along the skylight edges, minus the skylights themselves.
  const cuts = (lo, hi, key) => [lo, hi, ...ROOF.skylights.flatMap((skylight) => [skylight[key + '0'], skylight[key + '1']])].sort((p, q) => p - q);
  const xs = cuts(west, east, 'x');
  const zs = cuts(north, south, 'z');
  const open = (x, z) => ROOF.skylights.some((skylight) => x > skylight.x0 && x < skylight.x1 && z > skylight.z0 && z < skylight.z1);
  for (let i = 0; i < xs.length - 1; i++) {
    for (let j = 0; j < zs.length - 1; j++) {
      if (open((xs[i] + xs[i + 1]) / 2, (zs[j] + zs[j + 1]) / 2)) continue;
      box(v(xs[i], S.bottom, zs[j]), v(xs[i + 1], S.top, zs[j + 1]), materials.sheet, true, 'roof-sheet');
    }
  }

  // A curb on the sheet round each skylight, and glazing bars across the opening.
  const curb = 0.1;
  for (const skylight of ROOF.skylights) {
    const { x0, x1, z0, z1 } = skylight;
    box(v(x0 - curb, S.top, z0 - curb), v(x1 + curb, S.top + curb, z0), materials.steel, false);
    box(v(x0 - curb, S.top, z1), v(x1 + curb, S.top + curb, z1 + curb), materials.steel, false);
    box(v(x0 - curb, S.top, z0), v(x0, S.top + curb, z1), materials.steel, false);
    box(v(x1, S.top, z0), v(x1 + curb, S.top + curb, z1), materials.steel, false);
    for (const part of [1 / 3, 2 / 3]) {
      const z = z0 + (z1 - z0) * part;
      bar(v(x0, S.top + 0.03, z), v(x1, S.top + 0.03, z), 0.05, materials.steel);
    }
    const x = (x0 + x1) / 2;
    bar(v(x, S.top + 0.03, z0), v(x, S.top + 0.03, z1), 0.05, materials.steel);
  }

  return { colliders };
}

// A work light under the fire-escape deck, beside the ladder: it is a dark corner, and the ladder is hard
// to pick out in it. Returns where its bulb is, for the light itself.
function addLadderLamp(batcher, materials, ladder) {
  if (!ladder) return null;
  const out = ladder.out.clone().setY(0).normalize();
  const p = ladder.centre.clone().addScaledVector(out, -0.42);
  p.y = ladder.deckY - 0.13;
  p.z -= 0.55;
  batcher.addGeometry(worldBox(new THREE.Vector3(p.x - 0.09, p.y, p.z - 0.09), new THREE.Vector3(p.x + 0.09, p.y + 0.13, p.z + 0.09), 1), materials.steel);
  batcher.addGeometry(worldBox(new THREE.Vector3(p.x - 0.055, p.y - 0.07, p.z - 0.055), new THREE.Vector3(p.x + 0.055, p.y, p.z + 0.055), 1), materials.bulb);
  return new THREE.Vector3(p.x, p.y - 0.12, p.z);
}

/* ------------------------------------------------------------------ */
/* Ground                                                              */
/* ------------------------------------------------------------------ */

function buildGround(textures) {
  const t = textures.asphalt_02;
  const tile = 2.4;
  const width = YARD.east - YARD.west + 0.4;
  const length = ALLEY.halfLength * 2 + 0.4;
  const geometry = new THREE.PlaneGeometry(width, length);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate((YARD.west + YARD.east) / 2, 0, 0);
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * width) / tile, (uv.getY(i) * length) / tile);
  const material = new THREE.MeshStandardMaterial({
    name: 'asphalt',
    map: t.Diffuse,
    normalMap: t.nor_gl,
    aoMap: t.arm,
    roughnessMap: t.arm,
    metalnessMap: t.arm,
    roughness: 1,
    metalness: 1,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'ground';
  mesh.receiveShadow = true;
  return mesh;
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

export function buildLevel(assets) {
  const kits = {};
  for (const [id, root] of Object.entries(assets.models)) kits[id] = new Kit(root);

  const materials = createMaterials(assets.textures);
  const shellBatcher = new Batcher();
  const propBatcher = new Batcher();
  const rangeBatcher = new Batcher();
  const root = new THREE.Group();
  root.name = 'level';

  for (const spec of FACADES) addFacade(shellBatcher, kits, materials, spec);
  const ladder = addFireEscape(shellBatcher, kits.modular_fire_escape);
  addWallRuns(shellBatcher, kits);
  const range = addRange(rangeBatcher, materials);
  const roof = addRoof(rangeBatcher, materials);
  const ladderLamp = addLadderLamp(rangeBatcher, materials, ladder);

  const colliders = [...range.colliders, ...roof.colliders];
  for (const prop of STATIC_PROPS) {
    const kit = kits[prop.kit];
    const { parts, box } = groupParts(kit, prop.names);
    if (box.isEmpty()) {
      for (const name of prop.names) propBatcher.missing.add(name);
      continue;
    }
    const matrix = placementMatrix(box, prop);
    for (const part of parts) propBatcher.addPart(part, matrix, materials.remap({ lamp: prop.lamp ?? null }));
    if (prop.shape) {
      colliders.push({
        shape: prop.shape,
        box: box.clone().applyMatrix4(matrix),
        name: prop.names[0],
        surface: prop.surface ?? 'metal',
        radius: prop.colliderRadius ?? null,
      });
    }
  }

  const missing = [...shellBatcher.missing, ...propBatcher.missing];
  if (missing.length) console.warn('missing kit pieces:', missing.join(', '));

  const shell = shellBatcher.build();
  shell.name = 'shell';
  root.add(shell);
  const statics = propBatcher.build();
  statics.name = 'props';
  root.add(statics);
  const rangeGroup = rangeBatcher.build();
  rangeGroup.name = 'range';
  root.add(rangeGroup);

  const ground = buildGround(assets.textures);
  root.add(ground);

  const dynamic = DYNAMIC_PROPS.map((prop) => {
    const object = spawnGroup(kits[prop.kit], prop.names, prop);
    if (prop.bottle) {
      object.traverse((o) => {
        if (o.isMesh && o.material.name.toLowerCase().includes('glass')) o.material = materials.bottle;
      });
    }
    root.add(object);
    return { ...prop, object };
  });

  return {
    root,
    kits,
    materials,
    ground,
    shell: shell.children.map((mesh) => ({ mesh, surface: surfaceOf(mesh.material) })),
    colliders,
    dynamic,
    ladder,
    ladderLamp,
    range,
    // The fire escape on the east wall: where its deck is centred and how high the lower deck sits.
    fireEscape: { x: YARD.east, z: RANGE.fireEscapeZ, deckY: 3.15 },
    spawn: { position: new THREE.Vector3(0.4, 0, 6.6), yaw: 0 },
  };
}
