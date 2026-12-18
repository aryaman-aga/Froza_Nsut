#!/usr/bin/env node
// Optimise a Blender-exported GLB for the game and wrap it in a container PNG (the host refuses .glb).
//
//   node tools/assets/optimize_glb.mjs <in.glb> <out.glb.png> [options]
//
// Options:
//   --max-texture <px>     downscale embedded textures to fit (default 2048)
//   --quality <0-100>      WebP quality for colour/ARM textures (default 85; normal maps use max(quality, 92))
//   --kind <text>          container kind tag (default "glb")
//
// What it does, in order:
//   1. Moves every mesh held by a *named* node onto a new unnamed child node. Named nodes are pivots the
//      runtime animates or looks up (Wheel_FL_Spin, SteeringWheel, LOD0, kit roots), and quantization below
//      bakes a scale/offset into whichever node holds a mesh, which would move those pivots.
//   2. dedup (keeps uniquely named materials: the runtime finds materials like "Paint" by name),
//      prune (keeps empty leaves: camera sockets and COLLIDER_* empties), weld.
//   3. Re-encodes embedded textures as WebP (EXT_texture_webp), fitted inside --max-texture.
//   4. meshopt: reorder + quantize (KHR_mesh_quantization) + EXT_meshopt_compression.
//   5. Writes the GLB inside a container PNG and prints one JSON line of stats:
//      {"out", "bytes", "glbBytes", "triangles", "lods": {"<node>": triangles}, "nodes": [...], "textures": [...]}
//
// Runtime note: geometry is quantized (normalized int attributes + a node transform). Code that bakes a
// mesh into world/model space must convert attributes to Float32 first: see src/core/gltfUtil.ts.
import { statSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { NodeIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, weld, meshopt, textureCompress } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import { writeContainer } from '../pack/pngpack.mjs';

const MAX_CONTAINER_BYTES = 30 * 1024 * 1024;

function parseArgs(argv) {
  const pos = [];
  const opt = { maxTexture: 2048, quality: 85, kind: 'glb' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--max-texture') opt.maxTexture = Number(argv[++i]);
    else if (a === '--quality') opt.quality = Number(argv[++i]);
    else if (a === '--kind') opt.kind = argv[++i];
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else pos.push(a);
  }
  if (pos.length !== 2) throw new Error('usage: optimize_glb.mjs <in.glb> <out.glb.png> [--max-texture px] [--quality q] [--kind k]');
  return { input: pos[0], output: pos[1], ...opt };
}

function triangleCount(mesh) {
  let n = 0;
  for (const prim of mesh.listPrimitives()) {
    const mode = prim.getMode();
    if (mode !== 4) continue; // TRIANGLES only
    const idx = prim.getIndices();
    n += (idx ? idx.getCount() : prim.getAttribute('POSITION').getCount()) / 3;
  }
  return n;
}

function subtreeTriangles(node) {
  let n = 0;
  const m = node.getMesh();
  if (m) n += triangleCount(m);
  for (const c of node.listChildren()) n += subtreeTriangles(c);
  return n;
}

export async function optimizeGlb(input, output, { maxTexture = 2048, quality = 85, kind = 'glb' } = {}) {
  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
    'meshopt.encoder': MeshoptEncoder,
    'meshopt.decoder': MeshoptDecoder,
  });
  const doc = await io.read(input);
  doc.setLogger(new Logger(Logger.Verbosity.WARN));
  const root = doc.getRoot();

  // 1. Keep named pivots exact: meshes go onto unnamed children.
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh || !node.getName() || node.getSkin()) continue;
    const child = doc.createNode('').setMesh(mesh);
    node.setMesh(null);
    node.addChild(child);
  }

  // 2–4.
  await doc.transform(
    dedup({ keepUniqueNames: true }),
    prune({ keepLeaves: true, keepAttributes: false, keepExtras: true }),
    weld(),
    textureCompress({
      encoder: sharp, targetFormat: 'webp', quality, resize: [maxTexture, maxTexture],
      slots: /^(?!normalTexture).*$/,
    }),
    textureCompress({
      encoder: sharp, targetFormat: 'webp', quality: Math.max(quality, 92), resize: [maxTexture, maxTexture],
      slots: /^normalTexture$/,
    }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );

  const glb = await io.writeBinary(doc);
  if (glb.byteLength > MAX_CONTAINER_BYTES) {
    throw new Error(`${input}: optimised GLB is ${(glb.byteLength / 1048576).toFixed(1)} MiB; the limit is 30 MiB. Lower --max-texture or split the file.`);
  }
  const bytes = writeContainer(output, glb, kind);

  // Stats for the builder's report.
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const lods = {};
  const nodes = [];
  let triangles = 0;
  for (const top of scene.listChildren()) {
    const t = subtreeTriangles(top);
    triangles += t;
    nodes.push({ name: top.getName(), triangles: t, children: top.listChildren().map((c) => c.getName()).filter(Boolean) });
  }
  for (const node of root.listNodes()) {
    const name = node.getName();
    if (/^LOD\d+$/.test(name)) {
      const parent = node.getParentNode();
      const key = parent && parent.getName() ? `${parent.getName()}/${name}` : name;
      lods[key] = subtreeTriangles(node);
    }
  }
  const textures = root.listTextures().map((t) => {
    const size = t.getSize();
    return { name: t.getName() || t.getURI(), mime: t.getMimeType(), size, bytes: t.getImage()?.byteLength ?? 0 };
  });
  return { out: output, bytes, glbBytes: glb.byteLength, triangles, lods, nodes, textures, inputBytes: statSync(input).size };
}

// True when this file is the script node was started with (also from paths with spaces or symlinks).
function isMain(url) {
  try { return url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}

if (isMain(import.meta.url)) {
  try {
    const a = parseArgs(process.argv.slice(2));
    const stats = await optimizeGlb(a.input, a.output, a);
    console.log(JSON.stringify(stats));
  } catch (e) {
    console.error(String(e?.stack || e));
    process.exit(1);
  }
}

