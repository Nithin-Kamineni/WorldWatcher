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
import { tileKey } from '../../../engine/maskTiles';
import { accumulate } from './splat';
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
}

/** What the stroke needs from the editor (Editor satisfies it). */
export interface SplatHost {
  readonly raster: ReadonlyMap<string, SparseMaskTiles>;
  strokeStores(fn: (store: (rasterId: string) => SparseMaskTiles) => void): void;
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
    let wrote = 0;
    this.host.strokeStores((open) => {
      // Geometry from the layer's own store (every slot store shares it).
      const geo = open(splatRasterId(this.layerId, this.slot >= 0 ? this.slot : 0));
      const s = geo.scale;
      const ts = geo.tileSize;
      const cx = d.x * s;
      const cy = d.y * s;
      const r = Math.max(0.5, d.radius * s);
      const x0 = Math.max(0, Math.floor(cx - r));
      const y0 = Math.max(0, Math.floor(cy - r));
      const x1 = Math.min(geo.maskWidth - 1, Math.ceil(cx + r));
      const y1 = Math.min(geo.maskHeight - 1, Math.ceil(cy + r));
      if (x1 < x0 || y1 < y0) return;
      const hard = Math.min(0.999, Math.max(0, d.hardness));
      const solid = r * hard;
      const fall = Math.max(1e-6, r - solid);
      const flow = Math.min(1, Math.max(0, d.flow));
      const opacity = this.opacity;
      const base = this.baseScratch;

      for (let ty = Math.floor(y0 / ts); ty <= Math.floor(y1 / ts); ty++) {
        for (let tx = Math.floor(x0 / ts); tx <= Math.floor(x1 / ts); tx++) {
          const key = tileKey(tx, ty);
          const st = this.tileState(key, ts);
          if (!st.active.length) continue; // erasing where nothing is painted
          const ox = tx * ts;
          const oy = ty * ts;
          const ax = Math.max(x0, ox);
          const ay = Math.max(y0, oy);
          const bx = Math.min(x1, ox + ts - 1);
          const by = Math.min(y1, oy + ts - 1);
          const w = bx - ax + 1;
          const h = by - ay + 1;
          // Start from what is there now; only pixels under the dab change.
          const stores = st.active.map((j) => open(splatRasterId(this.layerId, j)));
          const bufs = this.buffers(st.active.length, w * h);
          // readRegion leaves missing tiles alone, so clear the reused buffers first.
          stores.forEach((store, i) => store.readRegion(ax, ay, w, h, bufs[i].fill(0)));
          let touched = false;
          // The hot loop is `splatPixel` restricted to the active slots (an inactive slot has
          // weight 0 in and out), unrolled so a dab costs ~50 ns/px rather than ~250.
          const act = st.active;
          const na = act.length;
          const bases = act.map((j) => st.base[j]);
          const ki = act.indexOf(this.slot);
          const r2 = r * r;
          const cov = st.cov;
          for (let y = ay; y <= by; y++) {
            const dy = y + 0.5 - cy;
            const dy2 = dy * dy;
            const trow = (y - oy) * ts - ox;
            const brow = (y - ay) * w - ax;
            for (let x = ax; x <= bx; x++) {
              const dx = x + 0.5 - cx;
              const d2 = dx * dx + dy2;
              if (d2 >= r2) continue;
              const dist = Math.sqrt(d2);
              let a = dist <= solid ? 1 : 1 - (dist - solid) / fall;
              a = a * a * (3 - 2 * a) * flow;
              if (a <= 0) continue;
              const ti = trow + x;
              const q = Math.round(accumulate(cov[ti] / 65535, a) * 65535);
              if (q === cov[ti]) continue;
              cov[ti] = q;
              const t = (q / 65535) * opacity;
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
              touched = true;
            }
          }
          if (!touched) continue;
          stores.forEach((store, i) => store.writeRegion(ax, ay, w, h, bufs[i], 'set'));
          wrote++;
        }
      }
    });
    return wrote;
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
