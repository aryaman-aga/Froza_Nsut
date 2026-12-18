import { describe, expect, it } from 'vitest';
import { Box3, Mesh, PerspectiveCamera, Quaternion, Scene, Vector3, type InstancedBufferGeometry } from 'three';
import type { AssetLoader, Collider, GameContext, Manifest, World } from '../src/core/contracts';
import { fallbackColliders, fallbackEnvironment, fallbackWorld, FALLBACK_PRESETS, emptyVehicleState } from '../src/app/fallbacks';
import { createProps, colliderFor, type PropsSystem } from '../src/world/props';

function mockAssets(manifest: Partial<Manifest>): AssetLoader {
  const m: Manifest = { version: 1, models: {}, terrainLayers: {}, roadSurfaces: {}, textures: {}, sky: {}, files: {}, catalog: {}, ...manifest };
  const fail = () => Promise.reject(new Error('not in this test'));
  return {
    manifest: m, url: (p) => p, json: fail, bytes: fail, dataImage: fail, container: fail, texture: fail, bitmap: fail,
    gltf: fail, has: (id) => id in m.models, progress: { loaded: 0, total: 0 },
  } as AssetLoader;
}

function mockCtx(manifest: Partial<Manifest>, placements: World['placements']) {
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 16 / 9, 0.25, 40000);
  const world = { ...fallbackWorld(), placements };
  const added: Collider[] = [];
  const base = fallbackColliders();
  const colliders = { ...base, add: (c: Collider) => { added.push(c); return base.add(c); }, remove: base.remove, query: base.query, get count() { return base.count; } };
  const ctx = {
    scene, camera, world, colliders, assets: mockAssets(manifest), quality: FALLBACK_PRESETS.medium,
    time: { now: 0, dt: 0, frame: 0, simTime: 0 }, focus: new Vector3(), vehicle: emptyVehicleState(), mode: 'drive',
  } as unknown as GameContext;
  ctx.env = fallbackEnvironment(ctx);
  return { ctx, added };
}

const CATALOG = {
  house_alpine_a: { size: [12, 10, 10] as [number, number, number], category: 'building' as const },
  guardrail_4m: { size: [0.4, 0.8, 4] as [number, number, number], category: 'prop' as const },
  delineator: { size: [0.12, 1.0, 0.12] as [number, number, number], category: 'prop' as const },
  bench: { size: [1.8, 0.9, 0.7] as [number, number, number], category: 'prop' as const },
  viaduct_arch_20m: { size: [9, 12, 20] as [number, number, number], category: 'bridge' as const },
};

