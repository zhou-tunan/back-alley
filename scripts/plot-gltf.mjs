// Offline orthographic render of a glTF file to a PNG, so assets can be inspected without a browser.
// Usage: node scripts/plot-gltf.mjs <file.gltf> <out.png> [--view=xy|xz|zy] [--nodes=regex]
//        [--width=1000] [--move=name:dx,dy,dz]... [--rotz=name:deg:px,py,pz]...
// The glTF is only read as data (JSON + buffers); nothing from its directory is executed.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [gltfPath, outPath, ...rest] = process.argv.slice(2);
if (!gltfPath || !outPath) {
  console.error('usage: node scripts/plot-gltf.mjs <file.gltf> <out.png> [--view=xy|xz|zy] [--nodes=regex] [--width=1000] [--move=name:dx,dy,dz] [--rotz=name:deg:px,py,pz]');
  process.exit(1);
}

const options = { view: 'xy', nodes: null, width: 1000, moves: new Map(), rotz: new Map(), bounds: null };
for (const arg of rest) {
  const [key, value] = arg.replace(/^--/, '').split(/=(.*)/s);
  if (key === 'view') options.view = value;
  else if (key === 'nodes') options.nodes = new RegExp(value);
  else if (key === 'width') options.width = Number(value);
  else if (key === 'bounds') options.bounds = value.split(',').map(Number);
  else if (key === 'move') {
    const [name, xyz] = value.split(':');
    options.moves.set(name, xyz.split(',').map(Number));
  } else if (key === 'rotz') {
    const [name, deg, pivot] = value.split(':');
    options.rotz.set(name, { deg: Number(deg), pivot: pivot.split(',').map(Number) });
  }
}

const gltf = JSON.parse(fs.readFileSync(gltfPath, 'utf8'));
const buffers = (gltf.buffers ?? []).map((buffer) => {
  const uri = decodeURIComponent(buffer.uri);
  if (/^[a-z]+:/i.test(uri) || path.isAbsolute(uri)) throw new Error(`refusing to load external buffer ${uri}`);
  return fs.readFileSync(path.join(path.dirname(gltfPath), uri));
});

const COMPONENTS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function readAccessor(index) {
  const accessor = gltf.accessors[index];
  const view = gltf.bufferViews[accessor.bufferView];
  const Type = COMPONENTS[accessor.componentType];
  const size = SIZES[accessor.type];
  const stride = view.byteStride ?? size * Type.BYTES_PER_ELEMENT;
  const base = buffers[view.buffer].subarray((view.byteOffset ?? 0) + (accessor.byteOffset ?? 0));
  const out = new Float64Array(accessor.count * size);
  const view2 = new DataView(base.buffer, base.byteOffset, base.byteLength);
  for (let i = 0; i < accessor.count; i++) {
    for (let c = 0; c < size; c++) {
      const at = i * stride + c * Type.BYTES_PER_ELEMENT;
      const type = accessor.componentType;
      out[i * size + c] =
        type === 5126 ? view2.getFloat32(at, true)
        : type === 5125 ? view2.getUint32(at, true)
        : type === 5123 ? view2.getUint16(at, true)
        : type === 5121 ? view2.getUint8(at)
        : type === 5122 ? view2.getInt16(at, true)
        : view2.getInt8(at);
    }
  }
  return { data: out, size, count: accessor.count };
}

/* --- tiny matrix helpers (column-major 4x4) --- */
const mul = (a, b) => {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
};
const fromTRS = (t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) => {
  const [x, y, z, w] = q;
  const r = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)];
  return [r[0] * s[0], r[1] * s[0], r[2] * s[0], 0, r[3] * s[1], r[4] * s[1], r[5] * s[1], 0, r[6] * s[2], r[7] * s[2], r[8] * s[2], 0, t[0], t[1], t[2], 1];
};
const apply = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
const rotZ = (deg, pivot) => {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const r = [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const t = [pivot[0], pivot[1], pivot[2]];
  const back = [-t[0], -t[1], -t[2]];
  return mul(fromTRS(t, [0, 0, 0, 1]), mul(r, fromTRS(back, [0, 0, 0, 1])));
};

/* --- collect world-space triangles per node --- */
const nodes = gltf.nodes ?? [];
const world = new Array(nodes.length);
function worldOf(i) {
  if (world[i]) return world[i];
  const node = nodes[i];
  const local = node.matrix ?? fromTRS(node.translation, node.rotation, node.scale);
  const parent = nodes.findIndex((n) => (n.children ?? []).includes(i));
  let m = parent >= 0 ? mul(worldOf(parent), local) : local;
  const rz = options.rotz.get(node.name);
  if (rz) m = mul(rotZ(rz.deg, rz.pivot), m);
  const move = options.moves.get(node.name);
  if (move) m = mul(fromTRS(move, [0, 0, 0, 1]), m);
  return (world[i] = m);
}

const AXES = { xy: [0, 1, 2], xz: [0, 2, 1], zy: [2, 1, 0] }[options.view];
const draws = [];
let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
nodes.forEach((node, i) => {
  if (node.mesh === undefined) return;
  if (options.nodes && !options.nodes.test(node.name)) return;
  const m = worldOf(i);
  const hue = [...node.name].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);
  for (const primitive of gltf.meshes[node.mesh].primitives) {
    if (primitive.mode !== undefined && primitive.mode !== 4) continue;
    const position = readAccessor(primitive.attributes.POSITION);
    const index = primitive.indices !== undefined ? readAccessor(primitive.indices) : null;
    const points = new Float64Array(position.count * 3);
    for (let p = 0; p < position.count; p++) {
      const w = apply(m, [position.data[p * 3], position.data[p * 3 + 1], position.data[p * 3 + 2]]);
      points.set(w, p * 3);
      minU = Math.min(minU, w[AXES[0]]);
      maxU = Math.max(maxU, w[AXES[0]]);
      minV = Math.min(minV, w[AXES[1]]);
      maxV = Math.max(maxV, w[AXES[1]]);
    }
    const count = index ? index.count : position.count;
    draws.push({ name: node.name, points, index: index?.data, count, hue });
  }
});

