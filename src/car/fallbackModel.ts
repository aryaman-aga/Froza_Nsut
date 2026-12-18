/**
 * Procedural stand-in for the Ravelle GT, used while public/data/models/ravelle_gt.glb.png is missing or fails
 * to load. It has the same node names, pivots and materials as the real model (architecture §6 "Car GLB
 * node names"; plan Task 5), so the car runtime binds to it exactly as it binds to the GLB.
 * Owner: Task 11.
 */
import {
  BoxGeometry, CylinderGeometry, ExtrudeGeometry, Group, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Object3D,
  PlaneGeometry, Shape, TorusGeometry, type BufferGeometry, type Material,
} from 'three';
import type { CarSpec } from '../core/contracts';

const WHEELS = ['FL', 'FR', 'RL', 'RR'] as const;

function mat(name: string, p: ConstructorParameters<typeof MeshStandardMaterial>[0]): MeshStandardMaterial {
  const m = new MeshStandardMaterial(p);
  m.name = name;
  return m;
}

function makeMaterials() {
  const paint = new MeshPhysicalMaterial({ name: 'Paint', color: 0x9da1a6, metalness: 0.6, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.03 });
  return {
    Paint: paint as Material,
    Glass: mat('Glass', { color: 0x0a0e10, roughness: 0.02, metalness: 0, transparent: true, opacity: 0.35, depthWrite: false }),
    Lens: mat('Lens', { color: 0xffffff, roughness: 0.02, metalness: 0, transparent: true, opacity: 0.18, depthWrite: false }),
    Chrome: mat('Chrome', { color: 0xdedede, roughness: 0.1, metalness: 1 }),
    Trim_Black: mat('Trim_Black', { color: 0x0b0b0c, roughness: 0.45, metalness: 0.1 }),
    Rubber: mat('Rubber', { color: 0x121212, roughness: 0.9, metalness: 0 }),
    Rim: mat('Rim', { color: 0xb5b9be, roughness: 0.28, metalness: 1 }),
    Disc: mat('Disc', { color: 0x76797c, roughness: 0.42, metalness: 1 }),
    Caliper: mat('Caliper', { color: 0x8f1717, roughness: 0.38, metalness: 0.1 }),
    HeadlightEmissive: mat('HeadlightEmissive', { color: 0x202020, emissive: 0xfff6ec, emissiveIntensity: 4, roughness: 0.2 }),
    TaillightEmissive: mat('TaillightEmissive', { color: 0x200404, emissive: 0xff1a0d, emissiveIntensity: 1, roughness: 0.25 }),
    BrakeEmissive: mat('BrakeEmissive', { color: 0x200404, emissive: 0xff140a, emissiveIntensity: 0, roughness: 0.25 }),
    ReverseEmissive: mat('ReverseEmissive', { color: 0x202020, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.25 }),
    Interior_Leather: mat('Interior_Leather', { color: 0x2b2522, roughness: 0.62, metalness: 0 }),
    Interior_Alcantara: mat('Interior_Alcantara', { color: 0x1b1b1d, roughness: 0.95, metalness: 0 }),
    Interior_Carbon: mat('Interior_Carbon', { color: 0x101113, roughness: 0.3, metalness: 0.25 }),
    Interior_Plastic: mat('Interior_Plastic', { color: 0x151516, roughness: 0.72, metalness: 0 }),
    GaugeScreen: mat('GaugeScreen', { color: 0x000000, emissive: 0xffffff, emissiveIntensity: 1, roughness: 0.15 }),
  };
}

type Mats = ReturnType<typeof makeMaterials>;

/** Extrude a side profile (z, y pairs) across the car's width, centred on x = 0. */
function extrudeProfile(points: [number, number][], width: number, arches: { cz: number; r: number; y0: number }[], bevel = 0.035): BufferGeometry {
  const s = new Shape();
  // Bottom edge first (rear -> front) with wheel arches, then the given outline (front -> rear over the top).
  const bottomY = points[0][1];
  s.moveTo(points[0][0], points[0][1]);
  for (const a of arches) {
    const dz = Math.sqrt(Math.max(0, a.r * a.r - (a.y0 - bottomY) ** 2));
    s.lineTo(a.cz - dz, bottomY);
    const a0 = Math.atan2(bottomY - a.y0, -dz), a1 = Math.atan2(bottomY - a.y0, dz);
    s.absarc(a.cz, a.y0, a.r, a0 < 0 ? a0 + Math.PI * 2 : a0, a1, true);
  }
  for (let i = 1; i < points.length; i++) s.lineTo(points[i][0], points[i][1]);
  s.closePath();
  const g = new ExtrudeGeometry(s, { depth: width - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 24, steps: 1 });
  g.rotateY(-Math.PI / 2);
  g.computeBoundingBox();
  const bb = g.boundingBox!;
  g.translate(-(bb.min.x + bb.max.x) / 2, 0, 0);
  g.computeVertexNormals();
  return g;
}

