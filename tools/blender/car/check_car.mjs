#!/usr/bin/env node
// Contract check for the car model (plan Task 5, architecture §6 "Car GLB node names").
//
//   node tools/blender/car/check_car.mjs [path/to/ravelle_gt.glb.png] [--json]
//
// Loads the container PNG with glTF-Transform (meshopt-decoded) and asserts what the runtime relies on:
//   * every node name the car runtime animates or looks up exists;
//   * Wheel_XX_Spin and Caliper_XX are children of Wheel_XX; pivots carry the car's axes (no rotation);
//   * wheel centres within 2 cm of (±0.825 front / ±0.81 rear, 0.345, ±1.31), left = +X;
//   * SteeringWheel local +Z points forward along the column (world z > 0.7), on the driver's (+X) side;
//   * camera sockets sit inside the body's bounds and near their nominal positions, with the car's axes;
//   * every named material exists (Glass/Lens alpha BLEND, Paint clearcoat, emissive lights);
//   * Body uses Paint, GaugeScreen uses GaugeScreen with UVs spanning 0..1;
//   * bounding box (mirrors excluded) within 3 cm of 4.55 × 1.25 × 1.95, tyres touch y = 0;
//   * no negative scale on any node; triangles ≤ 220k; textures ≤ 2048; file ≤ 12 MiB.
// Exit code 1 on any failure.
import { readFileSync, existsSync, statSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NodeIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { unpackContainerNode } from '../../assets/check_assets.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DEFAULT = join(ROOT, 'public', 'data', 'models', 'ravelle_gt.glb.png');

const WHEELS = {
  FL: [0.825, 0.345, 1.31],
  FR: [-0.825, 0.345, 1.31],
  RL: [0.81, 0.345, -1.31],
  RR: [-0.81, 0.345, -1.31],
};
const SOCKETS = {
  CAM_Cockpit: [0.37, 1.06, -0.30],
  CAM_Hood: [0, 1.12, 0.55],
  CAM_Bumper: [0, 0.45, 2.30],
};
const NODES = [
  'Body', 'Glass', 'Interior', 'SteeringWheel',
  ...Object.keys(WHEELS).flatMap((w) => [`Wheel_${w}`, `Wheel_${w}_Spin`, `Caliper_${w}`]),
  'Headlights', 'Taillights', 'BrakeLights', 'ReverseLights', 'GaugeScreen',
  ...Object.keys(SOCKETS),
];
const MATERIALS = [
  'Paint', 'Glass', 'Lens', 'Chrome', 'Trim_Black', 'Rubber', 'Rim', 'Disc', 'Caliper',
  'HeadlightEmissive', 'TaillightEmissive', 'BrakeEmissive', 'ReverseEmissive',
  'Interior_Leather', 'Interior_Alcantara', 'Interior_Carbon', 'Interior_Plastic', 'GaugeScreen',
];
const SIZE = { length: 4.55, height: 1.25, width: 1.95 };
const MAX_TRIS = 220000;
const MAX_BYTES = 12 * 1048576;

// ---------------------------------------------------------------------------------------------
// Small matrix helpers (column-major 4×4 as glTF).
const mul = (m, p) => [
  m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
  m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
  m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
];
const dir = (m, d) => {
  const v = [m[0] * d[0] + m[4] * d[1] + m[8] * d[2], m[1] * d[0] + m[5] * d[1] + m[9] * d[2], m[2] * d[0] + m[6] * d[1] + m[10] * d[2]];
  const l = Math.hypot(...v) || 1;
  return v.map((x) => x / l);
};
const det3 = (m) => m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const fmt = (v) => `(${v.map((x) => x.toFixed(3)).join(', ')})`;

function triangles(mesh) {
  let n = 0;
  for (const p of mesh.listPrimitives()) if (p.getMode() === 4) n += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3;
  return n;
}

/** World-space AABB of every mesh under `node` (dequantised through the node's world matrix). */
function meshBounds(node, skip, acc) {
  if (skip(node)) return acc;
  const mesh = node.getMesh();
  if (mesh) {
    const m = node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      const el = [0, 0, 0];
      for (let i = 0, n = pos.getCount(); i < n; i++) {
        pos.getElement(i, el); // getElement de-normalises normalized integer accessors
        const w = mul(m, el);
        for (let k = 0; k < 3; k++) { acc.min[k] = Math.min(acc.min[k], w[k]); acc.max[k] = Math.max(acc.max[k], w[k]); }
      }
    }
  }
  for (const c of node.listChildren()) meshBounds(c, skip, acc);
  return acc;
}

