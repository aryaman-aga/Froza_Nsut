/**
 * Digital instrument cluster: a 512×256 canvas (speed, rev arc with redline and shift light, gear, odometer)
 * used as the emissive map of the GaugeScreen material. Redrawn at most 30 times a second, and only while
 * it can be seen up close (cockpit/hood); a slow refresh otherwise. Owner: Task 11.
 */
import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three';
import type { Units, VehicleState } from '../core/contracts';
import { clamp } from '../core/math';

export const GAUGE_W = 512;
export const GAUGE_H = 256;

const KMH = 3.6, MPH = 2.2369362920544;

export interface Gauges {
  readonly texture: CanvasTexture | null;
  /** Redraw if due. `fast` = visible up close (30 Hz) else ~3 Hz. */
  update(now: number, state: VehicleState, units: Units, redline: number, fast: boolean): void;
  dispose(): void;
}

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas | null {
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  return null;
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const CX = 150, CY = 142, R = 104;            // rev arc centre/radius
const A0 = Math.PI * 0.80, A1 = Math.PI * 2.20; // arc from lower-left, over the top, to lower-right
const FONT = '"Inter", "Helvetica Neue", Arial, sans-serif';

export function createGauges(): Gauges {
  const canvas = makeCanvas(GAUGE_W, GAUGE_H);
  const g = canvas?.getContext('2d') as Ctx2D | null;
  if (!canvas || !g) return { texture: null, update() {}, dispose() {} };
  const bg = makeCanvas(GAUGE_W, GAUGE_H);
  const bgc = bg?.getContext('2d') as Ctx2D | null;

  const texture = new CanvasTexture(canvas as HTMLCanvasElement);
  texture.colorSpace = SRGBColorSpace;
  texture.flipY = false;                 // glTF UV convention: v = 0 at the top of the image
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.anisotropy = 4;
  texture.name = 'GaugeScreen(canvas)';

  let last = -1;
  let drawnRedline = 0;
  let drawnUnits: Units | null = null;
  let key = '';
  let fill: CanvasGradient | null = null;

  /** Static layer: background, ticks, numbers, labels (redrawn when redline/units change). */
  function drawStatic(redline: number, units: Units) {
    const c = bgc ?? g!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    const grad = c.createRadialGradient(GAUGE_W * 0.42, GAUGE_H * 0.45, 20, GAUGE_W * 0.42, GAUGE_H * 0.5, GAUGE_W * 0.7);
    grad.addColorStop(0, '#10151c');
    grad.addColorStop(1, '#020304');
    c.fillStyle = grad;
    c.fillRect(0, 0, GAUGE_W, GAUGE_H);
    // Rev scale 0..8 (x1000), redline zone.
    const maxRpm = 8000;
    c.lineCap = 'butt';
    c.lineWidth = 14;
    c.strokeStyle = 'rgba(255,255,255,0.07)';
    c.beginPath(); c.arc(CX, CY, R, A0, A1); c.stroke();
    const aRed = A0 + (A1 - A0) * clamp(redline / maxRpm, 0, 1);
    c.strokeStyle = 'rgba(214,40,40,0.55)';
    c.beginPath(); c.arc(CX, CY, R, aRed, A1); c.stroke();
    for (let k = 0; k <= 16; k++) {
      const a = A0 + (A1 - A0) * (k / 16);
      const major = k % 2 === 0;
      const r0 = R - (major ? 22 : 16), r1 = R - 9;
      c.strokeStyle = k * 500 >= redline ? '#ff5a4a' : major ? '#e8ecf2' : 'rgba(232,236,242,0.55)';
      c.lineWidth = major ? 3 : 1.5;
      c.beginPath(); c.moveTo(CX + Math.cos(a) * r0, CY + Math.sin(a) * r0); c.lineTo(CX + Math.cos(a) * r1, CY + Math.sin(a) * r1); c.stroke();
      if (major) {
        c.fillStyle = k * 500 >= redline ? '#ff6a5a' : '#cfd6df';
        c.font = `500 17px ${FONT}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(String(k / 2), CX + Math.cos(a) * (R - 36), CY + Math.sin(a) * (R - 36));
      }
    }
    c.fillStyle = 'rgba(207,214,223,0.6)';
    c.font = `400 13px ${FONT}`;
    c.textAlign = 'center';
    c.fillText('×1000 rpm', CX, CY + 62);
    // Speed unit and separators.
    c.fillStyle = 'rgba(207,214,223,0.75)';
    c.font = `500 20px ${FONT}`;
    c.textAlign = 'center';
    c.fillText(units === 'mph' ? 'mph' : 'km/h', 392, 168);
    c.strokeStyle = 'rgba(255,255,255,0.10)';
    c.lineWidth = 1;
    c.beginPath(); c.moveTo(300, 206); c.lineTo(486, 206); c.stroke();
    drawnRedline = redline;
    drawnUnits = units;
  }

  function draw(state: VehicleState, units: Units, redline: number) {
    if (redline !== drawnRedline || units !== drawnUnits) drawStatic(redline, units);
    const c = g!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (bg) c.drawImage(bg as CanvasImageSource, 0, 0);
    else drawStatic(redline, units);
    const rpm = Number.isFinite(state.rpm) ? Math.max(0, state.rpm) : 0;
    const maxRpm = 8000;
    const f = clamp(rpm / maxRpm, 0, 1);
    const shift = rpm > redline * 0.93;
    // Rev fill.
    const a = A0 + (A1 - A0) * f;
    if (!fill) {
      fill = c.createLinearGradient(CX - R, 0, CX + R, 0);
      fill.addColorStop(0, '#f2f4f7');
      fill.addColorStop(0.75, '#ffd08a');
      fill.addColorStop(1, '#ff7a3c');
    }
    c.lineWidth = 14;
    c.lineCap = 'butt';
    c.strokeStyle = shift ? '#ff4b3a' : fill;
    c.beginPath(); c.arc(CX, CY, R, A0, Math.max(A0 + 0.001, a)); c.stroke();
    // Needle tip marker.
    c.strokeStyle = '#ffffff';
    c.lineWidth = 3;
    c.beginPath(); c.moveTo(CX + Math.cos(a) * (R - 12), CY + Math.sin(a) * (R - 12)); c.lineTo(CX + Math.cos(a) * (R + 9), CY + Math.sin(a) * (R + 9)); c.stroke();
    // Gear.
    const gear = state.gear;
    const gearText = gear < 0 ? 'R' : gear === 0 ? 'N' : String(gear);
    c.fillStyle = shift ? '#ff5a4a' : '#ffffff';
    c.font = `600 76px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(gearText, CX, CY + 2);
    // Speed.
    const v = Math.abs(Number.isFinite(state.forwardSpeed) ? state.forwardSpeed : state.speed || 0) * (units === 'mph' ? MPH : KMH);
    c.fillStyle = '#ffffff';
    c.font = `600 84px ${FONT}`;
    c.textAlign = 'center';
    c.fillText(String(Math.round(v)), 392, 112);
    // Odometer.
    const km = (state.odometer || 0) / (units === 'mph' ? 1609.344 : 1000);
    c.fillStyle = 'rgba(207,214,223,0.8)';
    c.font = `400 17px ${FONT}`;
    c.textAlign = 'center';
    c.fillText(`${km.toFixed(1)} ${units === 'mph' ? 'mi' : 'km'}`, 392, 228);
    // Shift light bar.
    if (shift) {
      c.fillStyle = '#ff3b2f';
      c.fillRect(196, 8, 120, 6);
    }
    texture.needsUpdate = true;
  }

  return {
    texture,
    update(now, state, units, redline, fast) {
      const interval = fast ? 1 / 30 : 1 / 3;
      if (last >= 0 && now - last < interval && now >= last) return;
      last = now;
      // Skip the redraw (and the texture upload) when nothing visible changed.
      const v = Math.round(Math.abs(state.forwardSpeed || 0) * (units === 'mph' ? MPH : KMH));
      const k = `${v}|${state.gear}|${Math.round((state.rpm || 0) / 40)}|${Math.round((state.odometer || 0) / 100)}|${units}|${redline}`;
      if (k === key) return;
      key = k;
      draw(state, units, redline);
    },
    dispose() { texture.dispose(); },
  };
}
