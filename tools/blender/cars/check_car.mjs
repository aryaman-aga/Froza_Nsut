#!/usr/bin/env node
// Contract check for the four garage/traffic cars (plan docs/superpowers/plans/2026-12-18-tarnwald-other-cars.md,
// Tasks 16a-d; design addendum). Owner: integrator. Dimensions come from src/core/cars.json.
//
//   node tools/blender/cars/check_car.mjs --id <pica_sprint|varne_touring|gams_4x4|alcina_1600> [--json]
//
// Drivable model public/data/models/<id>.glb.png (same node/material contract as the Ravelle GT, architecture §6):
//   * every node the car runtime animates or looks up exists, plus IndicatorsLeft/IndicatorsRight;
//   * Wheel_XX_Spin and Caliper_XX are children of Wheel_XX; pivots carry the car's axes; wheel centres within 2 cm
//     of (±track/2, wheelRadius, ±wheelbase/2) with left = +X;
//   * SteeringWheel local +Z points forward along the column, hub on the driver's (+X) side;
//   * camera sockets are empties with the car's axes, inside the body, at plausible heights;
//   * named materials exist (Glass/Lens alpha BLEND, Paint clearcoat, emissive lights, IndicatorEmissive amber);
//   * bounds (mirrors excluded) within 3 cm of length × height × width, tyres touch y = 0;
//   * no negative scale; triangles ≤ 160k; textures ≤ 2048; file ≤ 10 MiB.
// Traffic model public/data/models/<id>_traffic.glb.png:
//   * root-level LOD0..LOD3 with ≤ 30k / 8k / 2k / 400 triangles, each the whole car within 5 cm of the size;
//   * every LOD has a Body mesh with Paint; LOD0 and LOD1 keep Wheel_XX/Wheel_XX_Spin pivots at the wheel centres;
//     LOD0-LOD2 keep Headlights, Taillights, BrakeLights, IndicatorsLeft, IndicatorsRight as separate nodes;
//   * file ≤ 3 MiB, textures ≤ 1024.
// Exit code 1 on any failure.
import { readFileSync, existsSync, statSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NodeIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { unpackContainerNode } from '../../assets/check_assets.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CARS = JSON.parse(readFileSync(join(ROOT, 'src', 'core', 'cars.json'), 'utf8')).cars;

const NODES_BASE = [
  'Body', 'Glass', 'Interior', 'SteeringWheel',
  ...['FL', 'FR', 'RL', 'RR'].flatMap((w) => [`Wheel_${w}`, `Wheel_${w}_Spin`, `Caliper_${w}`]),
  'Headlights', 'Taillights', 'BrakeLights', 'ReverseLights', 'IndicatorsLeft', 'IndicatorsRight', 'GaugeScreen',
  'CAM_Cockpit', 'CAM_Hood', 'CAM_Bumper',
];
const MATERIALS = [
  'Paint', 'Glass', 'Lens', 'Chrome', 'Trim_Black', 'Rubber', 'Rim', 'Disc', 'Caliper',
  'HeadlightEmissive', 'TaillightEmissive', 'BrakeEmissive', 'ReverseEmissive', 'IndicatorEmissive',
  'Interior_Leather', 'Interior_Plastic', 'GaugeScreen',
];
const LIGHT_PAIRS = { Headlights: 'HeadlightEmissive', Taillights: 'TaillightEmissive', BrakeLights: 'BrakeEmissive', IndicatorsLeft: 'IndicatorEmissive', IndicatorsRight: 'IndicatorEmissive' };
const MAX_TRIS = 160000;
const MAX_BYTES = 10 * 1048576;
const TRAFFIC_TRIS = [30000, 8000, 2000, 400];
const TRAFFIC_BYTES = 3 * 1048576;

// ---------------------------------------------------------------------------------------------
// Column-major 4×4 helpers (glTF).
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
const box = () => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });

