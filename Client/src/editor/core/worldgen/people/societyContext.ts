/** Plan 12 S7 (NM8): what the society stage reads from the S6 run, and the small helpers its parts
 * share (km per image px, polyline length, seam-safe polylines, range rings, the settlement distance
 * field). READ-ONLY over S6 data: nothing here writes to a Settlement, a region grid or the net. */
import { cosT, sinT } from '../../props/math';
import { cellAt, flood, type Grid } from './grid';
import type { Language } from './language';
import type { Regions } from './regions';
import type { RoadNet } from './roads';
import type { Terrain } from './sites';
import type { Tracer } from './trace';
import type { Kingdom, Landmark, PeopleSettings, SeaLane, Settlement, SettlementTier } from './types';

export interface SocietyContext {
  t: Terrain;
  g: Grid;
  s: PeopleSettings;
  reg: Regions;
  net: RoadNet;
  seaLanes: SeaLane[];
  settlements: readonly Settlement[];
  /** Grid cell of each settlement (same order). */
  cells: readonly number[];
  landmarks: readonly Landmark[];
  kingdoms: readonly Kingdom[];
  /** One language per culture (index = culture). */
  langs: readonly Language[];
  /** Names already used by the run (S6 naming is finished; adding to it is safe). */
  used: Set<string>;
  tracer: Tracer;
}

export const TIER_RANK: Record<SettlementTier, number> = { capital: 3, city: 2, town: 1, village: 0 };

/** km per image px (nominal when the map has no km). */
export const kmPerImagePx = (g: Grid): number => g.cellKm / g.sy;

const rowOf = (g: Grid, y: number): number => Math.max(0, Math.min(g.h - 1, Math.floor(y / g.sy)));

/** Length of a flat image-px polyline in km (x scaled by cos latitude on globes). */
export function polyKm(g: Grid, pts: readonly number[]): number {
  const k = kmPerImagePx(g);
  let sum = 0;
  for (let i = 2; i + 1 < pts.length; i += 2) {
    const c = g.cosLat[rowOf(g, (pts[i - 1] + pts[i + 1]) / 2)];
    const dx = (pts[i] - pts[i - 2]) * c;
    const dy = pts[i + 1] - pts[i - 1];
    sum += Math.sqrt(dx * dx + dy * dy);
  }
  return sum * k;
}

/** Append `pts` to `out`, shifting x by whole canvas widths so a polyline that crosses the globe's
 * seam stays continuous (it may run past the canvas edge). Drops a repeated join point. */
export function appendUnwrapped(out: number[], pts: readonly number[], canvasW: number, wrap: boolean): void {
  for (let k = 0; k + 1 < pts.length; k += 2) {
    let x = pts[k];
    const y = pts[k + 1];
    const n = out.length;
    if (wrap && n >= 2) {
      const px = out[n - 2];
      while (x - px > canvasW / 2) x -= canvasW;
      while (px - x > canvasW / 2) x += canvasW;
    }
    if (n >= 2 && out[n - 2] === x && out[n - 1] === y) continue;
    out.push(x, y);
  }
}

const RING_N = 16;
const RING_COS: number[] = [];
const RING_SIN: number[] = [];
for (let k = 0; k < RING_N; k++) {
  RING_COS.push(cosT(k / RING_N));
  RING_SIN.push(sinT(k / RING_N));
}

/** A closed ring of 16 points (no repeated first point), radius `rKm` around (x, y) image px; x is
 * stretched by 1 / cos latitude on globes. Not wrapped: it may extend past the canvas edge. */
export function ringAround(g: Grid, x: number, y: number, rKm: number): number[] {
  const ry = rKm / kmPerImagePx(g);
  const rx = ry / g.cosLat[rowOf(g, y)];
  const out: number[] = [];
  for (let k = 0; k < RING_N; k++) out.push(Math.round((x + rx * RING_COS[k]) * 100) / 100, Math.round((y + ry * RING_SIN[k]) * 100) / 100);
  return out;
}

/** The language spoken at a cell (its culture, else the first). */
export function langAt(ctx: SocietyContext, cell: number): Language {
  return ctx.langs[Math.max(0, ctx.reg.culture[cell])] ?? ctx.langs[0];
}

export const cellOf = (ctx: SocietyContext, x: number, y: number): number => cellAt(ctx.g, x, y);

/** Distance (north-south cell units) from every cell to the nearest settlement, and which one. */
export interface SettleField {
  dist: Float64Array;
  nearest: Int32Array;
}

export function settleField(ctx: SocietyContext): SettleField {
  const { g } = ctx;
  const ones = new Float32Array(g.n).fill(1);
  const f = flood(
    g,
    ctx.cells.map((c, k) => ({ cell: c, label: k })),
    ones,
  );
  return { dist: f.dist, nearest: f.label };
}

/** "1 day" / "3 days". */
export const daysText = (d: number): string => `${d} day${d === 1 ? '' : 's'}`;
