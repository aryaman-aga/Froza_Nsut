/**
 * Water system: lake surfaces at each lake's level over its bounds (+ margin) and river ribbons, with a planar
 * reflection rendered in prerender() at quality.waterReflectionScale of the render resolution (skipped when no
 * lake is in view or the camera is under water; scale 0 → sky/IBL reflection only). Owner: Task 8.
 */
import {
  BufferAttribute, BufferGeometry, Color, DataTexture, Frustum, HalfFloatType, LinearFilter,
  LinearMipmapLinearFilter, Matrix4, Mesh, NoColorSpace, PerspectiveCamera, Plane, PlaneGeometry, RGBAFormat,
  RepeatWrapping, Sphere, UnsignedByteType, Vector2, Vector3, Vector4, WebGLRenderTarget, type Texture, Box3,
  FloatType, RedFormat, NearestFilter,
} from 'three';
import type { GameContext, GameSystem } from '../core/contracts';
import { TEST_MODE } from '../core/config';
import { getNoiseTexture, getRenderWorld } from './terrain';
import { createWaterMaterial, type WaterUniforms } from './waterMaterial';

const warned = new Set<string>();
function warnOnce(key: string, ...msg: unknown[]) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(...msg);
}

/** Tileable procedural wave normal map (OpenGL convention), used if textures.water_normal_a/b are missing. */
export function makeWaterNormal(seed: number, scale: number): DataTexture {
  const N = 256;
  const h = new Float32Array(N * N);
  // Sum of periodic directional waves with random phases (a crude spectrum).
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const waves: [number, number, number, number][] = [];
  for (let k = 0; k < 24; k++) {
    const kx = Math.round((rnd() * 2 - 1) * 6 * scale) || 1, ky = Math.round((rnd() * 2 - 1) * 6 * scale);
    const amp = 1 / Math.pow(Math.hypot(kx, ky), 1.6);
    waves.push([kx, ky, amp, rnd() * Math.PI * 2]);
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let v = 0;
    for (const [kx, ky, a, ph] of waves) v += a * Math.sin(((kx * x + ky * y) / N) * Math.PI * 2 + ph);
    h[y * N + x] = v;
  }
  const d = new Uint8Array(N * N * 4);
  const k = 40;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = (h[y * N + ((x + 1) % N)] - h[y * N + ((x + N - 1) % N)]) * 0.5;
    const dy = (h[((y + 1) % N) * N + x] - h[((y + N - 1) % N) * N + x]) * 0.5;
    let nx = -dx * k, ny = dy * k, nz = 1;
    const l = Math.hypot(nx, ny, nz);
    nx /= l; ny /= l; nz /= l;
    const o = (y * N + x) * 4;
    d[o] = Math.round((nx * 0.5 + 0.5) * 255); d[o + 1] = Math.round((ny * 0.5 + 0.5) * 255); d[o + 2] = Math.round((nz * 0.5 + 0.5) * 255); d[o + 3] = 255;
  }
  const t = new DataTexture(d, N, N, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

async function loadNormal(ctx: GameContext, id: string, seed: number, scale: number): Promise<Texture> {
  const path = ctx.assets.manifest.textures?.[id];
  if (path) {
    try { return await ctx.assets.texture(path, { srgb: false, repeat: true }); } catch (e) { warnOnce(id, `[water] ${path} failed`, e); }
  } else warnOnce(id, `[water] textures.${id} not built yet; procedural waves`);
  return makeWaterNormal(seed, scale);
}

export async function createWater(ctx: GameContext): Promise<GameSystem> {
  const rw = await getRenderWorld(ctx);
  const meta = rw.meta;
  const lakes = (meta.lakes ?? []).filter((l) => Array.isArray(l.bounds) && l.bounds.length === 4);
  const rivers = (meta.rivers ?? []).filter((r) => Array.isArray(r.points) && r.points.length >= 2);
  if (!lakes.length && !rivers.length) {
    warnOnce('none', '[water] no lakes or rivers in the world data');
    return { name: 'water(empty)' };
  }

  // Height texture (shared with the terrain if it exists).
  let heightTex: Texture, heightInfo: Vector4;
  const ht = ctx.scene.userData.heightTexture as { texture: Texture; min: number; size: number; res: number } | undefined;
  if (ht?.texture) {
    heightTex = ht.texture;
    heightInfo = new Vector4(ht.min, ht.size, ht.res, 1 / ht.res);
  } else {
    const res = rw.res > 2 ? rw.res : 2;
    const t = new DataTexture(rw.res > 2 ? rw.heights : new Float32Array(4).fill(-50), res, res, RedFormat, FloatType);
    t.minFilter = t.magFilter = NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    heightTex = t;
    heightInfo = new Vector4(rw.min, rw.size, res, 1 / res);
  }
  const [nA, nB, noise] = await Promise.all([
    loadNormal(ctx, 'water_normal_a', 11, 1), loadNormal(ctx, 'water_normal_b', 23, 2), getNoiseTexture(ctx),
  ]);

  const rt = new WebGLRenderTarget(4, 4, { type: HalfFloatType, depthBuffer: true });
  rt.texture.generateMipmaps = false;
  rt.texture.minFilter = LinearFilter;
  rt.texture.magFilter = LinearFilter;
  rt.texture.name = 'water-reflection';
  const baseUniforms = (): WaterUniforms => ({
    tTerrainHeight: { value: heightTex },
    uTerrainHeightInfo: { value: heightInfo },
    tWaterNormalA: { value: nA },
    tWaterNormalB: { value: nB },
    tWaterNoise: { value: noise },
    tReflection: { value: rt.texture },
    uReflMatrix: { value: new Matrix4() },
    uWaterParams: { value: new Vector4(0, 0, 0.22, 0.55) },
    uWaterScatter: { value: new Color(0.018, 0.062, 0.058) },
    uWaterCam: { value: new Vector4() },
  });
  const lakeU = baseUniforms();
  const riverU = baseUniforms();
  riverU.uWaterParams.value.set(0, 0, 0.35, 0.7);
  riverU.uWaterScatter.value.setRGB(0.03, 0.075, 0.06);
  const lakeMat = createWaterMaterial(lakeU, false);
  const riverMat = createWaterMaterial(riverU, true);
  ctx.env.patchMaterial(lakeMat);
  ctx.env.patchMaterial(riverMat);

  const meshes: Mesh[] = [];
  const lakeBoxes: { box: Box3; level: number }[] = [];
  for (const lake of lakes) {
    const m = 60;
    const [x0, z0, x1, z1] = lake.bounds;
    const w = x1 - x0 + 2 * m, d = z1 - z0 + 2 * m;
    const g = new PlaneGeometry(w, d, Math.max(1, Math.ceil(w / 80)), Math.max(1, Math.ceil(d / 80)));
    g.rotateX(-Math.PI / 2);
    g.translate((x0 + x1) / 2, lake.level, (z0 + z1) / 2);
    // Dummy flow attributes (unused by the lake variant, but keep the attribute layout valid).
    const vc = g.attributes.position.count;
    g.setAttribute('aFlow', new BufferAttribute(new Float32Array(vc * 4), 4));
    g.setAttribute('aFlowDir', new BufferAttribute(new Float32Array(vc * 3), 3));
    g.computeBoundingSphere();
    const mesh = new Mesh(g, lakeMat);
    mesh.name = `lake-${lake.name}`;
    mesh.renderOrder = 20;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    meshes.push(mesh);
    lakeBoxes.push({ box: new Box3(new Vector3(x0 - m, lake.level - 1, z0 - m), new Vector3(x1 + m, lake.level + 1, z1 + m)), level: lake.level });
  }
  for (const river of rivers) {
    const P = river.points;
    const n = P.length;
    const cols = 3;
    const pos = new Float32Array(n * cols * 3), nor = new Float32Array(n * cols * 3);
    const flow = new Float32Array(n * cols * 4), fdir = new Float32Array(n * cols * 3);
    let s = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][2] - P[i - 1][2]);
      const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)];
      let tx = b[0] - a[0], tz = b[2] - a[2];
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl; tz /= tl;
      const rx = -tz, rz = tx;
      const ds = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
      const grade = (b[1] - a[1]) / ds;
      const dir = grade <= 0 ? 1 : -1; // flow runs downhill
      const speed = dir * Math.min(4, 0.5 + 30 * Math.abs(grade));
      const white = Math.min(1, Math.max(0, (Math.abs(grade) - 0.02) / 0.08));
      const half = (P[i][3] ?? 8) * 0.5 * 1.3 + 1;
      for (let c = 0; c < cols; c++) {
        const u = (c - 1) * half;
        const v = (i * cols + c);
        pos[v * 3] = P[i][0] + rx * u; pos[v * 3 + 1] = P[i][1]; pos[v * 3 + 2] = P[i][2] + rz * u;
        nor[v * 3 + 1] = 1;
        flow[v * 4] = u; flow[v * 4 + 1] = s; flow[v * 4 + 2] = speed; flow[v * 4 + 3] = white;
        fdir[v * 3] = tx; fdir[v * 3 + 2] = tz;
      }
    }
    const idx: number[] = [];
    for (let i = 0; i + 1 < n; i++) for (let c = 0; c + 1 < cols; c++) {
      const a = i * cols + c, b = a + 1, c2 = a + cols, d = c2 + 1;
      idx.push(a, b, c2, b, d, c2);
    }
    // Winding: R × F is +Y only if R is to the right of F; our R = (−tz, tx) is the right vector, so
    // (b − a) = +R, (c2 − a) = +F gives (R × F).y = rz·fx − rx·fz = tx² + tz² > 0: counter-clockwise from above.
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('normal', new BufferAttribute(nor, 3));
    g.setAttribute('aFlow', new BufferAttribute(flow, 4));
    g.setAttribute('aFlowDir', new BufferAttribute(fdir, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    const mesh = new Mesh(g, riverMat);
    mesh.name = `river-${river.name}`;
    mesh.renderOrder = 19;
    mesh.receiveShadow = true;
    meshes.push(mesh);
  }
  for (const m of meshes) { m.matrixAutoUpdate = false; m.updateMatrixWorld(true); ctx.scene.add(m); }

  // Planar reflection camera (three's Reflector math: reflected pose + oblique near plane).
  const vcam = new PerspectiveCamera();
  const frustum = new Frustum();
  const projScreen = new Matrix4();
  const size = new Vector2();
  const clipPlane = new Vector4();
  const q = new Vector4();
  const plane = new Plane();
  const camPos = new Vector3(), lookAt = new Vector3(), target = new Vector3(), rot = new Matrix4();
  const normal = new Vector3(0, 1, 0);
  const clearColor = new Color();
  let reflScale = ctx.quality.waterReflectionScale;

  const sys: GameSystem & { stats(): Record<string, number> } = {
    name: 'water',
    update(c: GameContext) {
      const t = c.time.now;
      lakeU.uWaterParams.value.x = t;
      riverU.uWaterParams.value.x = t;
      const p = c.camera.position;
      lakeU.uWaterCam.value.set(p.x, p.y, p.z, 0);
      riverU.uWaterCam.value.set(p.x, p.y, p.z, 0);
    },
    prerender(c: GameContext) {
      lakeU.uWaterParams.value.y = 0;
      if (reflScale <= 0 || !lakeBoxes.length) return;
      const cam = c.camera;
      projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projScreen);
      let level = NaN;
      for (const lb of lakeBoxes) if (cam.position.y > lb.level + 0.05 && frustum.intersectsBox(lb.box)) { level = lb.level; break; }
      if (Number.isNaN(level)) return;
      const r = c.renderer;
      r.getDrawingBufferSize(size);
      const w = Math.max(16, Math.round((size.x * reflScale) / 8) * 8), h = Math.max(16, Math.round((size.y * reflScale) / 8) * 8);
      if (rt.width !== w || rt.height !== h) rt.setSize(w, h);

      // Reflected camera pose.
      camPos.setFromMatrixPosition(cam.matrixWorld);
      rot.extractRotation(cam.matrixWorld);
      lookAt.set(0, 0, -1).applyMatrix4(rot).add(camPos);
      vcam.position.set(camPos.x, 2 * level - camPos.y, camPos.z);
      target.set(lookAt.x, 2 * level - lookAt.y, lookAt.z);
      vcam.up.set(0, 1, 0).applyMatrix4(rot);
      vcam.up.y = -vcam.up.y;
      vcam.lookAt(target);
      vcam.near = cam.near;
      vcam.far = cam.far;
      const pc = cam as PerspectiveCamera;
      if (pc.isPerspectiveCamera) { vcam.fov = pc.fov; vcam.aspect = pc.aspect; vcam.zoom = pc.zoom; }
      // With a reversed depth buffer three flags each camera once and rebuilds its projection from fov/near/far,
      // which would wipe the copied matrix and the oblique clip below. Match the flag first.
      const rev = (cam as unknown as { reversedDepth?: boolean }).reversedDepth === true;
      (vcam as unknown as { _reversedDepth: boolean })._reversedDepth = rev;
      vcam.updateMatrixWorld();
      vcam.projectionMatrix.copy(cam.projectionMatrix);
      // Texture matrix (before the oblique clip: only the z row changes).
      lakeU.uReflMatrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
        .multiply(vcam.projectionMatrix).multiply(vcam.matrixWorldInverse);
      // Oblique near plane = water plane (Lengyel), so nothing below the surface is reflected.
      plane.setFromNormalAndCoplanarPoint(normal, target.set(0, level, 0)).applyMatrix4(vcam.matrixWorldInverse);
      clipPlane.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
      const pm = vcam.projectionMatrix.elements;
      if (rev) {
        // Reversed depth (z_ndc 1 at near, 0 at far): near plane is w − z_clip = 0. Row 3 becomes row4 − a·C, with a
        // chosen so the far plane still passes through the far frustum corner opposite the clip plane.
        vcam.projectionMatrixInverse.copy(vcam.projectionMatrix).invert();
        q.set(Math.sign(clipPlane.x), Math.sign(clipPlane.y), 0, 1).applyMatrix4(vcam.projectionMatrixInverse);
        const a = -q.z / clipPlane.dot(q);
        pm[2] = -a * clipPlane.x; pm[6] = -a * clipPlane.y; pm[10] = -1 - a * clipPlane.z; pm[14] = -a * clipPlane.w;
      } else {
        q.x = (Math.sign(clipPlane.x) + pm[8]) / pm[0];
        q.y = (Math.sign(clipPlane.y) + pm[9]) / pm[5];
        q.z = -1;
        q.w = (1 + pm[10]) / pm[14];
        clipPlane.multiplyScalar(2 / clipPlane.dot(q));
        pm[2] = clipPlane.x; pm[6] = clipPlane.y; pm[10] = clipPlane.z + 1 - 0.003; pm[14] = clipPlane.w;
      }
      vcam.projectionMatrixInverse.copy(vcam.projectionMatrix).invert();
      vcam.layers.mask = cam.layers.mask;

      // Render the scene (no shadow map updates, water hidden) into the reflection target.
      const prevRT = r.getRenderTarget();
      const prevAuto = r.shadowMap.autoUpdate, prevNeeds = r.shadowMap.needsUpdate;
      const prevAlpha = r.getClearAlpha();
      r.getClearColor(clearColor);
      r.shadowMap.autoUpdate = false;
      r.shadowMap.needsUpdate = false;
      for (const m of meshes) m.visible = false;
      r.setRenderTarget(rt);
      r.setClearColor(0x000000, 0);
      r.clear(true, true, false);
      r.render(c.scene, vcam);
      for (const m of meshes) m.visible = true;
      r.setRenderTarget(prevRT);
      r.setClearColor(clearColor, prevAlpha);
      r.shadowMap.autoUpdate = prevAuto;
      r.shadowMap.needsUpdate = prevNeeds;
      lakeU.uWaterParams.value.y = 1;
    },
    applySettings(c: GameContext) {
      reflScale = c.quality.waterReflectionScale;
      if (reflScale <= 0) rt.setSize(4, 4);
    },
    stats() {
      return { meshes: meshes.length, reflection: lakeU.uWaterParams.value.y, rtWidth: rt.width, rtHeight: rt.height };
    },
    dispose() {
      for (const m of meshes) { ctx.scene.remove(m); m.geometry.dispose(); }
      lakeMat.dispose(); riverMat.dispose(); rt.dispose();
    },
  };
  void Sphere;
  if (TEST_MODE) (window as unknown as { __tarnwald?: Record<string, unknown> }).__tarnwald!.water = sys;
  return sys;
}
