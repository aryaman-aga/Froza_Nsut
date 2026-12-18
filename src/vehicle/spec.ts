/**
 * The Ravelle GT: contract-level spec (CarSpec) plus the physical parameters the simulation uses.
 * Owner: Task 10. Dimensions from Task 5 (model space: +Z forward, +X = the car's left, origin on the ground
 * midway between the axles).
 */
import type { CarSpec } from '../core/contracts';

export const RAVELLE_GT: CarSpec = {
  name: 'Ravelle GT',
  mass: 1550,
  wheelbase: 2.62,
  trackFront: 1.65,
  trackRear: 1.62,
  cgHeight: 0.46,
  wheelRadius: 0.345,
  // FL, FR, RL, RR (left = +X)
  wheelPositions: [[0.825, 0.345, 1.31], [-0.825, 0.345, 1.31], [0.81, 0.345, -1.31], [-0.81, 0.345, -1.31]],
  maxSteer: 0.6,
  redline: 7400,
  idleRpm: 850,
  gears: [3.40, 2.36, 1.75, 1.36, 1.09, 0.89, 0.74],
  reverseRatio: 3.2,
  finalDrive: 3.36,
};

/** Everything the simulation needs beyond CarSpec. Units: SI (N, m, kg, s, rad, N·m). */
export interface VehicleParams {
  /** Static weight fraction on the front axle. */
  frontWeight: number;
  /** Principal moments of inertia about the body's x (pitch), y (yaw) and z (roll) axes (kg·m²). */
  inertia: [number, number, number];
  /** Collision footprint (model space): half width/length, and the body's vertical span above the origin. */
  body: { halfWidth: number; halfLength: number; bottom: number; top: number };
  suspension: {
    restLength: number;   // hardpoint-to-wheel-centre length at static ride height
    travel: number;       // ± travel around rest (m)
    spring: [number, number];      // front, rear wheel rates (N/m)
    bump: [number, number];        // damping in compression (N·s/m)
    rebound: [number, number];     // damping in extension (N·s/m)
    antiRoll: [number, number];    // anti-roll bar rates (N/m of left-right compression difference)
    stopRate: number;              // bump-stop stiffness (N/m) and damping (N·s/m)
    stopDamp: number;
  };
  wheelInertia: [number, number];  // front, rear (kg·m²), wheel + tyre + disc (+ half-shaft at the rear)
  tyre: {
    muLong: number;       // peak longitudinal / lateral grip relative to the surface μ
    muLat: number;
    kappaPeak: number;    // slip ratio at the longitudinal peak (sealed / loose)
    kappaPeakLoose: number;
    alphaPeak: number;    // slip angle at the lateral peak (rad, sealed / loose)
    alphaPeakLoose: number;
    shapeLong: number;    // Magic Formula C (sealed / loose)
    shapeLat: number;
    shapeLongLoose: number;
    shapeLatLoose: number;
    loadSensitivity: number; // fractional grip loss per unit of (Fz / fz0 - 1)
    fz0: number;          // nominal load (N)
    relaxation: number;   // lateral relaxation length (m)
    vFloorLong: number;   // slip-velocity floors (m/s): keep the tyre stiff but stable at walking pace
    vFloorLat: number;
  };
  engine: {
    rpm: number[];        // full-load torque curve
    torque: number[];
    inertia: number;      // crank + flywheel (kg·m²)
    frictionBase: number; // closed-throttle drag torque = base + perRpm · rpm (N·m)
    frictionPerRpm: number;
    responseTime: number; // throttle-to-torque lag (s)
  };
  drivetrain: {
    /** Fraction of drive torque to the front axle: 0 = rear-wheel drive, 1 = front, between = all-wheel. */
    driveFront: number;
    efficiency: number;
    shiftTime: number;
    reverseRpmLimit: number;
    lsdPreload: number;   // N·m
    lsdPower: number;     // locking fraction of axle torque on power / coast
    lsdCoast: number;
    clutchTorque: number; // launch clutch capacity when fully engaged (N·m)
    clutchEngage: [number, number]; // rpm where the launch clutch starts / finishes engaging
  };
  brakes: {
    front: number;        // max brake torque per wheel (N·m): 65/35 front bias
    rear: number;
    handbrake: number;    // per rear wheel
    riseTime: number;     // pedal-to-full-pressure time (s)
    absSlip: number;      // ABS target slip ratio
    hold: number;         // standstill hold torque per wheel (N·m)
  };
  aero: { cdA: number; clA: number; frontShare: number; rho: number };
  steering: { rate: number; ackermann: number };
}

export const RAVELLE_PARAMS: VehicleParams = {
  frontWeight: 0.52,
  inertia: [2300, 2500, 560],
  body: { halfWidth: 0.975, halfLength: 2.275, bottom: 0.12, top: 1.25 },
  suspension: {
    restLength: 0.2,
    travel: 0.11,
    spring: [52000, 50000],
    bump: [3600, 3400],
    rebound: [5200, 5000],
    antiRoll: [32000, 16000],
    stopRate: 300000,
    stopDamp: 15000,
  },
  wheelInertia: [1.3, 1.45],
  tyre: {
    muLong: 1.15,
    muLat: 1.10,
    kappaPeak: 0.11,
    kappaPeakLoose: 0.24,
    alphaPeak: 0.13,
    alphaPeakLoose: 0.2,
    shapeLong: 1.5,
    shapeLat: 1.35,
    shapeLongLoose: 1.2,
    shapeLatLoose: 1.15,
    loadSensitivity: 0.1,
    fz0: 4500,
    relaxation: 0.25,
    vFloorLong: 2.0,
    vFloorLat: 2.5,
  },
  engine: {
    rpm: [0, 800, 1500, 2500, 3500, 4500, 5500, 6500, 7000, 7400, 8000],
    torque: [250, 330, 420, 520, 590, 620, 620, 545, 509, 470, 380],
    inertia: 0.15,
    frictionBase: 25,
    frictionPerRpm: 0.008,
    responseTime: 0.04,
  },
  drivetrain: {
    driveFront: 0,
    efficiency: 0.86,
    shiftTime: 0.12,
    reverseRpmLimit: 4500,
    lsdPreload: 100,
    lsdPower: 0.35,
    lsdCoast: 0.2,
    clutchTorque: 1000,
    clutchEngage: [1100, 3000],
  },
  brakes: { front: 2600, rear: 1400, handbrake: 2500, riseTime: 0.15, absSlip: 0.12, hold: 1500 },
  aero: { cdA: 0.7, clA: 0.25, frontShare: 0.45, rho: 1.225 },
  steering: { rate: 3.0, ackermann: 1 },
};

/** Full-load engine torque (N·m) at rpm (piecewise linear). */
export function engineTorque(p: VehicleParams, rpm: number): number {
  const xs = p.engine.rpm, ys = p.engine.torque;
  if (rpm <= xs[0]) return ys[0];
  const n = xs.length;
  if (rpm >= xs[n - 1]) return ys[n - 1];
  let i = 1;
  while (i < n - 1 && xs[i] < rpm) i++;
  const t = (rpm - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return ys[i - 1] + (ys[i] - ys[i - 1]) * t;
}
