/**
 * Driving HUD (Task 12): speed with a rev arc (redline, shift light) and gear, assist lights, the rotating
 * minimap, region banner, challenge panel with splits and countdown, start prompt, first-30-seconds controls
 * hint, camera-mode pill and result cards (route finish, speed trap).
 * Per-frame work only touches DOM when a displayed value changes, using precomputed strings (no allocations).
 */
import type { GameContext, Gameplay, Units, VehicleState } from '../core/contracts';
import type { GameplayExt } from '../gameplay/gameplay';
import { formatDelta, formatTime } from '../gameplay/challenges';
import { Minimap } from './minimap';
import { CAMERA_NAMES, h, icon, INT_STR, TWO_DIGITS, keycap, medalBadge, speedFactor, speedUnit, stars, textNode, distance, speedFromKmh, clear } from './dom';

const SVGNS = 'http://www.w3.org/2000/svg';
const GAUGE_MAX_RPM = 8000;
const ARC_START = 135, ARC_SWEEP = 270;
const DASH: string[] = Array.from({ length: 1001 }, (_, i) => String(i));

const REGION_KIND: [RegExp, string][] = [
  [/vellhaven/i, 'Lakeside village'], [/hofstetten/i, 'Farmland valley'], [/kaltenjoch/i, 'Mountain pass'],
  [/mirrenwald/i, 'Forest hills'], [/sonnhang/i, 'Alpine meadows'], [/grauspitz/i, 'Summit road'],
  [/ilsbach/i, 'River gorge'], [/lake|vellen/i, 'Lake'], [/steinbogen/i, 'Stone viaduct'], [/south/i, 'Cliff road'],
];

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}
function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}
function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const [x0, y0] = polar(cx, cy, r, a0), [x1, y1] = polar(cx, cy, r, a1);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

export class Hud {
  readonly el: HTMLDivElement;
  readonly minimap = new Minimap();
  // gauge
  private gauge: HTMLDivElement;
  private fill: SVGElement;
  private speedText = textNode('0');
  private unitText = textNode('km/h');
  private gearEl: HTMLDivElement;
  private gearText = textNode('N');
  private assistEls: HTMLDivElement[] = [];
  private lastSpeed = -1; private lastDash = -1; private lastGear = 99; private lastShift = 0; private lastHot = 0;
  private lastAssist = [false, false, false];
  private redline = 7400;
  private units: Units = 'kmh';
  // region
  private region: HTMLDivElement; private regionName = textNode(''); private regionKind = textNode('');
  private regionTimer = 0;
  // challenge
  private chal: HTMLDivElement; private chalName = textNode('');
  private tMin = textNode('0'); private tSec = textNode('00'); private tCs = textNode('00');
  private cpText = textNode(''); private targetText = textNode(''); private targetBadge: HTMLSpanElement;
  private deltaEl: HTMLDivElement; private deltaText = textNode('');
  private chalShown = false; private lastCp = -1; private lastTarget = ''; private lastSplitAt = -2;
  private lastMin = -1; private lastSec = -1; private lastCs = -1;
  private countdown: HTMLDivElement; private countText = textNode('');
  private lastCount = -1; private goTimer = 0;
  // prompt
  private promptEl: HTMLDivElement; private promptTitle = textNode(''); private promptMeta: HTMLDivElement; private promptKey: HTMLSpanElement;
  private promptId = '';
  // hints, pills, cards
  private hint: HTMLDivElement; private driveTime = 0; private hintDone = false;
  private camPill: HTMLDivElement; private camText = textNode(''); private camTimer = 0;
  private card: HTMLDivElement; private cardTimer = 0;
  private gamepad = false;

