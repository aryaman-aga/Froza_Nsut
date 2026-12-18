#!/usr/bin/env node
// Blender object names are unique, so the kit's LOD nodes are exported as "<id>__LOD0".
// Rename them to plain "LOD0"/"LOD1" (the contract: each kit root `<id>` has children LOD0, LOD1).
//   node tools/blender/architecture/fix_names.mjs <in.glb> <out.glb>
import { NodeIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

const [input, output] = process.argv.slice(2);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(input);
doc.setLogger(new Logger(Logger.Verbosity.ERROR));
let n = 0;
for (const node of doc.getRoot().listNodes()) {
  const m = /^(.+)__(LOD\d+)$/.exec(node.getName());
  if (m) { node.setName(m[2]); n++; }
  else if (/__LOD\d+_mesh$/.test(node.getName())) node.setName('');
}
await io.write(output, doc);
console.log(JSON.stringify({ renamed: n }));
