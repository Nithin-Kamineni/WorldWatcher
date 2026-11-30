/** The multi-material texture brush's stroke (Plan/03 §5): turns dabs into weight changes across a
 * texture layer's slot stores, through Editor.beginMultiStroke / strokeStores, so the whole
 * stroke is ONE undo step however many materials it touched.
 *
 * Per tile it keeps the weights as they were when the stroke first reached it (`base`) and the
 * stroke's accumulated coverage (`cov`, 0..65535). Each dab:
 *     d   = falloff(distance) * flow                       (smoothstep tip, hardness = solid core)
 *     cov = cov + (1 - cov) * d                           (flow accumulates...)
 *     t   = cov * opacity                                 (...up to the opacity)
 *     w   = splatPixel(base, k, t)                        (splat.ts: raise k, scale the rest;
 *                                                          inlined over the active slots below)
 * so painting material k over grass lowers grass in the same step, the sum stays <= 255, and
 * scrubbing one spot never goes past the brush's opacity. Erase is k = -1.
 *
 * Pure (no Pixi, no React); writes only through the stores' captured `writeRegion`. */
import type { SparseMaskTiles } from '../../../engine/maskTiles';
import { tileCoords, tileKey } from '../../../engine/maskTiles';
import { sampleDabTip, type DabTip } from '../../../engine/dabTip';
import { SphereCap } from '../../../engine/sphereCap';
import { splatRasterId } from './materials';

export interface SplatDab {
  /** World px. */
  x: number;
  y: number;
  /** World px. */
  radius: number;
  /** 0..1 solid core before the falloff (1 = hard tip). */
  hardness: number;
  /** 0..1 per-dab alpha. */
  flow: number;
  /** Phase 9 custom brush tip (engine/dabTip.ts) in place of the round falloff; cos / sin turn it. */
  tip?: DabTip;
  cos?: number;
  sin?: number;
  /** Plan/10 GLB6: horizontal stretch rx / ry (a round dab on the globe is an ellipse in the
   * equirect image). Absent / 1 = round, byte-identical. */
  stretchX?: number;
  /** Plan/10 GLB-S3: the globe dab - the exact spherical cap (engine/sphereCap.ts) of the layer
   * store's own map size; wins over `stretchX`. */
  sphere?: boolean;
}

/** What the stroke needs from the editor (Editor satisfies it). */
export interface SplatHost {
  readonly raster: ReadonlyMap<string, SparseMaskTiles>;
  strokeStores(fn: (store: (rasterId: string) => SparseMaskTiles) => void): void;
}

/** One dab in mask px (SplatStroke.dabs). */
interface DabShape {
  cx: number;
  cy: number;
  r: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  solid: number;
  fall: number;
  flow: number;
  tip: DabTip | null;
  cos: number;
  sin: number;
  /** Horizontal stretch (1 = round). */
  sx: number;
  /** The globe's exact cap (null = flat / ellipse) and the haversine of r. */
  cap: SphereCap | null;
  hR: number;
}

interface TileState {
  /** Stroke-start bytes per slot (null = nothing there). */
  base: Array<Uint8Array | null>;
  /** Slots this tile writes: those with a base, plus the painted one. */
  active: number[];
  cov: Uint16Array;
}

export class SplatStroke {
  readonly layerId: string;
  /** Slot being painted, or -1 to erase. */
  readonly slot: number;
  readonly slotCount: number;
  readonly opacity: number;
  private readonly host: SplatHost;
  private readonly tiles = new Map<number, TileState>();
  private readonly baseScratch: number[];
  private bufs: Array<Uint8Array<ArrayBuffer>> = [];
  /** Pixels whose coverage moved in the current `dabs` call (one tile at a time). */
  private mark: Uint8Array | null = null;

  constructor(host: SplatHost, layerId: string, slotCount: number, slot: number, opacity: number) {
    this.host = host;
    this.layerId = layerId;
    this.slotCount = slotCount;
    this.slot = slot;
    this.opacity = Math.min(1, Math.max(0, opacity));
    this.baseScratch = new Array(slotCount).fill(0);
  }

  /** Apply one dab. Returns how many tiles it wrote. */
  dab(d: SplatDab): number {
    return this.dabs([d]);
  }