  constructor() {
    // ---- gauge
    const svg = document.createElementNS(SVGNS, 'svg') as SVGSVGElement;
    svg.setAttribute('viewBox', '0 0 216 216');
    svg.setAttribute('width', '216');
    svg.setAttribute('height', '216');
    const C = 108, Rr = 96;
    const full = arcPath(C, C, Rr, ARC_START, ARC_START + ARC_SWEEP);
    svg.appendChild(svgEl('path', { d: full, class: 'track', fill: 'none', 'stroke-width': 5, 'stroke-linecap': 'round' }));
    const redA = ARC_START + ARC_SWEEP * (this.redline / GAUGE_MAX_RPM);
    svg.appendChild(svgEl('path', { d: arcPath(C, C, Rr, redA, ARC_START + ARC_SWEEP), class: 'redzone', fill: 'none', 'stroke-width': 5 }));
    for (let k = 0; k <= 8; k++) {
      const a = ARC_START + ARC_SWEEP * (k * 1000 / GAUGE_MAX_RPM);
      const [x0, y0] = polar(C, C, Rr + 6, a), [x1, y1] = polar(C, C, Rr + 11, a);
      svg.appendChild(svgEl('line', { x1: x0, y1: y0, x2: x1, y2: y1, class: 'tick', 'stroke-width': k % 1 === 0 ? 1.6 : 1, 'stroke-linecap': 'round' }));
    }
    this.fill = svgEl('path', { d: full, class: 'fill', fill: 'none', 'stroke-width': 5, 'stroke-linecap': 'round', pathLength: 1000, 'stroke-dasharray': '1000 1000', 'stroke-dashoffset': 1000 });
    svg.appendChild(this.fill);
    this.gearEl = h('div.tw-gear.num', null, this.gearText);
    this.gauge = h('div.tw-gauge', { 'aria-hidden': 'true' },
      svg,
      h('div.tw-speed.num.shadowed', null, this.speedText),
      h('div.tw-speed-unit.shadowed', null, this.unitText),
      this.gearEl);
    for (const name of ['ABS', 'TCS', 'ESC']) this.assistEls.push(h('div.tw-assist', { title: name }, name));
    const assists = h('div.tw-assists', null, ...this.assistEls);

    // ---- region banner
    this.region = h('div.tw-region.shadowed', { role: 'status', 'aria-live': 'polite' },
      h('div.name', null, this.regionName), h('div.rule'), h('div.kind', null, this.regionKind));

    // ---- challenge panel
    this.targetBadge = medalBadge('gold', 14);
    this.deltaEl = h('div.delta.num', null, this.deltaText);
    this.chal = h('div.tw-challenge.tw-panel', { role: 'timer' },
      h('div.rname', null, this.chalName),
      h('div.time.num', null, this.tMin, ':', this.tSec, '.', this.tCs),
      h('div.row', null, h('span.num', null, this.cpText), h('span.target', null, this.targetBadge, h('span.num', null, this.targetText))),
      this.deltaEl);
    this.chal.hidden = true;
    this.countdown = h('div.tw-countdown.num', { 'aria-live': 'assertive' }, this.countText);
    this.countdown.hidden = true;

    // ---- start prompt
    this.promptMeta = h('div.pmeta');
    this.promptKey = h('span');
    this.promptEl = h('div.tw-prompt.tw-panel', { role: 'dialog' },
      h('div.pinfo', null, h('div.ptitle', null, icon('flag', 18), this.promptTitle), this.promptMeta),
      h('div.pact', null, this.promptKey, 'Start'));
    this.promptEl.hidden = true;

    // ---- hint, pills, cards
    this.hint = h('div.tw-hint.tw-panel');
    this.fillHint(false);
    this.camPill = h('div.tw-campill.tw-panel', null, icon('camera', 16), this.camText);
    this.card = h('div.tw-card.tw-panel', { role: 'status', 'aria-live': 'polite' });

    this.el = h('div.tw-hud.tw-layer', null,
      this.minimap.el, this.gauge, assists, this.region, this.chal, this.countdown, this.promptEl, this.hint, this.camPill, this.card);
  }

  setRedline(rpm: number) { if (rpm > 3000 && rpm < GAUGE_MAX_RPM) this.redline = rpm; }

  setUnits(u: Units) {
    this.units = u;
    this.unitText.data = speedUnit(u);
    this.lastSpeed = -1;
  }

  setGamepad(on: boolean) {
    if (on === this.gamepad) return;
    this.gamepad = on;
    this.fillHint(on);
    this.promptId = '';
  }

  private fillHint(pad: boolean) {
    clear(this.hint);
    const item = (keys: string[], label: string) => h('span.item', null, ...keys.map(keycap), label);
    const items = pad
      ? [item(['RT', 'LT'], 'Drive and brake'), item(['L'], 'Steer'), item(['A'], 'Handbrake'), item(['Y'], 'Camera'), item(['View'], 'Map'), item(['Menu'], 'Pause')]
      : [item(['W', 'S'], 'Drive and brake'), item(['A', 'D'], 'Steer'), item(['Space'], 'Handbrake'), item(['C'], 'Camera'), item(['M'], 'Map'), item(['Esc'], 'Pause')];
    for (const i of items) this.hint.appendChild(i);
  }

  showRegion(name: string) {
    this.regionName.data = name;
    const kind = REGION_KIND.find(([re]) => re.test(name))?.[1] ?? '';
    this.regionKind.data = kind;
    this.region.classList.add('show');
    this.regionTimer = 3.8;
  }

  showCamera(mode: string) {
    this.camText.data = CAMERA_NAMES[mode] ?? mode;
    this.camPill.classList.add('show');
    this.camTimer = 1.4;
    if (!this.hintDone) { this.hint.classList.add('fade'); }
  }