function triangles(mesh) {
  let n = 0;
  for (const p of mesh.listPrimitives()) if (p.getMode() === 4) n += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3;
  return n;
}
function trianglesUnder(node) {
  let n = node.getMesh() ? triangles(node.getMesh()) : 0;
  for (const c of node.listChildren()) n += trianglesUnder(c);
  return n;
}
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
        pos.getElement(i, el);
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
function findUnder(node, name) {
  if (node.getName() === name) return node;
  for (const c of node.listChildren()) { const f = findUnder(c, name); if (f) return f; }
  return null;
}
function uvRangeUnder(node, acc = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }) {
  const mesh = node.getMesh();
  if (mesh) for (const p of mesh.listPrimitives()) {
    const uv = p.getAttribute('TEXCOORD_0');
    if (!uv) continue;
    const el = [0, 0];
    for (let i = 0; i < uv.getCount(); i++) {
      uv.getElement(i, el);
      for (let k = 0; k < 2; k++) { acc.min[k] = Math.min(acc.min[k], el[k]); acc.max[k] = Math.max(acc.max[k], el[k]); }
    }
  }
  for (const c of node.listChildren()) uvRangeUnder(c, acc);
  return acc;
}
const isIdentityRot = (n) => {
  const m = n.getWorldMatrix();
  const x = dir(m, [1, 0, 0]), y = dir(m, [0, 1, 0]);
  return x[0] > 0.9999 && y[1] > 0.9999;
};
function wheelCentres(c) {
  const zf = c.wheelbase / 2, r = c.wheelRadius;
  return { FL: [c.trackFront / 2, r, zf], FR: [-c.trackFront / 2, r, zf], RL: [c.trackRear / 2, r, -zf], RR: [-c.trackRear / 2, r, -zf] };
}

async function load(file) {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  io.setLogger(new Logger(Logger.Verbosity.ERROR));
  const { payload } = unpackContainerNode(readFileSync(file));
  return io.readBinary(new Uint8Array(payload));
}

function checkWheels(lookup, want, fail, label, { spinMats = true, calipers = true } = {}) {
  for (const [w, p0] of Object.entries(want)) {
    const piv = lookup(`Wheel_${w}`), spin = lookup(`Wheel_${w}_Spin`), cal = lookup(`Caliper_${w}`);
    if (!piv) { fail(`${label}Wheel_${w} missing`); continue; }
    const p = mul(piv.getWorldMatrix(), [0, 0, 0]);
    if (dist(p, p0) > 0.02) fail(`${label}Wheel_${w} at ${fmt(p)}, expected ${fmt(p0)}`);
    if (!isIdentityRot(piv)) fail(`${label}Wheel_${w} is rotated: its axes must be the car's axes`);
    if (!spin) { fail(`${label}Wheel_${w}_Spin missing`); continue; }
    if (spin.getParentNode() !== piv) fail(`${label}Wheel_${w}_Spin is not a child of Wheel_${w}`);
    if (!isIdentityRot(spin)) fail(`${label}Wheel_${w}_Spin is rotated`);
    if (dist(mul(spin.getWorldMatrix(), [0, 0, 0]), p) > 0.001) fail(`${label}Wheel_${w}_Spin is not at the wheel centre`);
    const mats = materialsUnder(spin);
    if (spinMats) for (const mn of ['Rubber', 'Rim', 'Disc']) if (!mats.has(mn)) fail(`${label}Wheel_${w}_Spin has no ${mn} mesh`);
    if (!mats.has('Rubber')) fail(`${label}Wheel_${w}_Spin has no Rubber mesh`);
    if (mats.has('Caliper')) fail(`${label}Wheel_${w}_Spin holds a Caliper mesh (calipers must not spin)`);
    if (calipers) {
      if (!cal) fail(`${label}Caliper_${w} missing`);
      else if (cal.getParentNode() !== piv) fail(`${label}Caliper_${w} is not a child of Wheel_${w}`);
    }
  }
}