function materialsUnder(node, out = new Set()) {
  const mesh = node.getMesh();
  if (mesh) for (const p of mesh.listPrimitives()) if (p.getMaterial()) out.add(p.getMaterial().getName());
  for (const c of node.listChildren()) materialsUnder(c, out);
  return out;
}

function uvRangeUnder(node, acc = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }) {
  const mesh = node.getMesh();
  if (mesh) {
    for (const p of mesh.listPrimitives()) {
      const uv = p.getAttribute('TEXCOORD_0');
      if (!uv) continue;
      const el = [0, 0];
      for (let i = 0; i < uv.getCount(); i++) {
        uv.getElement(i, el);
        for (let k = 0; k < 2; k++) { acc.min[k] = Math.min(acc.min[k], el[k]); acc.max[k] = Math.max(acc.max[k], el[k]); }
      }
    }
  }
  for (const c of node.listChildren()) uvRangeUnder(c, acc);
  return acc;
}

export async function checkCar(file = DEFAULT) {
  const fails = [];
  const notes = [];
  const fail = (s) => fails.push(s);
  if (!existsSync(file)) return { ok: false, fails: [`${file} does not exist (build it: tools/cpu.sh .venv/bin/python tools/blender/car/build_car.py)`], notes };
  const bytes = statSync(file).size;
  if (bytes > MAX_BYTES) fail(`file is ${(bytes / 1048576).toFixed(2)} MiB (> 12 MiB)`);
  notes.push(`file ${(bytes / 1048576).toFixed(2)} MiB`);

  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  io.setLogger(new Logger(Logger.Verbosity.ERROR));
  const { payload } = unpackContainerNode(readFileSync(file));
  const doc = await io.readBinary(new Uint8Array(payload));
  const root = doc.getRoot();
  const nodes = root.listNodes();
  const byName = new Map();
  for (const n of nodes) if (n.getName()) {
    if (byName.has(n.getName()) && NODES.includes(n.getName())) fail(`node name "${n.getName()}" is not unique`);
    byName.set(n.getName(), n);
  }

  // 1. Node names.
  for (const name of NODES) if (!byName.has(name)) fail(`node "${name}" missing`);

  // 2. No negative scale anywhere.
  for (const n of nodes) {
    const s = n.getScale();
    if (s.some((x) => x <= 0)) fail(`node "${n.getName() || '(unnamed)'}" has non-positive scale ${fmt(s)}`);
    if (det3(n.getWorldMatrix()) <= 0) fail(`node "${n.getName() || '(unnamed)'}" has a mirrored world transform`);
  }

  const isIdentityRot = (n) => {
    const m = n.getWorldMatrix();
    const x = dir(m, [1, 0, 0]), y = dir(m, [0, 1, 0]);
    return x[0] > 0.9999 && y[1] > 0.9999;
  };

  // 3. Wheels.
  for (const [w, want] of Object.entries(WHEELS)) {
    const piv = byName.get(`Wheel_${w}`), spin = byName.get(`Wheel_${w}_Spin`), cal = byName.get(`Caliper_${w}`);
    if (!piv) continue;
    const p = mul(piv.getWorldMatrix(), [0, 0, 0]);
    const d = dist(p, want);
    if (d > 0.02) fail(`Wheel_${w} at ${fmt(p)}, expected ${fmt(want)} (off by ${(d * 100).toFixed(1)} cm)`);
    if (!isIdentityRot(piv)) fail(`Wheel_${w} is rotated: its axes must be the car's axes`);
    if (spin) {
      if (spin.getParentNode() !== piv) fail(`Wheel_${w}_Spin is not a child of Wheel_${w}`);
      if (!isIdentityRot(spin)) fail(`Wheel_${w}_Spin is rotated: its axes must be the car's axes`);
      const ps = mul(spin.getWorldMatrix(), [0, 0, 0]);
      if (dist(ps, p) > 0.001) fail(`Wheel_${w}_Spin is not at the wheel centre (${fmt(ps)})`);
      const mats = materialsUnder(spin);
      for (const mn of ['Rubber', 'Rim', 'Disc']) if (!mats.has(mn)) fail(`Wheel_${w}_Spin has no ${mn} mesh`);
      if (mats.has('Caliper')) fail(`Wheel_${w}_Spin holds a Caliper mesh (calipers must not spin)`);
    }
    if (cal) {
      if (cal.getParentNode() !== piv) fail(`Caliper_${w} is not a child of Wheel_${w}`);
      if (!materialsUnder(cal).has('Caliper')) fail(`Caliper_${w} has no Caliper mesh`);
    }
  }

  // 4. Steering wheel.
  const sw = byName.get('SteeringWheel');
  if (sw) {
    const m = sw.getWorldMatrix();
    const z = dir(m, [0, 0, 1]), x = dir(m, [1, 0, 0]);
    const p = mul(m, [0, 0, 0]);
    if (!(z[2] > 0.7)) fail(`SteeringWheel local +Z is ${fmt(z)} in world space (z must be > 0.7)`);
    if (z[1] > 0.05) fail(`SteeringWheel local +Z points up ${fmt(z)}: forward along the column points down into the dash`);
    if (x[0] < 0.9999) fail(`SteeringWheel must only be tilted about X (local +X is ${fmt(x)})`);
    if (!(p[0] > 0.2 && p[0] < 0.55)) fail(`SteeringWheel hub x = ${p[0].toFixed(3)}: the driver sits on the +X side (~0.37)`);
    notes.push(`steering column tilt ${(Math.asin(-z[1]) * 180 / Math.PI).toFixed(1)}° from horizontal, hub ${fmt(p)}`);
    if (!materialsUnder(sw).size) fail('SteeringWheel has no mesh under it');
  }

  // 5. Bounds (mirrors excluded) and ground contact.
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const skipMirrors = (n) => /^Mirror/.test(n.getName());
  const acc = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const top of scene.listChildren()) meshBounds(top, skipMirrors, acc);
  const ext = { width: acc.max[0] - acc.min[0], height: acc.max[1] - acc.min[1], length: acc.max[2] - acc.min[2] };
  for (const k of ['length', 'height', 'width']) {
    if (Math.abs(ext[k] - SIZE[k]) > 0.03) fail(`${k} ${ext[k].toFixed(3)} m (mirrors excluded), expected ${SIZE[k]} ± 0.03`);
  }
  if (Math.abs(acc.min[1]) > 0.01) fail(`lowest point at y = ${acc.min[1].toFixed(3)} (tyres must touch y = 0)`);
  notes.push(`bounds ${fmt(acc.min)} .. ${fmt(acc.max)}; extents L ${ext.length.toFixed(3)} H ${ext.height.toFixed(3)} W ${ext.width.toFixed(3)} (no mirrors)`);
  const all = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const top of scene.listChildren()) meshBounds(top, () => false, all);
  notes.push(`width with mirrors ${(all.max[0] - all.min[0]).toFixed(3)} m`);

  // 6. Camera sockets.
  const body = byName.get('Body');
  const bodyBox = body ? meshBounds(body, () => false, { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }) : acc;
  for (const [name, want] of Object.entries(SOCKETS)) {
    const n = byName.get(name);
    if (!n) continue;
    const p = mul(n.getWorldMatrix(), [0, 0, 0]);
    if (dist(p, want) > 0.05) fail(`${name} at ${fmt(p)}, expected about ${fmt(want)}`);
    for (let k = 0; k < 3; k++) if (p[k] < bodyBox.min[k] || p[k] > bodyBox.max[k]) fail(`${name} at ${fmt(p)} is outside the body's bounds`);
    if (!isIdentityRot(n)) fail(`${name} must have the car's axes (looking along +Z)`);
    if (n.getMesh()) fail(`${name} must be an empty`);
  }

  // 7. Materials.
  const mats = new Map(root.listMaterials().map((m) => [m.getName(), m]));
  for (const name of MATERIALS) if (!mats.has(name)) fail(`material "${name}" missing`);
  for (const name of ['Glass', 'Lens']) {
    const m = mats.get(name);
    if (m && m.getAlphaMode() !== 'BLEND') fail(`material ${name} alphaMode ${m.getAlphaMode()} (must be BLEND)`);
    if (m && m.getExtension('KHR_materials_transmission')) fail(`material ${name} uses KHR_materials_transmission (not allowed)`);
  }
  const glass = mats.get('Glass');
  if (glass) {
    const a = glass.getAlpha();
    if (a < 0.2 || a > 0.5) fail(`Glass alpha ${a.toFixed(2)} (want about 0.35)`);
    notes.push(`Glass alpha ${a.toFixed(2)} roughness ${glass.getRoughnessFactor().toFixed(2)}`);
  }
  const paint = mats.get('Paint');
  if (paint) {
    const cc = paint.getExtension('KHR_materials_clearcoat');
    if (!cc || cc.getClearcoatFactor() < 0.99) fail('Paint has no clearcoat 1.0 (KHR_materials_clearcoat)');
    notes.push(`Paint metallic ${paint.getMetallicFactor().toFixed(2)} roughness ${paint.getRoughnessFactor().toFixed(2)} clearcoat ${cc ? cc.getClearcoatFactor().toFixed(2) + '/' + cc.getClearcoatRoughnessFactor().toFixed(2) : 'none'}`);
  }
  for (const name of ['HeadlightEmissive', 'TaillightEmissive', 'BrakeEmissive', 'ReverseEmissive', 'GaugeScreen']) {
    const m = mats.get(name);
    if (m && Math.max(...m.getEmissiveFactor()) <= 0 && !m.getEmissiveTexture()) fail(`material ${name} is not emissive`);
  }
  if (mats.get('Rubber') && !mats.get('Rubber').getNormalTexture()) fail('Rubber has no normal texture (sidewall lettering/tread)');

  // 8. Node/material pairings.
  const pairs = { Body: 'Paint', Glass: 'Glass', GaugeScreen: 'GaugeScreen', Headlights: 'HeadlightEmissive', Taillights: 'TaillightEmissive', BrakeLights: 'BrakeEmissive', ReverseLights: 'ReverseEmissive' };
  for (const [node, mat] of Object.entries(pairs)) {
    const n = byName.get(node);
    if (n && !materialsUnder(n).has(mat)) fail(`${node} has no mesh with material ${mat}`);
  }
  const interior = byName.get('Interior');
  if (interior) {
    const im = materialsUnder(interior);
    for (const mn of ['Interior_Leather', 'Interior_Plastic']) if (!im.has(mn)) fail(`Interior has no ${mn} mesh`);
  }
  const gs = byName.get('GaugeScreen');
  if (gs) {
    const r = uvRangeUnder(gs);
    if (!(r.min[0] < 0.01 && r.min[1] < 0.01 && r.max[0] > 0.99 && r.max[1] > 0.99 && r.min[0] > -0.01 && r.max[0] < 1.01 && r.min[1] > -0.01 && r.max[1] < 1.01)) {
      fail(`GaugeScreen UVs span ${fmt(r.min)}..${fmt(r.max)} (must be 0..1)`);
    }
    const b = meshBounds(gs, () => false, { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
    const w = b.max[0] - b.min[0], h = Math.hypot(b.max[1] - b.min[1], b.max[2] - b.min[2]);
    if (Math.abs(w / h - 2) > 0.15) fail(`GaugeScreen is ${w.toFixed(3)} × ${h.toFixed(3)} m (must be 2:1)`);
  }

  // 9. Triangles and textures.
  let tris = 0;
  for (const n of nodes) if (n.getMesh()) tris += triangles(n.getMesh());
  if (tris > MAX_TRIS) fail(`${tris} triangles (> ${MAX_TRIS})`);
  notes.push(`${tris} triangles, ${root.listMaterials().length} materials, ${root.listTextures().length} textures`);
  for (const t of root.listTextures()) {
    const s = t.getSize();
    if (s && Math.max(...s) > 2048) fail(`texture ${t.getName() || t.getURI()} is ${s.join('×')} (> 2048)`);
  }
  return { ok: fails.length === 0, fails, notes, triangles: tris, extents: ext };
}

// True when this file is the script node was started with (also from paths with spaces or symlinks).
function isMain(url) {
  try { return url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--')) ?? DEFAULT;
  const r = await checkCar(file);
  if (args.includes('--json')) console.log(JSON.stringify(r));
  else {
    for (const n of r.notes) console.log(`note: ${n}`);
    for (const f of r.fails) console.log(`FAIL: ${f}`);
    console.log(r.ok ? 'check_car: PASS' : `check_car: ${r.fails.length} failure(s)`);
  }
  process.exit(r.ok ? 0 : 1);
}
