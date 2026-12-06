import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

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

export function createMaterials() {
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

  return { glass, lit, lampGlass, bulb, bottle, backing, remap };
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
    position: [ALLEY.halfWidth, 0, -ALLEY.halfLength],
    rotY: -Math.PI / 2,
    floors: [
      [
        { x: 0, wall: 'wall_standard_standard_01' },
        { x: 3, wall: 'wall_door_centered_small_01' },
        { x: 6, wall: 'wall_standard_standard_01' },
        { x: 9, wall: 'wall_door_centered_large_01' },
        { x: 12, wall: 'wall_standard_standard_01' },
        { x: 15, wall: 'wall_door_offset_small_01' },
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
    position: [-3, 0, -ALLEY.halfLength],
    rotY: 0,
    floors: [
      [{ x: 0, wall: 'wall_door_garage_door_01' }],
      [
        { x: 0, wall: 'wall_window_centered_large_02' },
        { x: 3, wall: 'wall_window_centered_medium_02' },
      ],
      [
        { x: 0, wall: 'wall_window_centered_large_03' },
        { x: 3, wall: 'wall_window_centered_medium_03' },
      ],
    ],
    lit: {},
    dado: 'dado_standard_standard_01',
    base: 'base_standard_standard_01',
    cornice: 'cornice03_standard_standard_01',
    crown: 'crown_standard_standard_01',
  },
  {
    name: 'south',
    kit: FACTORY,
    position: [ALLEY.halfWidth, 0, ALLEY.halfLength],
    rotY: Math.PI,
    floors: [
      [
        { x: 0, wall: 'wall_door_centered_small_01' },
        { x: 3, wall: 'wall_standard_standard_01' },
      ],
      [
        { x: 0, wall: 'wall_window_centered_small_02' },
        { x: 3, wall: 'wall_standard_standard_01' },
      ],
      [
        { x: 0, wall: 'wall_window_centered_small_03' },
        { x: 3, wall: 'wall_standard_standard_01' },
      ],
    ],
    lit: {},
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

const STATIC_PROPS = [
  { kit: 'covered_car', names: ['covered_car', 'covered_car_wheel_01', 'covered_car_wheel_02', 'covered_car_wheel_03', 'covered_car_wheel_04'], pos: [-1.42, 0, 3.4], rot: [0, 0.04, 0], shape: 'box', surface: 'rubber' },
  { kit: 'street_lamp_01', names: ['street_lamp_01'], pos: [1.95, 0, -5.2], rot: [0, Math.PI, 0], lamp: 'warm', shape: 'cylinder', colliderRadius: 0.11 },
  { kit: 'street_lamp_02', names: ['street_lamp_02'], pos: [-ALLEY.halfWidth, 3.6, -1.2], rot: [0, Math.PI / 2, 0], anchor: WALL_ANCHOR, lamp: 'warm' },
  { kit: 'security_light', names: ['security_light', 'security_light_glass'], pos: [0, 3.3, -ALLEY.halfLength], anchor: WALL_ANCHOR, lamp: 'cool' },
  { kit: 'security_camera_01', names: ['security_camera_01'], pos: [1.9, 3.7, -ALLEY.halfLength], anchor: WALL_ANCHOR },
  { kit: 'concrete_road_barrier', names: ['concrete_road_barrier'], pos: [-0.95, 0, -6.5], rot: [0, 0.18, 0], shape: 'box', surface: 'concrete' },
  { kit: 'concrete_road_barrier', names: ['concrete_road_barrier'], pos: [1.25, 0, -2.9], rot: [0, 1.5, 0], shape: 'box', surface: 'concrete' },
  { kit: 'metal_trash_can', names: ['metal_trash_can_rust', 'metal_trash_can_rust_handle_left', 'metal_trash_can_rust_handle_right', 'metal_trash_can_rust_lid'], pos: [2.0, 0, 7.2], rot: [0, 0.3, 0], shape: 'box' },
  { kit: 'metal_trash_can', names: ['metal_trash_can', 'metal_trash_can_handle_left', 'metal_trash_can_handle_right'], pos: [-2.0, 0, -7.7], rot: [0, 2.6, 0], shape: 'box' },
  { kit: 'barrel_stove', names: ['barrel_stove'], pos: [1.95, 0, 1.3], shape: 'cylinder' },
  { kit: 'utility_box_01', names: ['utility_box_01_box'], pos: [2.22, 0, -7.7], rot: [0, -Math.PI / 2, 0], shape: 'box' },
  { kit: 'exterior_aircon_unit', names: ['exterior_aircon_unit_rusted'], pos: [-ALLEY.halfWidth, 3.35, 0.6], rot: [0, Math.PI / 2, 0], anchor: WALL_ANCHOR },
  { kit: 'exterior_aircon_unit', names: ['exterior_aircon_unit'], pos: [ALLEY.halfWidth, 3.4, -3.4], rot: [0, -Math.PI / 2, 0], anchor: WALL_ANCHOR },
  { kit: 'water_manhole_cover', names: ['water_manhole_cover_frame', 'water_manhole_cover'], pos: [0.35, 0, 2.2] },
  { kit: 'trashbag', names: ['trashbag'], pos: [2.1, 0, 8.0], rot: [0, 0.4, 0] },
  { kit: 'trashbag', names: ['trashbag'], pos: [1.55, 0, 8.25], rot: [0, 2.1, 0], scale: 0.9 },
  { kit: 'trashbag', names: ['trashbag'], pos: [-2.1, 0, -8.3], rot: [0, 1.2, 0], scale: 1.1 },
];

// Things the player can knock around once physics is on.
const DYNAMIC_PROPS = [
  { kit: 'Barrel_01', names: ['Barrel_01'], pos: [2.05, 0, -1.2], shape: 'cylinder', mass: 18 },
  { kit: 'Barrel_01', names: ['Barrel_01'], pos: [2.0, 0, -0.45], rot: [0, 1.1, 0], shape: 'cylinder', mass: 18 },
  { kit: 'wooden_crate_02', names: ['wooden_crate_02_crate', 'wooden_crate_02_lid'], pos: [-1.75, 0, -1.5], rot: [0, 0.25, 0], shape: 'box', mass: 9 },
  { kit: 'wooden_crate_02', names: ['wooden_crate_02_crate', 'wooden_crate_02_lid'], pos: [-1.8, 0.45, -1.45], rot: [0, -0.2, 0], shape: 'box', mass: 9 },
  { kit: 'old_military_crate', names: ['old_military_crate_a', 'old_military_crate_lid_a', 'old_military_crate_loop_a', 'old_military_crate_latch_a', 'old_military_crate_cloth_a'], pos: [0.95, 0, -7.4], rot: [0, 0.5, 0], shape: 'box', mass: 6 },
  { kit: 'old_tyre', names: ['old_tyre'], pos: [-1.5, 0.08, -4.3], rot: [Math.PI / 2, 0, 0], shape: 'cylinder', axis: 'z', mass: 7 },
  { kit: 'old_tyre', names: ['old_tyre'], pos: [-2.29, 0.016, -3.4], quat: [-0.0706, 0.7036, 0.0706, 0.7036], shape: 'cylinder', axis: 'z', mass: 7 },
  { kit: 'rusted_wheel_rim_01', names: ['rusted_wheel_rim_01'], pos: [1.3, 0.075, 4.9], rot: [Math.PI / 2, 0, 0], shape: 'cylinder', axis: 'z', mass: 5 },
  { kit: 'propane_tank', names: ['propane_tank'], pos: [1.6, 0, 2.1], shape: 'cylinder', mass: 8 },
  { kit: 'metal_jerrycan_green', names: ['metal_jerrycan_green_body', 'metal_jerrycan_green_cap', 'metal_jerrycan_green_pin', 'metal_jerrycan_green_latch', 'metal_jerrycan_green_fastener'], pos: [-2.05, 0, 6.2], rot: [0, 1.4, 0], shape: 'box', mass: 4 },
  { kit: 'ammo_box', names: ['ammo_box', 'ammo_box_handle', 'ammo_box_handle_ring_a', 'ammo_box_handle_ring_b', 'ammo_box_latch'], pos: [0.9, 0, -7.35], rot: [0, -0.3, 0], shape: 'box', mass: 1.5 },
  { kit: 'spray_paint_bottles_02', names: ['spray_paint_bottles_02'], pos: [-0.8, 0.83, -6.4], shape: 'cylinder', mass: 0.4 },
  { kit: 'spray_paint_bottles_02', names: ['spray_paint_bottles_02_dented'], pos: [-1.1, 0.83, -6.65], shape: 'cylinder', mass: 0.4 },
  { kit: 'wine_bottles_01', names: ['wine_bottles_01_bordeaux'], pos: [1.2, 0.83, -2.75], bottle: true, shape: 'cylinder', mass: 0.6, glass: true },
  { kit: 'wine_bottles_01', names: ['wine_bottles_01_alsace'], pos: [1.35, 0.83, -3.05], bottle: true, shape: 'cylinder', mass: 0.6, glass: true },
  { kit: 'wine_bottles_01', names: ['wine_bottles_01_burgundy'], pos: [1.3, 0.83, -2.5], bottle: true, shape: 'cylinder', mass: 0.6, glass: true },
];

function addFireEscape(batcher, kit) {
  // Kit pieces extend toward +Z from a wall plane at z = -0.77. Mount on the east wall, facing -X.
  const base = new THREE.Matrix4().compose(
    new THREE.Vector3(ALLEY.halfWidth - 0.77, 0, 4.6),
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
  a.place('modular_fire_escape_ladder_bottom', { pos: [2.0, 0.1, 0], scale: [1, 4.2 / 6.47, 1], anchor: centred });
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
    new THREE.Vector3(ALLEY.halfWidth, 0, 8.2),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
    new THREE.Vector3(1, 1, 1),
  );
  const g = new Assembler(gutterKit, batcher, gutterBase);
  const plane = { x: 'center', y: 'min', z: 0 };
  for (let i = 0; i < 8; i++) g.place('modular_metal_gutter_section', { pos: [0, 0.3 + i, 0], anchor: plane });
  g.place('modular_metal_gutter_outlet', { pos: [0, 0, 0], anchor: plane });
}

/* ------------------------------------------------------------------ */
/* Ground                                                              */
/* ------------------------------------------------------------------ */

function buildGround(textures) {
  const t = textures.asphalt_02;
  const tile = 2.4;
  const width = ALLEY.halfWidth * 2 + 0.4;
  const length = ALLEY.halfLength * 2 + 0.4;
  const geometry = new THREE.PlaneGeometry(width, length);
  geometry.rotateX(-Math.PI / 2);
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

  const materials = createMaterials();
  const shellBatcher = new Batcher();
  const propBatcher = new Batcher();
  const root = new THREE.Group();
  root.name = 'level';

  for (const spec of FACADES) addFacade(shellBatcher, kits, materials, spec);
  addFireEscape(shellBatcher, kits.modular_fire_escape);
  addWallRuns(shellBatcher, kits);

  const colliders = [];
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
    spawn: { position: new THREE.Vector3(0.4, 0, 6.6), yaw: 0 },
  };
}
