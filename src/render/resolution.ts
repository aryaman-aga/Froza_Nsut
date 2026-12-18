/**
 * Dynamic resolution (design §7.4, plan Task 7).
 *
 * Per-axis render scale in [AUTO_MIN_SCALE, quality.maxRenderScale], targeting 1000 / min(target fps, refresh).
 *  - Single outlier frames (> 2.5× or < 0.3× the target) change nothing; three in a row count as heavy load.
 *  - Lowers ~5 % after ~6 slow frames (10 % under heavy load), at most every 250 ms of frames. The count is leaky
 *    (each good frame takes off a quarter), so a vsync mix of 16.7 and 33.3 ms frames lowers it too.
 *  - Raises ~2.5 % after ~1.5 s of comfortable frames. Under vsync a frame that hits the target says nothing about
 *    headroom, so a raise is a probe: if slow frames follow within ~1 s the scale goes back down and the wait
 *    before the next probe doubles (up to 24 s). With GPU timer queries (pipeline.gpuMs) the headroom is known and
 *    raises happen only when the predicted cost stays under 90 % of the target. A timer reading more than ~8 %
 *    above the smoothed frame time is ignored (over-reads seen on ANGLE Metal).
 *  - Scale changes are quantised to 0.025 and rate-limited, so render targets are reallocated rarely.
 *  - A manual `settings.resolution` number is a fixed scale (0.5..1) and the controller stays out of the way.
 *  - reset() after a resize keeps roughly the same rendered pixel count when the native size changes
 *    (moving the window from a Retina panel to a 4K monitor), then converges from there.
 * Time is accumulated from the frame times it is fed (no clock), so it is deterministic in tests.
 * Owner: Task 7.
 */
import type { GameContext, RenderPipeline, ResolutionController } from '../core/contracts';
import { AUTO_MIN_SCALE, MANUAL_MIN_SCALE, PARAMS, TEST_MODE } from '../core/config';
import { clamp } from '../core/math';
import { PRESET_COST, effectiveScore } from './quality';

export const SCALE_STEP = 0.025;
const SLOW_FRAMES = 6;
const DOWN_INTERVAL_MS = 250;
const UP_INTERVAL_MS = 1000;
const FIRST_PROBE_MS = 1500;
const MAX_PROBE_MS = 24000;
const PROBE_WINDOW_MS = 1000;

const quantDown = (s: number) => Math.floor(s / SCALE_STEP + 1e-6) * SCALE_STEP;
const quantUp = (s: number) => Math.ceil(s / SCALE_STEP - 1e-6) * SCALE_STEP;

/** Pipelines may expose the last measured GPU frame time (ms) from timer queries; NaN when unknown. */
type TimedPipeline = RenderPipeline & { readonly gpuMs?: number };

/** Starting scale from the loading-time benchmark: keep the preset's cost within the measured throughput. */
export function initialScale(ctx: Pick<GameContext, 'caps' | 'quality'>): number {
  const max = ctx.quality.maxRenderScale;
  if (ctx.caps.isSoftware || ctx.caps.tier === 0) return Math.min(AUTO_MIN_SCALE, max);
  const s = Math.sqrt(effectiveScore(ctx.caps) / (PRESET_COST[ctx.quality.id] ?? 0.55));
  return clamp(quantDown(s), Math.min(AUTO_MIN_SCALE, max), max);
}

class Controller implements ResolutionController {
  scale: number;
  targetMs = 1000 / 60;
  private manual: number | null = null;
  private max = 1;
  private min = AUTO_MIN_SCALE;
  private slowRun = 0;
  private outlierRun = 0;
  private okMs = 0;
  private sinceChange = 1e9;
  private probeWait = FIRST_PROBE_MS;
  private probing = false;
  private probeAge = 0;
  private nativePx = 0;
  private frameEma = 0;

  constructor(private ctx: GameContext, private pipeline: TimedPipeline) {
    this.nativePx = this.currentNativePx();
    this.readSettings();
    this.scale = this.manual ?? initialScale(ctx);
    this.pipeline.setRenderScale(this.scale);
  }

  private currentNativePx(): number {
    return Math.max(1, this.ctx.caps.nativeWidth * this.ctx.caps.nativeHeight);
  }

  private readSettings() {
    const v = this.ctx.settings.value;
    const fixed = TEST_MODE ? Number(PARAMS.get('scale')) : NaN;
    if (fixed > 0) this.manual = clamp(fixed, 0.25, 1);
    else this.manual = typeof v.resolution === 'number' ? clamp(v.resolution, MANUAL_MIN_SCALE, 1) : null;
    const want = v.targetFps === 'auto' ? 120 : v.targetFps;
    const hz = this.ctx.caps.refreshHz > 0 ? this.ctx.caps.refreshHz : 60;
    this.targetMs = 1000 / Math.max(30, Math.min(want, hz));
    this.max = clamp(this.ctx.quality.maxRenderScale || 1, MANUAL_MIN_SCALE, 1);
    this.min = Math.min(AUTO_MIN_SCALE, this.max);
  }