  /** Apply several dabs, in order, as ONE pass (ED3a 2: a fast stroke at fit zoom delivers ~8
   * overlapping dabs per pointer move). Byte-identical to calling `dab` for each in turn:
   *   1. per tile, every dab's coverage is accumulated into `cov` in dab order (the only
   *      order-dependent part), marking the pixels whose coverage moved;
   *   2. then each marked pixel's weights are computed ONCE from its final coverage - the splat
   *      result depends only on the stroke-start `base` and `cov`, so the intermediate values a
   *      per-dab pass wrote were always overwritten - and each tile is read and written once.
   * Returns how many tiles it wrote. */
  dabs(list: readonly SplatDab[]): number {
    if (!list.length) return 0;
    let wrote = 0;
    this.host.strokeStores((open) => {
      // Geometry from the layer's own store (every slot store shares it).
      const geo = open(splatRasterId(this.layerId, this.slot >= 0 ? this.slot : 0));
      const s = geo.scale;
      const ts = geo.tileSize;
      // Each dab in mask px, and the tiles any of them touches (insertion order).
      const shapes: DabShape[] = [];
      const tileKeys = new Set<number>();
      for (const d of list) {
        const cx = d.x * s;
        const cy = d.y * s;
        const r = Math.max(0.5, d.radius * s);
        const sx = d.stretchX !== undefined && d.stretchX > 0 ? d.stretchX : 1;
        const cap = d.sphere ? new SphereCap(cx, cy, r, geo.width * s, geo.height * s) : null;
        const x0 = cap ? Math.max(0, cap.x0) : Math.max(0, Math.floor(cx - r * sx));
        const y0 = cap ? cap.y0 : Math.max(0, Math.floor(cy - r));
        const x1 = cap ? Math.min(geo.maskWidth - 1, cap.x1) : Math.min(geo.maskWidth - 1, Math.ceil(cx + r * sx));
        const y1 = cap ? Math.min(geo.maskHeight - 1, cap.y1) : Math.min(geo.maskHeight - 1, Math.ceil(cy + r));
        if (x1 < x0 || y1 < y0) continue;
        const hard = Math.min(0.999, Math.max(0, d.hardness));
        const solid = r * hard;
        shapes.push({ cx, cy, r, x0, y0, x1, y1, solid, fall: Math.max(1e-6, r - solid), flow: Math.min(1, Math.max(0, d.flow)), tip: d.tip ?? null, cos: d.cos ?? 1, sin: d.sin ?? 0, sx, cap, hR: cap ? cap.havOf(r) : 0 });
        for (let ty = Math.floor(y0 / ts); ty <= Math.floor(y1 / ts); ty++) for (let tx = Math.floor(x0 / ts); tx <= Math.floor(x1 / ts); tx++) tileKeys.add(tileKey(tx, ty));
      }
      if (!shapes.length) return;
      const mark = this.markBuffer(ts * ts);
      const opacity = this.opacity;
      const base = this.baseScratch;

      for (const key of tileKeys) {
        const st = this.tileState(key, ts);
        if (!st.active.length) continue; // erasing where nothing is painted
        const [tx, ty] = tileCoords(key);
        const ox = tx * ts;
        const oy = ty * ts;
        const cov = st.cov;
        // ---- 1. coverage, dab by dab (in order), over this tile only.
        let mx0 = Infinity;
        let my0 = Infinity;
        let mx1 = -1;
        let my1 = -1;
        for (const d of shapes) {
          const ax = Math.max(d.x0, ox);
          const ay = Math.max(d.y0, oy);
          const bx = Math.min(d.x1, ox + ts - 1);
          const by = Math.min(d.y1, oy + ts - 1);
          if (bx < ax || by < ay) continue;
          const { cx, cy, solid, fall, flow, tip, sx, cap } = d;
          const r2 = d.r * d.r;
          if (cap) {
            // The globe (GLB-S3): great-circle distance per pixel, the cap's own bounds.
            for (let y = ay; y <= by; y++) {
              const trow = (y - oy) * ts - ox;
              for (let x = ax; x <= bx; x++) {
                const hv = cap.hav(x, y);
                if (!(hv < d.hR)) continue;
                let a: number;
                if (tip) {
                  const [ex, ey] = cap.offset(x, y);
                  a = sampleDabTip(tip, ex / d.r, ey / d.r, d.cos, d.sin) * flow;
                } else {
                  const dist = cap.distOfHav(hv);
                  a = dist <= solid ? 1 : 1 - (dist - solid) / fall;
                  a = a * a * (3 - 2 * a) * flow;
                }
                if (a <= 0) continue;
                const ti = trow + x;
                const c = cov[ti] / 65535;
                const q = Math.round((c + (1 - c) * a) * 65535);
                if (q === cov[ti]) continue;
                cov[ti] = q;
                if (mark[ti]) continue;
                mark[ti] = 1;
                if (x < mx0) mx0 = x;
                if (x > mx1) mx1 = x;
                if (y < my0) my0 = y;
                if (y > my1) my1 = y;
              }
            }
            continue;
          }
          for (let y = ay; y <= by; y++) {
            const dy = y + 0.5 - cy;
            const dy2 = dy * dy;
            if (dy2 >= r2) continue;
            const trow = (y - oy) * ts - ox;
            // Only the row's chord can be inside (widened by a pixel; the d2 test still decides).
            const half = Math.sqrt(r2 - dy2) * sx;
            const xs = Math.max(ax, Math.floor(cx - 0.5 - half) - 1);
            const xe = Math.min(bx, Math.ceil(cx - 0.5 + half) + 1);
            for (let x = xs; x <= xe; x++) {
              const dx = (x + 0.5 - cx) / sx;
              const d2 = dx * dx + dy2;
              if (d2 >= r2) continue;
              const dist = Math.sqrt(d2);
              let a: number;
              if (tip) a = sampleDabTip(tip, dx / d.r, dy / d.r, d.cos, d.sin) * flow;
              else {
                a = dist <= solid ? 1 : 1 - (dist - solid) / fall;
                a = a * a * (3 - 2 * a) * flow;
              }
              if (a <= 0) continue;
              const ti = trow + x;
              // accumulate() (splat.ts), inlined with the same float operations.
              const c = cov[ti] / 65535;
              const q = Math.round((c + (1 - c) * a) * 65535);
              if (q === cov[ti]) continue;
              cov[ti] = q;
              if (mark[ti]) continue;
              mark[ti] = 1;
              if (x < mx0) mx0 = x;
              if (x > mx1) mx1 = x;
              if (y < my0) my0 = y;
              if (y > my1) my1 = y;
            }
          }
        }
        if (mx1 < 0) continue;
        // ---- 2. weights from the final coverage, once per marked pixel; one read + one write.
        const w = mx1 - mx0 + 1;
        const h = my1 - my0 + 1;
        const stores = st.active.map((j) => open(splatRasterId(this.layerId, j)));
        const bufs = this.buffers(st.active.length, w * h);
        // readRegion leaves missing tiles alone, so clear the reused buffers first.
        stores.forEach((store, i) => store.readRegion(mx0, my0, w, h, bufs[i].fill(0)));
        // The hot loop is `splatPixel` restricted to the active slots (an inactive slot has
        // weight 0 in and out), unrolled so a pixel costs ~50 ns rather than ~250.
        const act = st.active;
        const na = act.length;
        const bases = act.map((j) => st.base[j]);
        const ki = act.indexOf(this.slot);
        for (let y = my0; y <= my1; y++) {
          const trow = (y - oy) * ts - ox;
          const brow = (y - my0) * w - mx0;
          for (let x = mx0; x <= mx1; x++) {
            const ti = trow + x;
            if (!mark[ti]) continue;
            mark[ti] = 0;
            const t = (cov[ti] / 65535) * opacity;
            const keep = 1 - t;
            const bi = brow + x;
            let sum = 0;
            for (let i = 0; i < na; i++) {
              const b = bases[i];
              const v = b ? b[ti] : 0;
              base[i] = v;
              sum += v;
            }
            const norm = sum > 255 ? 255 / sum : 1;
            let others = 0;
            for (let i = 0; i < na; i++) {
              if (i === ki) continue;
              const v = Math.floor(base[i] * norm * keep);
              bufs[i][bi] = v;
              others += v;
            }
            if (ki >= 0) {
              const b = base[ki] * norm;
              bufs[ki][bi] = Math.min(Math.round(b + (255 - b) * t), 255 - others);
            }
          }
        }
        stores.forEach((store, i) => store.writeRegion(mx0, my0, w, h, bufs[i], 'set'));
        wrote++;
      }
    });
    return wrote;
  }

