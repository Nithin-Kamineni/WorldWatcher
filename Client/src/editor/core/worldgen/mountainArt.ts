/** Plan 12 S4 "R4 mountain art from height": where mountain and hill stamps go, read off an
 * elevation sampler (the map's `elevation` layer, R8 0..255 - not only engine worlds).
 *
 *   - Candidates: one per cell of a whole-map jittered grid (`worldCellGrid`, true distance on a
 *     globe) at half the smallest stamp spacing. Each is a hash of (gx, gy, seed): split-free.
 *   - Eligible above `hillMin`; a hill between `hillMin` and `mountainMin`, a mountain above.
 *   - Priority = height x 4 + ridge x 3 (ridge = how far the point stands above the mean of its
 *     four neighbours one spacing away, clamped), then a hash: peaks and ridge lines go first.
 *   - Greedy, Poisson-ish: highest priority first, each kept unless an already kept stamp is
 *     closer than the two stamps' half-spacings summed. A stamp's spacing grows with its scale,
 *     and its scale with its height, so big peaks get room and low hills pack.
 *   - Density (0.25..2) divides the spacing.
 *
 * ORIENTATION RULE (one rule, everywhere): mountain art is assumed to be drawn the common map way -
 * lit from the upper left, its steep shaded face on the RIGHT. A stamp is flipped horizontally
 * when the ground falls away to its LEFT (height rises to the right), so the steep face always
 * points down the local slope; on near-flat ground (|slope| < 3 levels over a spacing) the flip is
 * a hash, so a plateau doesn't read as one repeated sprite. Stamps are never rotated: mountain art
 * is drawn upright. The layer Y-sorts, so nearer peaks overlap farther ones.
 *
 * Integer hashes and polynomial trig only. Pure; tested in `forests.test.ts`. */
import type { PlacedObject } from '../document/objects';
import { hash2 } from '../props/math';
import { cellPoint, worldCellGrid } from './forests';

export const MOUNTAIN_ID_PREFIX = 'wm';
export const MOUNTAIN_MAX_OBJECTS = 60_000;

const SALT_PRIO = 0x3a0e7c01;
const SALT_ASSET = 0x3a0e7c02;
const SALT_FLIP = 0x3a0e7c03;
const SALT_SCALE = 0x3a0e7c04;
const INV32 = 1 / 4294967296;

export interface MountainPlanInput {
  canvas: { width: number; height: number };
  /** Equirect globe map: x wraps, spacing is true distance. */
  sphere: boolean;
  /** Height 0..255 at a canvas point. */
  height: (x: number, y: number) => number;
  /** False = water (the land mask); omitted = everywhere is land. */
  isLand?: (x: number, y: number) => boolean;
  /** u32 */
  seed: number;
  mountains: readonly string[];
  hills: readonly string[];
  /** Anchor spacing of a scale-1 mountain / hill, canvas px. */
  mountainSpacing: number;
  hillSpacing: number;
  /** Heights (0..255) where hills and mountains start. Defaults 56 / 132. */
  hillMin?: number;
  mountainMin?: number;
  /** 0.25..2: divides the spacing. Default 1. */
  density?: number;
  /** Include hills (default true). */
  includeHills?: boolean;
  assetScales?: Readonly<Record<string, number>>;
  maxObjects?: number;
}

export interface MountainPlan {
  objects: PlacedObject[];
  mountains: number;
  hills: number;
  candidates: number;
  capped: boolean;
}

interface Cand {
  x: number;
  y: number;
  gx: number;
  gy: number;
  prio: number;
  mountain: boolean;
  /** 0..1 within its band. */
  t: number;
  slope: number;
  cosLat: number;
}