  private set(s: number) {
    const v = this.manual !== null ? clamp(s, 0.25, 1) : clamp(s, this.min, this.max);
    if (Math.abs(v - this.scale) < 1e-6) return;
    this.scale = v;
    this.sinceChange = 0;
    this.pipeline.setRenderScale(v);
  }

  update(frameMs: number): void {
    if (this.manual !== null || !(frameMs > 0) || !Number.isFinite(frameMs)) return;
    const t = this.targetMs;
    let heavy = false;
    if (frameMs > 2.5 * t || frameMs < 0.3 * t) {
      this.outlierRun++;
      if (this.outlierRun < 3 || frameMs < 0.3 * t) return; // single hitches and odd short frames: ignore
      heavy = true;
    } else this.outlierRun = 0;
    const ms = Math.min(frameMs, 2.5 * t);
    this.sinceChange += ms;
    if (this.probing) this.probeAge += ms;

    this.frameEma = this.frameEma > 0 ? this.frameEma + (ms - this.frameEma) * 0.1 : ms;
    const gpu = this.pipeline.gpuMs;
    // In steady state the GPU can't take longer than the frame interval; a timer that says it does (ANGLE Metal
    // sometimes) is over-reading, so frame times decide.
    const gpuValid = typeof gpu === 'number' && gpu > 0 && Number.isFinite(gpu) && gpu <= this.frameEma * 1.08;
    const load = gpuValid ? (gpu as number) / t : frameMs / t;
    const slow = heavy || frameMs > 1.2 * t || (gpuValid && load > 0.95);
    const comfortable = !slow && (gpuValid ? load < 0.8 : frameMs <= 1.08 * t);

    if (slow) {
      this.slowRun++;
      this.okMs = 0;
      if (this.slowRun >= SLOW_FRAMES && this.sinceChange >= DOWN_INTERVAL_MS && this.scale > this.min + 1e-6) {
        if (this.probing && this.probeAge <= PROBE_WINDOW_MS) this.probeWait = Math.min(this.probeWait * 2, MAX_PROBE_MS);
        this.probing = false;
        this.set(quantDown(this.scale * (heavy ? 0.9 : 0.95)));
        this.slowRun = 0;
      }
      return;
    }
    // Leaky count: under vsync a frame rate between 30 and 60 alternates 16.7 and 33.3 ms frames, so slow frames
    // are rarely consecutive; one slow frame in three or more still adds up, an isolated one decays.
    this.slowRun = Math.max(0, this.slowRun - 0.25);
    if (this.probing && this.probeAge > PROBE_WINDOW_MS) this.probing = false; // the probe held
    if (!comfortable) return;
    this.okMs += ms;
    if (this.okMs >= this.probeWait && this.sinceChange >= UP_INTERVAL_MS && this.scale < this.max - 1e-6) {
      const next = Math.min(this.max, quantUp(this.scale * 1.025 + 1e-9));
      if (gpuValid && load * (next / this.scale) ** 2 > 0.9) { this.okMs = 0; return; }
      this.set(next);
      this.probing = !gpuValid;
      this.probeAge = 0;
      this.okMs = 0;
    }
  }

  reset(): void {
    this.slowRun = 0;
    this.outlierRun = 0;
    this.okMs = 0;
    this.probing = false;
    this.sinceChange = 0;
    const prevMax = this.max;
    this.readSettings();
    const px = this.currentNativePx();
    if (this.manual !== null) {
      this.scale = -1; // force re-apply
      this.set(this.manual);
    } else if (this.nativePx > 0 && Math.abs(px / this.nativePx - 1) > 0.1) {
      // Keep about the same number of rendered pixels on the new native size, then converge.
      const s = this.scale * Math.sqrt(this.nativePx / px);
      this.probeWait = FIRST_PROBE_MS;
      this.scale = -1;
      this.set(quantDown(s + 1e-9));
    } else if (this.scale > this.max || this.scale < this.min || prevMax !== this.max) {
      const s = this.scale;
      this.scale = -1;
      this.set(s);
    }
    this.nativePx = px;
  }

  applySettings(ctx: GameContext): void {
    this.ctx = ctx;
    const wasManual = this.manual !== null;
    this.readSettings();
    if (this.manual !== null) {
      this.scale = -1;
      this.set(this.manual);
    } else if (wasManual) {
      const s = initialScale(ctx);
      this.scale = -1;
      this.set(s);
      this.probeWait = FIRST_PROBE_MS;
    } else {
      const s = this.scale;
      this.scale = -1;
      this.set(s);
    }
  }
}

/** Dynamic resolution between AUTO_MIN_SCALE and quality.maxRenderScale, targeting the refresh rate. */
export function createResolutionController(ctx: GameContext, pipeline: RenderPipeline): ResolutionController {
  return new Controller(ctx, pipeline as TimedPipeline);
}
