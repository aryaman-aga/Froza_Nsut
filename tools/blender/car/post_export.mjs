#!/usr/bin/env node
// Post-export fix-ups for the car GLB, run before tools/assets/optimize_glb.mjs.
//
//   node tools/blender/car/post_export.mjs <in.glb> <out.glb>
//
// * Glass and Lens: alphaMode BLEND, no transmission/volume extensions (plan Task 5).
// * Paint: clearcoat 1.0 / clearcoat roughness 0.03 (KHR_materials_clearcoat), metallic 0.6, roughness 0.35.
// * Materials that ended up with KHR_materials_specular at the default value lose the extension.
// Prints one JSON line with the material list.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsClearcoat } from '@gltf-transform/extensions';

const [, , input, output] = process.argv;
if (!input || !output) {
  console.error('usage: post_export.mjs <in.glb> <out.glb>');
  process.exit(2);
}
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(input);
const root = doc.getRoot();
const summary = [];
for (const m of root.listMaterials()) {
  const name = m.getName();
  if (name === 'Glass' || name === 'Lens') {
    m.setAlphaMode('BLEND');
    m.setDoubleSided(false);
    for (const ext of ['KHR_materials_transmission', 'KHR_materials_volume']) {
      if (m.getExtension(ext)) m.setExtension(ext, null);
    }
  }
  if (name === 'Paint') {
    let cc = m.getExtension('KHR_materials_clearcoat');
    if (!cc) {
      const ext = doc.createExtension(KHRMaterialsClearcoat);
      cc = ext.createClearcoat();
      m.setExtension('KHR_materials_clearcoat', cc);
    }
    cc.setClearcoatFactor(1.0).setClearcoatRoughnessFactor(0.03);
  }
  const spec = m.getExtension('KHR_materials_specular');
  if (spec && Math.abs(spec.getSpecularFactor() - 1) < 1e-3 && !spec.getSpecularTexture() && !spec.getSpecularColorTexture()) {
    const c = spec.getSpecularColorFactor();
    if (c.every((v) => Math.abs(v - 1) < 1e-3)) m.setExtension('KHR_materials_specular', null);
  }
  summary.push({ name, alpha: m.getAlphaMode(), ext: m.listExtensions().map((e) => e.extensionName) });
}
// Drop extensions no material uses any more.
for (const ext of doc.getRoot().listExtensionsUsed()) {
  if (!ext.extensionName.startsWith('KHR_materials_')) continue;
  const used = root.listMaterials().some((m) => m.getExtension(ext.extensionName));
  if (!used) ext.dispose();
}
await io.write(output, doc);
console.log(JSON.stringify({ materials: summary.length, list: summary.map((s) => `${s.name}:${s.alpha}${s.ext.length ? '+' + s.ext.map((e) => e.replace('KHR_materials_', '')).join(',') : ''}`) }));