export function planMountainArt(input: MountainPlanInput): MountainPlan {
  const W = input.canvas.width;
  const H = input.canvas.height;
  const seed = input.seed >>> 0;
  const density = Math.min(2, Math.max(0.25, input.density ?? 1));
  const hillMin = input.hillMin ?? 56;
  const mountainMin = Math.max(hillMin + 1, input.mountainMin ?? 132);
  const wantHills = input.includeHills !== false;
  const mList = input.mountains.length ? input.mountains : input.hills;
  const hList = input.hills.length ? input.hills : input.mountains;
  const mSp = Math.max(2, input.mountainSpacing / density);
  const hSp = Math.max(2, input.hillSpacing / density);
  const empty: MountainPlan = { objects: [], mountains: 0, hills: 0, candidates: 0, capped: false };
  if (!mList.length) return empty;
  const pitch = Math.max(1, Math.min(mSp, wantHills ? hSp : mSp) / 2);
  const g = worldCellGrid(W, H, pitch, input.sphere);
  const wrapX = (x: number) => (input.sphere ? ((x % W) + W) % W : x < 0 ? 0 : x >= W ? W - 1 : x);
  const clampY = (y: number) => (y < 0 ? 0 : y >= H ? H - 1 : y);
  const hAt = (x: number, y: number) => input.height(wrapX(x), clampY(y));
  const cands: Cand[] = [];
  const floor = wantHills ? hillMin : mountainMin;
  for (let gy = 0; gy < g.rows; gy++) {
    const cols = g.cols(gy);
    const c = g.rowCos(gy);
    for (let gx = 0; gx < cols; gx++) {
      const p = cellPoint(g, gx, gy, seed);
      if (p.x >= W || p.y >= H) continue;
      empty.candidates++;
      const h = hAt(p.x, p.y);
      if (h < floor) continue;
      if (input.isLand && !input.isLand(p.x, p.y)) continue;
      const mountain = h >= mountainMin;
      const r = (mountain ? mSp : hSp) * 0.5;
      const rx = input.sphere ? r / Math.max(0.05, c) : r;
      const hl = hAt(p.x - rx, p.y);
      const hr = hAt(p.x + rx, p.y);
      const hu = hAt(p.x, p.y - r);
      const hd = hAt(p.x, p.y + r);
      let ridge = h - (hl + hr + hu + hd) / 4;
      ridge = ridge < -64 ? -64 : ridge > 64 ? 64 : ridge;
      const t = mountain ? (h - mountainMin) / Math.max(1, 255 - mountainMin) : (h - hillMin) / Math.max(1, mountainMin - hillMin);
      cands.push({ x: p.x, y: p.y, gx, gy, prio: Math.round(h * 4 + ridge * 3) * 1048576 + (hash2(gx, gy, seed ^ SALT_PRIO) >>> 12), mountain, t, slope: hr - hl, cosLat: c });
    }
  }
  // Highest priority first; ties by row, then column (a total order: (gx, gy) is unique).
  cands.sort((a, b) => b.prio - a.prio || a.gy - b.gy || a.gx - b.gx);

  // Accepted stamps in a bucket grid of the largest possible footprint.
  const maxScale = 1.35;
  const bucket = Math.max(mSp, hSp) * maxScale;
  const bx = Math.max(1, Math.ceil(W / bucket));
  const by = Math.max(1, Math.ceil(H / bucket));
  const buckets = new Map<number, number[]>();
  const kept: Array<{ x: number; y: number; r: number }> = [];
  const max = input.maxObjects ?? MOUNTAIN_MAX_OBJECTS;
  const seed36 = seed.toString(36);
  const out: PlacedObject[] = [];
  let mountains = 0;
  let hills = 0;
  let capped = false;
  for (const cd of cands) {
    const jitter = (hash2(cd.gx, cd.gy, seed ^ SALT_SCALE) * INV32 - 0.5) * 0.1;
    const scale = cd.mountain ? 0.75 + 0.6 * cd.t + jitter : 0.7 + 0.35 * cd.t + jitter;
    const r = ((cd.mountain ? mSp : hSp) * scale) / 2;
    const cbx = Math.min(bx - 1, Math.floor(cd.x / bucket));
    const cby = Math.min(by - 1, Math.floor(cd.y / bucket));
    // On a globe the canvas distance across a row is stretched by 1 / cos(lat).
    const span = input.sphere ? Math.min(bx, Math.ceil(1 / Math.max(0.05, cd.cosLat)) + 1) : 1;
    let blocked = false;
    for (let dy = -1; dy <= 1 && !blocked; dy++) {
      const yy = cby + dy;
      if (yy < 0 || yy >= by) continue;
      for (let dx = -span; dx <= span && !blocked; dx++) {
        let xx = cbx + dx;
        if (xx < 0 || xx >= bx) {
          if (!input.sphere) continue;
          xx = ((xx % bx) + bx) % bx;
        }
        const list = buckets.get(yy * bx + xx);
        if (!list) continue;
        for (const k of list) {
          const o = kept[k];
          let ddx = Math.abs(o.x - cd.x);
          if (input.sphere && ddx > W / 2) ddx = W - ddx;
          if (input.sphere) ddx *= cd.cosLat;
          const ddy = o.y - cd.y;
          const lim = o.r + r;
          if (ddx * ddx + ddy * ddy < lim * lim) {
            blocked = true;
            break;
          }
        }
      }
    }
    if (blocked) continue;
    if (out.length >= max) {
      capped = true;
      break;
    }
    const key = cby * bx + cbx;
    let list = buckets.get(key);
    if (!list) buckets.set(key, (list = []));
    list.push(kept.length);
    kept.push({ x: cd.x, y: cd.y, r });
    const assets = cd.mountain ? mList : hList;
    const asset = assets[hash2(cd.gx, cd.gy, seed ^ SALT_ASSET) % assets.length];
    const s = Math.round(scale * (input.assetScales?.[asset] ?? 1) * 1000) / 1000;
    const o: PlacedObject = { id: `${MOUNTAIN_ID_PREFIX}${seed36}.${cd.gx.toString(36)}.${cd.gy.toString(36)}`, asset, x: Math.round(cd.x * 16) / 16, y: Math.round(cd.y * 16) / 16 };
    if (s !== 1) o.scale = s;
    if (mountainFlip(cd.slope, hash2(cd.gx, cd.gy, seed ^ SALT_FLIP))) o.flipX = true;
    out.push(o);
    if (cd.mountain) mountains++;
    else hills++;
  }
  return { objects: out, mountains, hills, candidates: empty.candidates, capped };
}

/** The orientation rule (see the header): flip when the height rises to the right (the ground
 * falls away to the left), a hash on near-flat ground. `slope` = height right - height left. */
export function mountainFlip(slope: number, hash: number): boolean {
  if (slope >= 3) return true;
  if (slope <= -3) return false;
  return (hash & 1) === 1;
}

/** Split mountain-category rows into mountains and hills by name / set / tags. Ranges (one stamp
 * covering a whole chain), clouds, volcanoes and masks are left out. */
export function classifyMountainAssets(rows: ReadonlyArray<{ id: string; name: string; set?: string | null; tags?: readonly string[] }>, perKind = 8): { mountains: string[]; hills: string[] } {
  const mountains: string[] = [];
  const hills: string[] = [];
  for (const r of rows) {
    const text = `${r.name} ${r.set ?? ''} ${(r.tags ?? []).join(' ')}`.toLowerCase();
    if (/\brange|cloud|volcan|\bmask\b|crater/.test(text)) continue;
    if (/hill|mound|knoll|hillock|downs\b/.test(text)) {
      if (hills.length < perKind) hills.push(r.id);
    } else if (mountains.length < perKind) mountains.push(r.id);
  }
  return { mountains, hills };
}