function mesh(geo: BufferGeometry, m: Material, name = ''): Mesh {
  const o = new Mesh(geo, m);
  o.name = name;
  return o;
}

function node(name: string, x = 0, y = 0, z = 0): Object3D {
  const o = new Object3D();
  o.name = name;
  o.position.set(x, y, z);
  return o;
}

export function buildFallbackCar(spec: CarSpec): Group {
  const M: Mats = makeMaterials();
  const root = new Group();
  root.name = 'ravelle_gt(fallback)';

  // Body: lower shell to the beltline with wheel arches, narrower greenhouse, roof panel.
  const body = node('Body');
  const front = spec.wheelPositions[0][2], rear = spec.wheelPositions[2][2];
  const archR = spec.wheelRadius + 0.05;
  const lower: [number, number][] = [
    [-2.2, 0.24], [2.2, 0.22], [2.272, 0.42], [2.262, 0.6], [2.1, 0.74], [1.5, 0.86], [0.75, 0.95],
    [-1.6, 0.94], [-2.15, 0.88], [-2.268, 0.74], [-2.275, 0.46],
  ];
  // The bottom edge runs rear -> front; extrudeProfile inserts the arches between points[0] and points[1].
  const shell = extrudeProfile(lower, 1.95, [{ cz: rear, r: archR, y0: spec.wheelRadius }, { cz: front, r: archR, y0: spec.wheelRadius }]);
  body.add(mesh(shell, M.Paint));
  const roof = extrudeProfile([[-0.92, 1.15], [0.12, 1.17], [0.15, 1.222], [-0.4, 1.25], [-0.95, 1.2]], 1.3, [], 0.02);
  body.add(mesh(roof, M.Paint));
  const grille = mesh(new BoxGeometry(1.1, 0.16, 0.05), M.Trim_Black);
  grille.position.set(0, 0.42, 2.255);
  const diffuser = mesh(new BoxGeometry(1.5, 0.12, 0.06), M.Trim_Black);
  diffuser.position.set(0, 0.32, -2.26);
  const under = mesh(new BoxGeometry(1.7, 0.03, 3.9), M.Trim_Black);
  under.position.set(0, 0.235, 0);
  for (const sx of [1, -1]) {
    const tip = mesh(new CylinderGeometry(0.045, 0.045, 0.08, 16).rotateX(Math.PI / 2), M.Chrome);
    tip.position.set(sx * 0.45, 0.3, -2.27);
    const mirror = mesh(new BoxGeometry(0.16, 0.09, 0.12), M.Paint, 'Mirror');
    mirror.position.set(sx * 0.98, 1.0, 0.62);
    body.add(tip, mirror);
  }
  body.add(grille, diffuser, under);
  root.add(body);

  // Glass: the greenhouse between the beltline and the roof.
  const glass = node('Glass');
  glass.add(mesh(extrudeProfile([[-1.55, 0.945], [0.72, 0.958], [0.15, 1.2], [-0.4, 1.235], [-0.98, 1.19]], 1.42, [], 0.03), M.Glass));
  root.add(glass);

  // Interior: seats, dashboard, console, door cards.
  const interior = node('Interior');
  for (const sx of [0.37, -0.37]) {
    const cushion = mesh(new BoxGeometry(0.5, 0.12, 0.5), M.Interior_Leather);
    cushion.position.set(sx, 0.42, -0.42);
    const back = mesh(new BoxGeometry(0.5, 0.62, 0.12), M.Interior_Leather);
    back.position.set(sx, 0.75, -0.72);
    back.rotation.x = -0.22;
    const insert = mesh(new BoxGeometry(0.3, 0.45, 0.02), M.Interior_Alcantara);
    insert.position.set(sx, 0.77, -0.65);
    insert.rotation.x = -0.22;
    interior.add(cushion, back, insert);
  }
  const dash = mesh(new BoxGeometry(1.5, 0.22, 0.42), M.Interior_Plastic);
  dash.position.set(0, 0.86, 0.62);
  const dashTop = mesh(new BoxGeometry(1.5, 0.03, 0.4), M.Interior_Alcantara);
  dashTop.position.set(0, 0.985, 0.6);
  const binnacle = mesh(new BoxGeometry(0.34, 0.1, 0.16), M.Interior_Carbon);
  binnacle.position.set(0.37, 1.04, 0.49);
  const console = mesh(new BoxGeometry(0.22, 0.3, 1.1), M.Interior_Carbon);
  console.position.set(0, 0.5, -0.05);
  interior.add(dash, dashTop, binnacle, console);
  for (const sx of [0.72, -0.72]) {
    const door = mesh(new BoxGeometry(0.05, 0.42, 1.3), M.Interior_Plastic);
    door.position.set(sx, 0.72, -0.15);
    interior.add(door);
  }
  for (const [px, pz] of [[0.28, 1.05], [0.38, 1.05], [0.48, 1.05]]) {
    const pedal = mesh(new BoxGeometry(0.06, 0.1, 0.02), M.Chrome);
    pedal.position.set(px, 0.38, pz);
    interior.add(pedal);
  }
  root.add(interior);

  // Gauge screen: 2:1, facing the driver, tilted back; UVs v = 0 at the top (glTF convention).
  const gauge = node('GaugeScreen');
  const gg = new PlaneGeometry(0.24, 0.12);
  const uv = gg.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
  gg.rotateY(Math.PI);
  gg.rotateX(0.28);
  gg.translate(0.37, 0.985, 0.44);
  gauge.add(mesh(gg, M.GaugeScreen));
  root.add(gauge);

  // Steering wheel: hub on the column; local +Z forward along the column, tilted down 22°.
  const sw = node('SteeringWheel', 0.37, 0.93, 0.2);
  sw.rotation.x = 0.38;
  const rim = mesh(new TorusGeometry(0.18, 0.017, 10, 40), M.Interior_Leather);
  const spoke = mesh(new BoxGeometry(0.31, 0.035, 0.02), M.Interior_Carbon);
  const spokeDown = mesh(new BoxGeometry(0.035, 0.16, 0.02), M.Interior_Carbon);
  spokeDown.position.set(0, -0.09, 0);
  const marker = mesh(new BoxGeometry(0.02, 0.035, 0.036), M.Caliper);
  marker.position.set(0, 0.18, 0);
  const hub = mesh(new CylinderGeometry(0.05, 0.05, 0.05, 20).rotateX(Math.PI / 2), M.Interior_Carbon);
  sw.add(rim, spoke, spokeDown, marker, hub);
  root.add(sw);

  // Wheels: pivots at the wheel centres with the car's axes; spin pivots with tyre, rim, spokes, disc.
  WHEELS.forEach((w, i) => {
    const [x, y, z] = spec.wheelPositions[i];
    const out = Math.sign(x) || 1; // outward along X
    const pivot = node(`Wheel_${w}`, x, y, z);
    const spin = node(`Wheel_${w}_Spin`);
    const r = spec.wheelRadius;
    const tyre = mesh(new CylinderGeometry(r, r, 0.255, 40, 1).rotateZ(Math.PI / 2), M.Rubber);
    const rimBarrel = mesh(new CylinderGeometry(r * 0.68, r * 0.68, 0.215, 32, 1, true).rotateZ(Math.PI / 2), M.Rim);
    const face = mesh(new CylinderGeometry(0.05, 0.05, 0.03, 16).rotateZ(Math.PI / 2), M.Rim);
    face.position.x = out * 0.1;
    spin.add(tyre, rimBarrel, face);
    for (let k = 0; k < 5; k++) {
      const s = mesh(new BoxGeometry(0.03, r * 0.66, 0.045), M.Rim);
      s.geometry.translate(0, r * 0.33, 0);
      s.position.x = out * 0.1;
      s.rotation.x = (k / 5) * Math.PI * 2;
      spin.add(s);
    }
    const disc = mesh(new CylinderGeometry(r * 0.55, r * 0.55, 0.028, 32).rotateZ(Math.PI / 2), M.Disc);
    disc.position.x = out * 0.03;
    spin.add(disc);
    pivot.add(spin);
    const cal = node(`Caliper_${w}`);
    const cb = mesh(new BoxGeometry(0.07, 0.12, 0.1), M.Caliper);
    cb.position.set(out * 0.03, r * 0.42, -r * 0.32);
    cal.add(cb);
    pivot.add(cal);
    root.add(pivot);
  });

  // Lights.
  const head = node('Headlights');
  const tail = node('Taillights');
  const brake = node('BrakeLights');
  const rev = node('ReverseLights');
  for (const sx of [1, -1]) {
    const h = mesh(new BoxGeometry(0.34, 0.045, 0.06), M.HeadlightEmissive);
    h.position.set(sx * 0.6, 0.715, 2.13);
    h.rotation.x = 0.2;
    head.add(h);
    const b = mesh(new BoxGeometry(0.2, 0.06, 0.03), M.BrakeEmissive);
    b.position.set(sx * 0.62, 0.77, -2.262);
    brake.add(b);
    const r = mesh(new BoxGeometry(0.1, 0.04, 0.03), M.ReverseEmissive);
    r.position.set(sx * 0.35, 0.5, -2.27);
    rev.add(r);
  }
  const bar = mesh(new BoxGeometry(1.62, 0.035, 0.03), M.TaillightEmissive);
  bar.position.set(0, 0.835, -2.252);
  tail.add(bar);
  root.add(head, tail, brake, rev);

  // Camera sockets.
  root.add(node('CAM_Cockpit', 0.37, 1.06, -0.3), node('CAM_Hood', 0, 1.12, 0.55), node('CAM_Bumper', 0, 0.45, 2.3));

  root.traverse((o) => {
    const m = o as Mesh;
    if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; }
  });
  return root;
}
