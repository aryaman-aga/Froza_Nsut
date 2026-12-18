// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 10.
import type { CarSpec, ColliderWorld, VehicleSim, World } from '../core/contracts';
import { fallbackSim } from '../app/fallbacks';
import { RAVELLE_GT } from './spec';

/** 240 Hz rigid-body vehicle on world.groundAt with tyres, drivetrain, assists and collisions. */
export function createVehicleSim(world: World, colliders: ColliderWorld, spec: CarSpec = RAVELLE_GT): VehicleSim {
  return fallbackSim(world, spec);
}