  /** Route finish card. */
  showFinish(name: string, time: number, medal: string | null, best: number, previous: number | null, isBest: boolean) {
    clear(this.card);
    const medalName = medal ? `${medal[0].toUpperCase()}${medal.slice(1)} medal` : 'No medal';
    this.card.append(
      h('div.ctitle', null, name),
      h('div.cbig.num', null, formatTime(time)),
      h('div.cmedal', null, medalBadge(medal, 22), medalName),
      isBest
        ? h('div.cline.best', null, previous !== null ? `New personal best · ${formatDelta(time - previous)}` : 'New personal best')
        : h('div.cline.num', null, `Best ${formatTime(best)} · ${formatDelta(time - best)}`),
    );
    this.card.classList.add('show');
    this.cardTimer = 6.5;
  }

  showSpeedTrap(name: string, kmh: number, n: number, best: number | null, isBest: boolean) {
    clear(this.card);
    const f = speedFactor(this.units) / 3.6;
    this.card.append(
      h('div.ctitle', null, `Speed trap · ${name}`),
      h('div.cbig.num', null, String(Math.round(kmh * f)), h('small', null, speedUnit(this.units))),
      stars(n, 24),
      isBest ? h('div.cline.best', null, 'New record') : h('div.cline.num', null, `Record ${best !== null ? speedFromKmh(best, this.units) : '–'}`),
    );
    this.card.classList.add('show');
    this.cardTimer = 3.6;
  }

  hideCard() { this.card.classList.remove('show'); this.cardTimer = 0; }