export async function checkDrivable(id, file = join(ROOT, 'public', 'data', 'models', `${id}.glb.png`)) {
  const c = CARS[id];
  const fails = [], notes = [];
  const fail = (s) => fails.push(s);
  if (!existsSync(file)) return { ok: false, fails: [`${file} does not exist`], notes };
  const bytes = statSync(file).size;
  if (bytes > MAX_BYTES) fail(`file is ${(bytes / 1048576).toFixed(2)} MiB (> 10 MiB)`);
  notes.push(`file ${(bytes / 1048576).toFixed(2)} MiB`);
  const doc = await load(file);
  const root = doc.getRoot();
  const nodes = root.listNodes();
  const byName = new Map();
  for (const n of nodes) if (n.getName()) {
    if (byName.has(n.getName()) && NODES_BASE.includes(n.getName())) fail(`node name "${n.getName()}" is not unique`);
    byName.set(n.getName(), n);
  }
  for (const name of NODES_BASE) if (!byName.has(name)) fail(`node "${name}" missing`);
  for (const n of nodes) {
    if (n.getScale().some((x) => x <= 0)) fail(`node "${n.getName() || '(unnamed)'}" has non-positive scale`);
    if (det3(n.getWorldMatrix()) <= 0) fail(`node "${n.getName() || '(unnamed)'}" has a mirrored world transform`);
  }
  checkWheels((n) => byName.get(n), wheelCentres(c), fail, '');

  const sw = byName.get('SteeringWheel');
  if (sw) {
    const m = sw.getWorldMatrix();
    const z = dir(m, [0, 0, 1]), x = dir(m, [1, 0, 0]), p = mul(m, [0, 0, 0]);
    if (!(z[2] > 0.7)) fail(`SteeringWheel local +Z is ${fmt(z)} (world z must be > 0.7)`);
    if (z[1] > 0.05) fail(`SteeringWheel local +Z points up ${fmt(z)}`);
    if (x[0] < 0.9999) fail('SteeringWheel must only be tilted about X');
    if (!(p[0] > 0.2 && p[0] < 0.55)) fail(`SteeringWheel hub x = ${p[0].toFixed(3)}: the driver sits on the +X side`);
    if (!materialsUnder(sw).size) fail('SteeringWheel has no mesh under it');
  }

  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const acc = box();
  for (const top of scene.listChildren()) meshBounds(top, (n) => /^Mirror/.test(n.getName()), acc);
  const ext = { width: acc.max[0] - acc.min[0], height: acc.max[1] - acc.min[1], length: acc.max[2] - acc.min[2] };
  for (const k of ['length', 'height', 'width']) if (Math.abs(ext[k] - c[k]) > 0.03) fail(`${k} ${ext[k].toFixed(3)} m (mirrors excluded), expected ${c[k]} ± 0.03`);
  if (Math.abs(acc.min[1]) > 0.01) fail(`lowest point at y = ${acc.min[1].toFixed(3)} (tyres must touch y = 0)`);
  if (Math.abs(acc.max[2] + acc.min[2]) > 0.35) fail(`body is off-centre along Z (${fmt(acc.min)}..${fmt(acc.max)}): origin must sit between the axles`);
  notes.push(`extents L ${ext.length.toFixed(3)} H ${ext.height.toFixed(3)} W ${ext.width.toFixed(3)} (no mirrors)`);

  const body = byName.get('Body');
  const bodyBox = body ? meshBounds(body, () => false, box()) : acc;
  const sockets = {
    CAM_Cockpit: (p) => p[0] > 0.2 && p[0] < 0.55 && p[1] > 0.85 && p[1] < 1.75 && p[2] > -1.0 && p[2] < 0.3,
    CAM_Hood: (p) => Math.abs(p[0]) < 0.05 && p[2] > 0,
    CAM_Bumper: (p) => Math.abs(p[0]) < 0.05 && p[1] > 0.25 && p[1] < 0.8 && p[2] > c.length / 2 - 0.6,
  };
  for (const [name, ok] of Object.entries(sockets)) {
    const n = byName.get(name);
    if (!n) continue;
    const p = mul(n.getWorldMatrix(), [0, 0, 0]);
    if (!ok(p)) fail(`${name} at ${fmt(p)} is not where a driver's eye / hood / bumper camera belongs`);
    for (let k = 0; k < 3; k++) if (p[k] < bodyBox.min[k] - 0.01 || p[k] > bodyBox.max[k] + 0.01) fail(`${name} at ${fmt(p)} is outside the body's bounds`);
    if (!isIdentityRot(n)) fail(`${name} must have the car's axes (looking along +Z)`);
    if (n.getMesh()) fail(`${name} must be an empty`);
    notes.push(`${name} ${fmt(p)}`);
  }

  const mats = new Map(root.listMaterials().map((m) => [m.getName(), m]));
  for (const name of MATERIALS) if (!mats.has(name)) fail(`material "${name}" missing`);
  for (const name of ['Glass', 'Lens']) {
    const m = mats.get(name);
    if (m && m.getAlphaMode() !== 'BLEND') fail(`material ${name} alphaMode ${m.getAlphaMode()} (must be BLEND)`);
    if (m && m.getExtension('KHR_materials_transmission')) fail(`material ${name} uses KHR_materials_transmission`);
  }
  const glass = mats.get('Glass');
  if (glass && (glass.getAlpha() < 0.2 || glass.getAlpha() > 0.5)) fail(`Glass alpha ${glass.getAlpha().toFixed(2)} (want about 0.35)`);
  const paint = mats.get('Paint');
  if (paint) {
    const cc = paint.getExtension('KHR_materials_clearcoat');
    if (!cc || cc.getClearcoatFactor() < 0.99) fail('Paint has no clearcoat 1.0 (KHR_materials_clearcoat)');
  }
  for (const name of ['HeadlightEmissive', 'TaillightEmissive', 'BrakeEmissive', 'ReverseEmissive', 'IndicatorEmissive', 'GaugeScreen']) {
    const m = mats.get(name);
    if (m && Math.max(...m.getEmissiveFactor()) <= 0 && !m.getEmissiveTexture()) fail(`material ${name} is not emissive`);
  }
  const ind = mats.get('IndicatorEmissive');
  if (ind) { const e = ind.getEmissiveFactor(); if (!(e[0] > e[2] * 2 && e[1] > e[2])) fail(`IndicatorEmissive ${fmt(e)} is not amber`); }
  if (mats.get('Rubber') && !mats.get('Rubber').getNormalTexture()) fail('Rubber has no normal texture (sidewall/tread)');
  const pairs = { Body: 'Paint', Glass: 'Glass', GaugeScreen: 'GaugeScreen', ReverseLights: 'ReverseEmissive', ...LIGHT_PAIRS };
  for (const [node, mat] of Object.entries(pairs)) {
    const n = byName.get(node);
    if (n && !materialsUnder(n).has(mat)) fail(`${node} has no mesh with material ${mat}`);
  }
  for (const [node, side] of [['IndicatorsLeft', 1], ['IndicatorsRight', -1]]) {
    const n = byName.get(node);
    if (!n) continue;
    const b = meshBounds(n, () => false, box());
    if (!(((b.min[0] + b.max[0]) / 2) * side > 0.2)) fail(`${node} is not on the car's ${side > 0 ? 'left (+X)' : 'right (−X)'} side`);
    if (!(b.min[2] < -c.length / 2 + 0.6 && b.max[2] > c.length / 2 - 0.6)) fail(`${node} must have lamps at the front and the rear`);
  }
  const interior = byName.get('Interior');
  if (interior) { const im = materialsUnder(interior); for (const mn of ['Interior_Leather', 'Interior_Plastic']) if (!im.has(mn)) fail(`Interior has no ${mn} mesh`); }
  const gs = byName.get('GaugeScreen');
  if (gs) {
    const r = uvRangeUnder(gs);
    if (!(r.min[0] < 0.01 && r.min[1] < 0.01 && r.max[0] > 0.99 && r.max[1] > 0.99 && r.min[0] > -0.01 && r.max[0] < 1.01 && r.min[1] > -0.01 && r.max[1] < 1.01)) fail(`GaugeScreen UVs span ${fmt(r.min)}..${fmt(r.max)} (must be 0..1)`);
    const b = meshBounds(gs, () => false, box());
    const w = b.max[0] - b.min[0], h = Math.hypot(b.max[1] - b.min[1], b.max[2] - b.min[2]);
    if (Math.abs(w / h - 2) > 0.15) fail(`GaugeScreen is ${w.toFixed(3)} × ${h.toFixed(3)} m (must be 2:1)`);
  }
  let tris = 0;
  for (const n of nodes) if (n.getMesh()) tris += triangles(n.getMesh());
  if (tris > MAX_TRIS) fail(`${tris} triangles (> ${MAX_TRIS})`);
  notes.push(`${tris} triangles, ${root.listMaterials().length} materials, ${root.listTextures().length} textures`);
  for (const t of root.listTextures()) { const s = t.getSize(); if (s && Math.max(...s) > 2048) fail(`texture ${t.getName() || t.getURI()} is ${s.join('×')} (> 2048)`); }
  return { ok: fails.length === 0, fails, notes };
}

