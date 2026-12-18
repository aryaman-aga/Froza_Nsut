// Minimal typings for the n8ao package (it ships none). Only what render/pipeline.ts uses. Owner: Task 7.
declare module 'n8ao' {
  import type { Camera, Color, Scene } from 'three';
  import { Pass } from 'postprocessing';
  export class N8AOPostPass extends Pass {
    constructor(scene: Scene, camera: Camera, width?: number, height?: number);
    camera: Camera;
    configuration: {
      aoSamples: number; aoRadius: number; denoiseSamples: number; denoiseRadius: number; distanceFalloff: number;
      intensity: number; denoiseIterations: number; renderMode: 0 | 1 | 2 | 3 | 4; color: Color; gammaCorrection: boolean;
      screenSpaceRadius: boolean; halfRes: boolean; colorMultiply: boolean; depthMips: boolean;
    };
    setQualityMode(mode: 'Performance' | 'Low' | 'Medium' | 'High' | 'Ultra'): void;
    dispose(): void;
  }
}
