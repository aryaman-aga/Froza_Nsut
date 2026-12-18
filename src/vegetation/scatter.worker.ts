/**
 * Scatter worker (Task 9): runs scatterCell for streamed cells off the main thread.
 * Messages in:  { type: 'init', data: ScatterData }            (typed arrays transferred)
 *               { type: 'cells', gen, density, seed, cells: [set, cx, cz][] }
 * Messages out: { type: 'cell', gen, set, cx, cz, out: Float32Array }  (out transferred)
 * Pure TypeScript, no three.js import (module workers do not see the page's import map).
 */
import { scatterCell, type ScatterData, type ScatterSet } from './scatter';

interface InitMsg { type: 'init'; data: ScatterData }
interface CellsMsg { type: 'cells'; gen: number; density: number; seed: number; cells: [ScatterSet, number, number][] }

let data: ScatterData | null = null;
const scope = self as unknown as { onmessage: ((ev: MessageEvent<InitMsg | CellsMsg>) => void) | null; postMessage(m: unknown, t?: Transferable[]): void };

scope.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'init') { data = m.data; return; }
  if (m.type === 'cells') {
    for (const [set, cx, cz] of m.cells) {
      let out: Float32Array;
      try {
        out = data ? scatterCell(data, set, cx, cz, { density: m.density, seed: m.seed }) : new Float32Array(0);
      } catch {
        out = new Float32Array(0);
      }
      scope.postMessage({ type: 'cell', gen: m.gen, set, cx, cz, out }, [out.buffer]);
    }
  }
};