  private markBuffer(size: number): Uint8Array {
    if (!this.mark || this.mark.length < size) this.mark = new Uint8Array(size);
    return this.mark;
  }

  private tileState(key: number, ts: number): TileState {
    let st = this.tiles.get(key);
    if (st) return st;
    const base: Array<Uint8Array | null> = [];
    const active: number[] = [];
    for (let j = 0; j < this.slotCount; j++) {
      const tile = this.host.raster.get(splatRasterId(this.layerId, j))?.getTileByKey(key);
      base.push(tile ? tile.slice() : null);
      if (tile || j === this.slot) active.push(j);
    }
    st = { base, active, cov: new Uint16Array(ts * ts) };
    this.tiles.set(key, st);
    return st;
  }

  private buffers(count: number, size: number): Array<Uint8Array<ArrayBuffer>> {
    if (this.bufs.length < count || this.bufs[0].length < size) {
      const len = Math.max(size, this.bufs[0]?.length ?? 0);
      this.bufs = Array.from({ length: Math.max(count, this.bufs.length) }, () => new Uint8Array(len));
    }
    return this.bufs.map((b) => (b.length === size ? b : b.subarray(0, size)));
  }
}

/** Deterministic dab jitter in -1..1 (x and y) for dab number `i` of a stroke. */
export function jitterOffset(i: number, seed = 0x51a7): [number, number] {
  let h = Math.imul(i | 0, 0x9e3779b1) ^ seed;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return [((h & 0xffff) / 65535) * 2 - 1, (((h >>> 16) & 0xffff) / 65535) * 2 - 1];
}
