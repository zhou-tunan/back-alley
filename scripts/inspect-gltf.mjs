// Prints the node tree of glTF files with world-space bounding boxes and triangle counts.
// Usage: node scripts/inspect-gltf.mjs <file.gltf> [more.gltf ...]
import { readFile } from 'node:fs/promises';
import path from 'node:path';

function mat4FromTRS(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = s;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
}

function mat4Mul(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function transformPoint(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

function fmt(n) {
  return (Math.round(n * 100) / 100).toFixed(2);
}

const depthArg = process.argv.find((a) => a.startsWith('--depth='));
const maxDepth = depthArg ? Number(depthArg.split('=')[1]) : Infinity;
const files = process.argv.slice(2).filter((a) => !a.startsWith('--'));

async function inspect(file) {
  const gltf = JSON.parse(await readFile(file, 'utf8'));
  const nodes = gltf.nodes ?? [];
  const meshes = gltf.meshes ?? [];
  const accessors = gltf.accessors ?? [];
  const materials = gltf.materials ?? [];
  const roots = gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? nodes.map((_, i) => i);
  console.log(`\n=== ${path.basename(file)}: ${nodes.length} nodes, ${meshes.length} meshes, ${materials.length} materials, ${gltf.images?.length ?? 0} images`);

  const walk = (index, parent, depth) => {
    const node = nodes[index];
    const local = node.matrix
      ? node.matrix
      : mat4FromTRS(node.translation, node.rotation, node.scale);
    const world = mat4Mul(parent, local);
    let line = `${'  '.repeat(depth)}${node.name ?? `(node ${index})`}`;
    if (node.mesh !== undefined) {
      const mesh = meshes[node.mesh];
      let tris = 0;
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      const mats = new Set();
      for (const prim of mesh.primitives) {
        const pos = accessors[prim.attributes.POSITION];
        if (!pos) continue;
        tris += (prim.indices !== undefined ? accessors[prim.indices].count : pos.count) / 3;
        if (prim.material !== undefined) mats.add(materials[prim.material]?.name ?? prim.material);
        if (pos.min && pos.max) {
          for (let i = 0; i < 8; i++) {
            const corner = [i & 1 ? pos.max[0] : pos.min[0], i & 2 ? pos.max[1] : pos.min[1], i & 4 ? pos.max[2] : pos.min[2]];
            const p = transformPoint(world, corner);
            for (let k = 0; k < 3; k++) {
              min[k] = Math.min(min[k], p[k]);
              max[k] = Math.max(max[k], p[k]);
            }
          }
        }
      }
      const size = max.map((v, k) => v - min[k]);
      const center = max.map((v, k) => (v + min[k]) / 2);
      line += ` | tris ${Math.round(tris)} | size ${size.map(fmt).join(' x ')} | center ${center.map(fmt).join(', ')} | min ${min.map(fmt).join(', ')} | ${[...mats].join('+')}`;
    }
    console.log(line);
    if (depth >= maxDepth) return;
    for (const child of node.children ?? []) walk(child, world, depth + 1);
  };

  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const root of roots) walk(root, identity, 0);
}

for (const file of files) {
  await inspect(file);
}
