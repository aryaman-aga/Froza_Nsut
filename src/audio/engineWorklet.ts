/**
 * AudioWorklet processor "tarnwald-engine": runs EngineDsp on the audio thread. Owner: Task 13.
 * Loaded with `audioWorklet.addModule(url)` where url comes from `import url from './engineWorklet.ts?worker&url'`
 * (Vite bundles it into a separate same-origin .js file: allowed by the host).
 *
 * Parameters (k-rate AudioParams): rpm, load, overrun, cut, limiter, crackle, throttle, pitch.
 * Outputs: [0] exhaust stereo, [1] intake mono, [2] mechanical mono.
 * Messages: { profile: '<car id>' } swaps the engine profile; 'stop' ends the processor.
 */
import { EngineDsp, defaultEngineParams, type EngineDspParams } from './engineDsp';
import { engineProfile } from './engineProfiles';

declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class EngineProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 850, minValue: 0, maxValue: 12000, automationRate: 'k-rate' },
      { name: 'load', defaultValue: 0.3, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'overrun', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'cut', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'limiter', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'crackle', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'throttle', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'pitch', defaultValue: 1, minValue: 0.5, maxValue: 2, automationRate: 'k-rate' },
    ];
  }

  private dsp: EngineDsp;
  private readonly p: EngineDspParams = defaultEngineParams();
  private alive = true;
  private scratch = new Float32Array(128);

  constructor() {
    super();
    this.dsp = new EngineDsp(sampleRate, 1);
    this.port.onmessage = (e: MessageEvent) => {
      const d = e.data as { profile?: string } | string;
      if (d === 'stop') this.alive = false;
      else if (d && typeof d === 'object' && typeof d.profile === 'string') this.dsp = new EngineDsp(sampleRate, 1, engineProfile(d.profile));
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean {
    const p = this.p;
    p.rpm = parameters.rpm[0]; p.load = parameters.load[0]; p.overrun = parameters.overrun[0];
    p.cut = parameters.cut[0]; p.limiter = parameters.limiter[0]; p.crackle = parameters.crackle[0];
    p.throttle = parameters.throttle[0]; p.pitch = parameters.pitch[0];
    const ex = outputs[0], it = outputs[1], me = outputs[2];
    const n = ex && ex[0] ? ex[0].length : 128;
    if (this.scratch.length < n) this.scratch = new Float32Array(n);
    const s = this.scratch;
    this.dsp.process(ex?.[0] ?? s, ex?.[1] ?? s, it?.[0] ?? s, me?.[0] ?? s, n, p);
    return this.alive;
  }
}

registerProcessor('tarnwald-engine', EngineProcessor);
