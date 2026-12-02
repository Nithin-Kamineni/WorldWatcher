/** Plan 12 S8 (RR29): where the faults are, as a per-px field beside the climate fields.
 *
 *   - On an engine world: each px's nearest mesh cell's plate boundary (type + distance, from the
 *     tectonic stage) and the continent's old suture plane - `faultFieldOf(build, w, h)`, called by
 *     `buildClimateFields`, so the field rides the same cached worker rebuild as the data maps.
 *   - On any other map: ridge lines guessed from the elevation (a high cell that tops its row or
 *     column), spread a few cells - `guessFaults`.
 * Pure. */
import { crustAt, sutureAt, type CellFields, type CrustSample, type TectonicModel } from '../tectonics';
import { nearestCells, pixelPoint, type Mesh } from '../mesh';
import { FAULT_KINDS } from './types';

/** Boundary distance (mesh units) at which the fault strength falls to 0. */
const FAULT_REACH = 0.05;
const SUTURE = FAULT_KINDS.indexOf('suture');

export interface FaultField {
  fault: Uint8Array;
  faultKind: Uint8Array;
}

export function faultFieldOf(b: { model: TectonicModel; mesh: Mesh; cells: CellFields }, w: number, h: number): FaultField {
  const n = w * h;
  const fault = new Uint8Array(n);
  const faultKind = new Uint8Array(n);
  const p = new Float64Array(3);
  const idx = new Int32Array(1);
  const d2 = new Float64Array(1);
  const cs: CrustSample = { sd: 0, frac: 0, cont: 0 };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      pixelPoint(b.model.domain, w, h, x, y, p);
      const i = y * w + x;
      let best = 0;
      let kind = 0;
      if (nearestCells(b.mesh, p[0], p[1], p[2], 1, idx, d2) > 0) {
        const c = idx[0];
        const t = b.cells.btype[c];
        const d = b.cells.bdist[c];
        if (t && d < FAULT_REACH) {
          best = 1 - d / FAULT_REACH;
          kind = t; // BOUNDARY_TYPES and FAULT_KINDS share indices 0..7
        }
      }
      crustAt(b.model, p[0], p[1], p[2], cs);
      const s = Math.min(1, sutureAt(b.model, cs, p[0], p[1], p[2]) / 0.12);
      if (s > best) {
        best = s;
        kind = SUTURE;
      }
      fault[i] = Math.round(best * 255);
      faultKind[i] = best > 0 ? kind : 0;
    }
  return { fault, faultKind };
}

/** Ridge lines from heights alone (maps without a world): a land cell over 800 m that is the highest
 * of its row or column neighbours within 2 cells, spread 3 cells with a linear fall-off. */
export function guessFaults(w: number, h: number, land: Uint8Array, elevM: Int16Array, wrapX: boolean): FaultField {
  const n = w * h;
  const fault = new Uint8Array(n);
  const faultKind = new Uint8Array(n);
  const RIDGE = FAULT_KINDS.indexOf('ridgeline');
  const at = (x: number, y: number) => {
    if (y < 0 || y >= h) return -1;
    if (x < 0 || x >= w) {
      if (!wrapX) return -1;
      x = (x + w) % w;
    }
    return elevM[y * w + x];
  };
  const dist = new Float32Array(n).fill(Infinity);
  const q: number[] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const e = elevM[i];
      if (land[i] !== 1 || e < 800) continue;
      let rowTop = true;
      let colTop = true;
      for (let k = 1; k <= 2; k++) {
        if (at(x - k, y) > e || at(x + k, y) > e) rowTop = false;
        if (at(x, y - k) > e || at(x, y + k) > e) colTop = false;
      }
      if (rowTop || colTop) {
        dist[i] = 0;
        q.push(i);
      }
    }
  const REACH = 3;
  for (let head = 0; head < q.length; head++) {
    const i = q[head];
    const x = i % w;
    const y = (i - x) / w;
    if (dist[i] >= REACH) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      let nx = x + dx;
      const ny = y + dy;
      if (ny < 0 || ny >= h) continue;
      if (nx < 0 || nx >= w) {
        if (!wrapX) continue;
        nx = (nx + w) % w;
      }
      const j = ny * w + nx;
      if (dist[j] > dist[i] + 1) {
        dist[j] = dist[i] + 1;
        q.push(j);
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (dist[i] > REACH) continue;
    const peak = Math.min(1, Math.max(0.4, (elevM[i] - 400) / 2600));
    fault[i] = Math.round(255 * (1 - dist[i] / (REACH + 1)) * peak);
    faultKind[i] = RIDGE;
  }
  return { fault, faultKind };
}