export async function checkTraffic(id, file = join(ROOT, 'public', 'data', 'models', `${id}_traffic.glb.png`)) {
  const c = CARS[id];
  const fails = [], notes = [];
  const fail = (s) => fails.push(s);
  if (!existsSync(file)) return { ok: false, fails: [`${file} does not exist`], notes };
  const bytes = statSync(file).size;
  if (bytes > TRAFFIC_BYTES) fail(`file is ${(bytes / 1048576).toFixed(2)} MiB (> 3 MiB)`);
  notes.push(`file ${(bytes / 1048576).toFixed(2)} MiB`);
  const doc = await load(file);
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  for (const n of root.listNodes()) if (det3(n.getWorldMatrix()) <= 0) fail(`node "${n.getName() || '(unnamed)'}" has a mirrored world transform`);
  const tops = new Map(scene.listChildren().map((n) => [n.getName(), n]));
  for (let i = 0; i < 4; i++) {
    const lod = tops.get(`LOD${i}`);
    const L = `LOD${i}/`;
    if (!lod) { fail(`root-level node LOD${i} missing`); continue; }
    const tris = trianglesUnder(lod);
    if (tris > TRAFFIC_TRIS[i]) fail(`${L} ${tris} triangles (> ${TRAFFIC_TRIS[i]})`);
    const b = meshBounds(lod, (n) => /^Mirror/.test(n.getName()), box());
    const ext = { width: b.max[0] - b.min[0], height: b.max[1] - b.min[1], length: b.max[2] - b.min[2] };
    for (const k of ['length', 'height', 'width']) if (Math.abs(ext[k] - c[k]) > 0.05) fail(`${L} ${k} ${ext[k].toFixed(3)} m, expected ${c[k]} ± 0.05`);
    if (Math.abs(b.min[1]) > 0.02) fail(`${L} lowest point at y = ${b.min[1].toFixed(3)} (must touch y = 0)`);
    const bodyNode = findUnder(lod, 'Body');
    if (!bodyNode || !materialsUnder(bodyNode).has('Paint')) fail(`${L}Body with material Paint missing`);
    if (i <= 1) checkWheels((n) => findUnder(lod, n), wheelCentres(c), fail, L, { spinMats: false, calipers: false });
    if (i <= 2) for (const [node, mat] of Object.entries(LIGHT_PAIRS)) {
      const n = findUnder(lod, node);
      if (!n) fail(`${L}${node} missing`);
      else if (!materialsUnder(n).has(mat)) fail(`${L}${node} has no mesh with material ${mat}`);
    }
    notes.push(`${L} ${tris} triangles, L ${ext.length.toFixed(2)} H ${ext.height.toFixed(2)} W ${ext.width.toFixed(2)}`);
  }
  for (const t of root.listTextures()) { const s = t.getSize(); if (s && Math.max(...s) > 1024) fail(`texture ${t.getName() || t.getURI()} is ${s.join('×')} (> 1024)`); }
  return { ok: fails.length === 0, fails, notes };
}

// True when this file is the script node was started with (also from paths with spaces or symlinks).
function isMain(url) {
  try { return url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const id = args[args.indexOf('--id') + 1];
  if (!args.includes('--id') || !CARS[id] || id === 'ravelle_gt') {
    console.error(`usage: check_car.mjs --id <${Object.keys(CARS).filter((k) => k !== 'ravelle_gt').join('|')}> [--json]`);
    process.exit(2);
  }
  const d = await checkDrivable(id);
  const t = await checkTraffic(id);
  if (args.includes('--json')) console.log(JSON.stringify({ drivable: d, traffic: t }));
  else {
    for (const [label, r] of [['drivable', d], ['traffic', t]]) {
      for (const n of r.notes) console.log(`${label} note: ${n}`);
      for (const f of r.fails) console.log(`${label} FAIL: ${f}`);
    }
    console.log(d.ok && t.ok ? `check_car ${id}: PASS` : `check_car ${id}: ${d.fails.length + t.fails.length} failure(s)`);
  }
  process.exit(d.ok && t.ok ? 0 : 1);
}