/* --- raster --- */
const width = options.width;
let margin = (maxU - minU) * 0.04;
let scale = width / (maxU - minU + margin * 2);
let height = Math.max(8, Math.ceil((maxV - minV + margin * 2) * scale));
if (options.bounds) {
  // Fit the requested window around its centre; px()/py() below stay the single mapping for grid and triangles.
  const [u0, v0, u1, v1] = options.bounds;
  scale = width / (u1 - u0);
  height = Math.max(8, Math.round((v1 - v0) * scale));
  margin = 0;
  minU = (u0 + u1) / 2 - width / scale / 2;
  minV = (v0 + v1) / 2 - height / scale / 2;
}
const color = new Uint8Array(width * height * 3);
const depth = new Float64Array(width * height).fill(-Infinity);
const px = (u) => (u - minU + margin) * scale;
const py = (v) => height - 1 - (v - minV + margin) * scale;

// Grid: 0.1 m minor, 0.5 m major, axes brightest.
const gridValue = (g) => (Math.abs(g) < 1e-6 ? 110 : Math.abs(g * 2 - Math.round(g * 2)) < 1e-6 ? 62 : 34);
for (let x = 0; x < width; x++) {
  const u = (x + 0.5) / scale + minU - margin;
  const g = Math.round(u * 10) / 10;
  if (Math.abs(u - g) * scale > 0.5) continue;
  const value = gridValue(g);
  for (let y = 0; y < height; y++) {
    const o = (y * width + x) * 3;
    color[o] = color[o + 1] = color[o + 2] = value;
  }
}
for (let y = 0; y < height; y++) {
  const v = (height - 1 - y + 0.5) / scale + minV - margin;
  const g = Math.round(v * 10) / 10;
  if (Math.abs(v - g) * scale > 0.5) continue;
  const value = gridValue(g);
  for (let x = 0; x < width; x++) {
    const o = (y * width + x) * 3;
    color[o] = color[o + 1] = color[o + 2] = value;
  }
}

const light = [0.35, 0.5, 0.79];
for (const draw of draws) {
  const rgb = [0, 0, 0];
  const h = draw.hue / 360;
  const f = (n) => {
    const k = (n + h * 12) % 12;
    return 0.55 - 0.4 * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  rgb[0] = f(0);
  rgb[1] = f(8);
  rgb[2] = f(4);
  for (let t = 0; t < draw.count; t += 3) {
    const ids = [0, 1, 2].map((k) => (draw.index ? draw.index[t + k] : t + k));
    const p = ids.map((id) => [draw.points[id * 3], draw.points[id * 3 + 1], draw.points[id * 3 + 2]]);
    const e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
    const e2 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const len = Math.hypot(...n) || 1;
    const facing = n[AXES[2]] / len;
    if (facing <= 0) continue; // back faces are culled, like the renderer
    const shade = 0.25 + 0.75 * Math.abs((n[0] * light[0] + n[1] * light[1] + n[2] * light[2]) / len);
    const s = p.map((q) => [px(q[AXES[0]]), py(q[AXES[1]]), q[AXES[2]]]);
    const area = (s[1][0] - s[0][0]) * (s[2][1] - s[0][1]) - (s[2][0] - s[0][0]) * (s[1][1] - s[0][1]);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(s[0][0], s[1][0], s[2][0])));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(s[0][0], s[1][0], s[2][0])));
    const y0 = Math.max(0, Math.floor(Math.min(s[0][1], s[1][1], s[2][1])));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(s[0][1], s[1][1], s[2][1])));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const cx = x + 0.5;
        const cy = y + 0.5;
        const w0 = ((s[1][0] - cx) * (s[2][1] - cy) - (s[2][0] - cx) * (s[1][1] - cy)) / area;
        const w1 = ((s[2][0] - cx) * (s[0][1] - cy) - (s[0][0] - cx) * (s[2][1] - cy)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * s[0][2] + w1 * s[1][2] + w2 * s[2][2];
        const o = y * width + x;
        if (z <= depth[o]) continue;
        depth[o] = z;
        color[o * 3] = rgb[0] * shade * 255;
        color[o * 3 + 1] = rgb[1] * shade * 255;
        color[o * 3 + 2] = rgb[2] * shade * 255;
      }
    }
  }
}

/* --- PNG --- */
const table = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
};
const raw = Buffer.alloc((width * 3 + 1) * height);
for (let y = 0; y < height; y++) {
  raw[y * (width * 3 + 1)] = 0;
  Buffer.from(color.buffer, y * width * 3, width * 3).copy(raw, y * (width * 3 + 1) + 1);
}
const header = Buffer.alloc(13);
header.writeUInt32BE(width, 0);
header.writeUInt32BE(height, 4);
header[8] = 8;
header[9] = 2;
fs.writeFileSync(
  outPath,
  Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]),
);
console.log(`${path.basename(outPath)}: ${width}x${height}, view ${options.view}, u=[${minU.toFixed(3)}, ${maxU.toFixed(3)}] v=[${minV.toFixed(3)}, ${maxV.toFixed(3)}], ${(1 / scale).toFixed(5)} m/px`);