  /** Per frame while the HUD is visible (drive mode). */
  update(ctx: GameContext, state: VehicleState, gpAny: Gameplay | null, units: Units) {
    const dt = ctx.time.dt;
    if (units !== this.units) this.setUnits(units);
    const gp = gpAny && (gpAny as GameplayExt).ext === 'tarnwald-gameplay-1' ? (gpAny as GameplayExt) : null;
    if (gp && gp.carSpec?.redline && gp.carSpec.redline !== this.redline) this.setRedline(gp.carSpec.redline);

    // speed
    const sp = Math.min(999, Math.round(Math.abs(state.speed) * speedFactor(units)));
    if (sp !== this.lastSpeed) { this.speedText.data = INT_STR[sp]; this.lastSpeed = sp; }
    // revs
    const rpm = Number.isFinite(state.rpm) ? state.rpm : 0;
    const frac = Math.min(1, Math.max(0, rpm / GAUGE_MAX_RPM));
    const dash = Math.round((1 - frac) * 1000);
    if (dash !== this.lastDash) { this.fill.setAttribute('stroke-dashoffset', DASH[dash]); this.lastDash = dash; }
    const gear = state.gear | 0;
    if (gear !== this.lastGear) {
      this.gearText.data = gear < 0 ? 'R' : gear === 0 ? 'N' : INT_STR[Math.min(99, gear)];
      this.lastGear = gear;
    }
    const top = (gp?.carSpec?.gears?.length ?? 7);
    const shift = gear > 0 && rpm >= this.redline * 0.985 ? 2 : gear > 0 && gear < top && rpm >= this.redline * 0.93 ? 1 : 0;
    if (shift !== this.lastShift) {
      this.gearEl.classList.toggle('shift', shift === 1);
      this.gearEl.classList.toggle('limit', shift === 2);
      this.gauge.classList.toggle('limit', shift === 2);
      this.lastShift = shift;
    }
    const hot = rpm >= this.redline * 0.86 ? 1 : 0;
    if (hot !== this.lastHot) { this.gauge.classList.toggle('hot', hot === 1); this.lastHot = hot; }
    const a0 = !!state.absActive, a1 = !!state.tcsActive, a2 = !!state.escActive;
    if (a0 !== this.lastAssist[0]) { this.assistEls[0].classList.toggle('on', a0); this.lastAssist[0] = a0; }
    if (a1 !== this.lastAssist[1]) { this.assistEls[1].classList.toggle('on', a1); this.lastAssist[1] = a1; }
    if (a2 !== this.lastAssist[2]) { this.assistEls[2].classList.toggle('on', a2); this.lastAssist[2] = a2; }

    this.minimap.update(ctx, state, gpAny, units);

    // timers
    if (this.regionTimer > 0) { this.regionTimer -= dt; if (this.regionTimer <= 0) this.region.classList.remove('show'); }
    if (this.camTimer > 0) { this.camTimer -= dt; if (this.camTimer <= 0) this.camPill.classList.remove('show'); }
    if (this.cardTimer > 0) { this.cardTimer -= dt; if (this.cardTimer <= 0) this.card.classList.remove('show'); }
    if (!this.hintDone) {
      this.driveTime += dt;
      if (this.driveTime > 30) { this.hint.classList.add('fade'); this.hintDone = true; }
    }

    // challenge
    const act = gp?.active ?? gpAny?.active ?? null;
    const showChal = !!act;
    if (showChal !== this.chalShown) {
      this.chal.hidden = !showChal;
      this.chalShown = showChal;
      this.lastCp = -1; this.lastTarget = ''; this.lastSplitAt = -2; this.lastMin = this.lastSec = this.lastCs = -1;
      if (!showChal) { this.deltaEl.classList.remove('show'); }
      else this.hint.classList.add('fade');
    }
    if (act) {
      if (this.chalName.data !== act.name) this.chalName.data = act.name;
      const t = Math.max(0, act.time);
      const cs = Math.floor(t * 100);
      const m = Math.min(999, Math.floor(cs / 6000)), s = Math.floor(cs / 100) % 60, c = cs % 100;
      if (m !== this.lastMin) { this.tMin.data = INT_STR[m]; this.lastMin = m; }
      if (s !== this.lastSec) { this.tSec.data = TWO_DIGITS[s]; this.lastSec = s; }
      if (c !== this.lastCs) { this.tCs.data = TWO_DIGITS[c]; this.lastCs = c; }
      if (act.checkpoint !== this.lastCp) {
        const n = Math.min(act.total, act.checkpoint + 1);
        this.cpText.data = act.checkpoint >= act.total - 1 ? 'Finish next' : `Checkpoint ${n} of ${act.total}`;
        this.lastCp = act.checkpoint;
      }
      const ext = (act as GameplayExt['active']);
      if (ext && 'medals' in ext && ext.medals) {
        const md = ext.medals;
        const tier = t <= md.gold ? 'gold' : t <= md.silver ? 'silver' : t <= md.bronze ? 'bronze' : 'none';
        if (tier !== this.lastTarget) {
          this.targetBadge.setAttribute('data-medal', tier);
          this.targetText.data = tier === 'none' ? 'No medal' : `${tier === 'gold' ? 'Gold' : tier === 'silver' ? 'Silver' : 'Bronze'} ${formatTime(tier === 'gold' ? md.gold : tier === 'silver' ? md.silver : md.bronze, 1)}`;
          this.lastTarget = tier;
        }
        if (ext.lastSplitAt !== this.lastSplitAt) {
          this.lastSplitAt = ext.lastSplitAt;
          if (ext.lastSplitAt >= 0) {
            const d = ext.lastDelta;
            this.deltaText.data = Number.isFinite(d) ? formatDelta(d) : formatTime(ext.lastSplit);
            this.deltaEl.className = `delta num show ${Number.isFinite(d) ? (d <= 0 ? 'good' : 'bad') : 'neutral'}`;
          }
        }
        if (ext.lastSplitAt >= 0 && t - ext.lastSplitAt > 3.2 && this.deltaEl.classList.contains('show')) this.deltaEl.classList.remove('show');
        // countdown 3-2-1-Go
        if (ext.phase === 'countdown') {
          const n = Math.max(1, Math.ceil(ext.countdown));
          if (n !== this.lastCount) { this.lastCount = n; this.tick(INT_STR[n], false); }
        } else if (this.lastCount > 0) {
          this.lastCount = 0;
          this.goTimer = 0.9;
          this.tick('Go', true);
        }
      }
    } else if (this.lastCount > 0) { this.lastCount = -1; this.countdown.hidden = true; }
    if (this.goTimer > 0) { this.goTimer -= dt; if (this.goTimer <= 0) { this.countdown.hidden = true; this.lastCount = -1; } }

    // start prompt
    const pr = gp?.prompt ?? null;
    const pid = pr && !act ? pr.id : '';
    if (pid !== this.promptId) {
      this.promptId = pid;
      if (pr && pid) {
        this.promptTitle.data = pr.name;
        clear(this.promptMeta);
        const best = gp?.progress.routes[pr.id];
        this.promptMeta.append(
          h('span.num', null, distance(pr.lengthM, units)), ' · ',
          medalBadge('gold', 13), h('span.num', null, formatTime(pr.medals.gold, 1)),
          ...(best?.best ? [' · ', medalBadge(best.medal, 13), h('span.num', null, `Best ${formatTime(best.best)}`)] : []),
        );
        clear(this.promptKey);
        this.promptKey.appendChild(keycap(this.gamepad ? 'A' : 'Enter'));
        this.promptEl.hidden = false;
        requestAnimationFrame(() => this.promptEl.classList.add('show'));
      } else {
        this.promptEl.classList.remove('show');
        this.promptEl.hidden = true;
      }
    }
  }

  /** Restart the countdown animation with a new label. */
  private tick(label: string, go: boolean) {
    this.countText.data = label;
    this.countdown.hidden = false;
    this.countdown.classList.remove('tick');
    this.countdown.classList.toggle('go', go);
    void this.countdown.offsetWidth; // restart the CSS animation (once per second)
    this.countdown.classList.add('tick');
  }
}