describe('props', () => {
  it('missing model draws a placeholder', async () => {
    const { ctx } = mockCtx({ catalog: CATALOG }, {
      items: [{ asset: 'house_alpine_a', x: 10, y: 5, z: -20, rotY: 0.5, scale: 1 }],
      oriented: [{ asset: 'viaduct_arch_20m', p: [300, 60, 40], q: [0, 0, 0, 1], scale: 1 }],
    });
    const props = (await createProps(ctx)) as PropsSystem;
    ctx.camera.position.set(0, 8, 0);
    props.update!(ctx);
    const meshes: Mesh[] = [];
    ctx.scene.traverse((o) => { if ((o as Mesh).isMesh && o.name.startsWith('house_alpine_a')) meshes.push(o as Mesh); });
    const visible = meshes.filter((m) => m.visible);
    expect(visible.length).toBe(1);
    const g = visible[0].geometry as InstancedBufferGeometry;
    expect(g.instanceCount).toBe(1);
    // Catalog-sized box with the origin on the ground, at the placement.
    const box = new Box3().setFromBufferAttribute(g.attributes.position as never);
    const size = box.getSize(new Vector3());
    expect(size.x).toBeCloseTo(12, 3); expect(size.y).toBeCloseTo(10, 3); expect(size.z).toBeCloseTo(10, 3);
    expect(box.min.y).toBeCloseTo(0, 3);
    expect(props.debugInstances('house_alpine_a')[0]).toMatchObject({ x: 10, y: 5, z: -20, scale: 1 });
    // A bridge placeholder hangs below the deck (does not wall off the road).
    const bridge = props.groups.get('viaduct_arch_20m')!;
    const bb = new Box3().setFromBufferAttribute(bridge.levels[0].meshes[0].geometry.attributes.position as never);
    expect(bb.max.y).toBeLessThanOrEqual(0);
    // Unbuilt buildings still get a footprint collider.
    expect(props.colliderIds.length).toBe(1);
  });

  it('colliders registered for every placement with colliders', async () => {
    const models = {
      guardrail_4m: { file: 'models/roadkit.glb.png', node: 'guardrail_4m', category: 'prop' as const, colliders: [{ type: 'box' as const, size: [0.4, 0.8, 4] as [number, number, number], offset: [0, 0.4, 0] as [number, number, number] }] },
      delineator: { file: 'models/roadkit.glb.png', node: 'delineator', category: 'prop' as const, colliders: [{ type: 'cylinder' as const, radius: 0.06, height: 1, offset: [0, 0, 0] as [number, number, number] }] },
      bench: { file: 'models/roadkit.glb.png', node: 'bench', category: 'prop' as const },
    };
    const yawQ = (a: number) => { const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), a); return [q.x, q.y, q.z, q.w] as [number, number, number, number]; };
    const { ctx, added } = mockCtx({ catalog: CATALOG, models }, {
      items: [
        { asset: 'delineator', x: 5, y: 1, z: 5, rotY: 0, scale: 1 },
        { asset: 'delineator', x: 9, y: 1, z: 5, rotY: 0, scale: 1 },
        { asset: 'bench', x: 20, y: 0, z: 0, rotY: 0, scale: 1 },
      ],
      oriented: [
        { asset: 'guardrail_4m', p: [0, 2, 0], q: yawQ(Math.PI / 2), scale: 1 },
        { asset: 'guardrail_4m', p: [4, 2, 0], q: yawQ(Math.PI / 2), scale: 1 },
        { asset: 'guardrail_4m', p: [8, 2.2, 0], q: yawQ(Math.PI / 2), scale: 1 },
      ],
    });
    const props = (await createProps(ctx)) as PropsSystem;
    expect(added.length).toBe(5);
    expect(props.colliderIds.length).toBe(5);
    const boxes = added.filter((c) => c.kind === 'box');
    const circles = added.filter((c) => c.kind === 'circle');
    expect(boxes.length).toBe(3);
    expect(circles.length).toBe(2);
    const b = boxes[0] as Extract<Collider, { kind: 'box' }>;
    expect(b.rot).toBeCloseTo(Math.PI / 2, 5);
    expect(b.hx).toBeCloseTo(0.2, 5); expect(b.hz).toBeCloseTo(2, 5);
    expect(b.y0).toBeCloseTo(2, 5); expect(b.y1).toBeCloseTo(2.8, 5);
    const c = circles[0] as Extract<Collider, { kind: 'circle' }>;
    expect(c.r).toBeCloseTo(0.06, 5); expect(c.y0).toBeCloseTo(1, 5); expect(c.y1).toBeCloseTo(2, 5);
    // Offsets rotate with yaw: a box offset 1 m to the model's front (+Z) at heading 90° lands at +X.
    const off = colliderFor({ type: 'box', size: [1, 1, 1], offset: [0, 0.5, 1] }, 0, 0, 0, Math.PI / 2, 2) as Extract<Collider, { kind: 'box' }>;
    expect(off.x).toBeCloseTo(2, 5); expect(off.z).toBeCloseTo(0, 5);
    // Removing the system removes its colliders.
    props.dispose!();
    expect(ctx.colliders.count).toBe(0);
  });

  it('oriented placements keep their quaternion', async () => {
    const q = new Quaternion(0.1, 0.7, 0.05, 0.7).normalize();
    const { ctx } = mockCtx({ catalog: CATALOG }, {
      items: [],
      oriented: [{ asset: 'guardrail_4m', p: [12, 3.5, -7], q: [q.x, q.y, q.z, q.w], scale: 1.1 }],
    });
    const props = (await createProps(ctx)) as PropsSystem;
    ctx.camera.position.set(10, 5, -5);
    props.update!(ctx);
    const inst = props.debugInstances('guardrail_4m', 0);
    expect(inst.length).toBe(1);
    expect(inst[0].x).toBeCloseTo(12, 5); expect(inst[0].y).toBeCloseTo(3.5, 5); expect(inst[0].z).toBeCloseTo(-7, 5);
    expect(inst[0].scale).toBeCloseTo(1.1, 5);
    const got = new Quaternion(...inst[0].q);
    expect(Math.abs(got.dot(q))).toBeCloseTo(1, 5);
    // Far away: culled at quality.propDistance (small prop).
    ctx.camera.position.set(5000, 5, 0);
    props.update!(ctx);
    expect(props.debugInstances('guardrail_4m', 0).length).toBe(0);
  });
});
