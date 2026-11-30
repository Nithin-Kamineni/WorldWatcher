/** The colour brush (Wonderdraft's ground / water colour painter, Plan/03 §5): soft, hard and
 * cloud tips, size, opacity and velocity, painting premultiplied RGBA8 into a 4-channel
 * SparseMaskTiles (paint/colourLayer.ts).
 *
 * HOW A STROKE COMPOSITES. Each stroke keeps, per tile it touched, the tile as it was before the
 * stroke and a 16-bit "stroke coverage" s (0..1). A dab raises s toward its target
 * t = opacity x tip(d):  s += max(0, t - s) x flow.  The pixel is then recomputed from the
 * BEFORE pixel:  paint = colour x s + before x (1 - s),  erase = before x (1 - s).  So:
 *   - opacity is a cap: crossing your own stroke never goes past it (Photoshop / WD behaviour);
 *   - flow 1 makes s = max(s, t) - soft edges stay soft however many dabs overlap;
 *   - flow < 1 builds up toward the cap, more where the brush lingers.
 * Writes go through `store.writeRegion` (the captured primitive), so an open RasterCommand
 * records the before bytes and the stroke is one undo step.
 *
 * VELOCITY (WD's "Brush Velocity", 0..1) is how fast paint builds up, and it is speed
 * sensitive: `velocityFlow(v, dwellMs)` - the per-dab flow - grows with the time the pointer
 * spent per dab. Slow strokes lay down more, fast flicks less; velocity 1 is always full flow
 * (a stroke reaches the opacity cap at once), velocity 0.5 at the reference pace gives 0.5.
 *
 * Tips are generated, not WD's PNGs (never bundled): soft = smoothstep falloff, hard = a solid
 * disc with a 1 mask-px antialiased rim, cloud = soft x world-space fBm (so overlapping dabs
 * share one cloud texture rather than stamping a repeating blob). Pure: no DOM, no Pixi. */
import type { SparseMaskTiles } from '../../../engine/maskTiles';
import { tileKey } from '../../../engine/maskTiles';
import { sampleDabTip, type DabTip } from '../../../engine/dabTip';
import { SphereCap } from '../../../engine/sphereCap';
import { terrainNoise } from '../raster/noise';
import { unpackRgb } from './colourBlend';

export const COLOUR_TIPS = ['soft', 'hard', 'cloud'] as const;
export type ColourTip = (typeof COLOUR_TIPS)[number];

/** Dwell per dab (ms) at which velocity v gives flow v. ~ one 60 Hz pointer sample per dab. */
export const REF_DWELL_MS = 16;

/** Per-dab flow from velocity (0..1) and the ms the pointer spent per dab. */
export function velocityFlow(velocity: number, dwellMs: number = REF_DWELL_MS): number {
  const v = Math.min(1, Math.max(0, velocity));
  if (v >= 1) return 1;
  if (v <= 0) return 0;
  const w = Math.min(8, Math.max(0.25, (Number.isFinite(dwellMs) ? dwellMs : REF_DWELL_MS) / REF_DWELL_MS));
  return 1 - Math.pow(1 - v, w);
}

/** Tip alpha at normalised distance d (0 centre .. 1 rim). `rimPx` = the radius in mask px (the
 * hard tip's antialiasing), `cloud` = 0..1 noise for the cloud tip. */
export function tipAlpha(tip: ColourTip, d: number, rimPx: number, cloud = 0.5): number {
  if (d >= 1) return 0;
  if (tip === 'hard') return Math.min(1, Math.max(0, (1 - d) * rimPx));
  const t = 1 - d;
  const soft = t * t * (3 - 2 * t);
  if (tip === 'soft') return soft;
  // Cloud: the soft falloff broken up by noise; centre denser than the rim.
  const k = Math.min(1, Math.max(0, (cloud - 0.32) * 2.6 + soft * 0.35));
  return soft * k;
}

export interface ColourStrokeOptions {
  mode: 'paint' | 'erase';
  /** 0xRRGGBB */
  colour: number;
  /** 0..1, the stroke's cap. */
  opacity: number;
  tip: ColourTip;
  /** World px. */
  radius: number;
  /** Cloud-tip noise seed (world space, so the cloud is stable across strokes). */
  seed?: number;
  /** Phase 9 custom brush tip (engine/dabTip.ts), in place of `tip`'s round falloff. */
  customTip?: DabTip;
}

interface TileState {
  /** The tile before this stroke (null = it did not exist). */
  before: Uint8Array | null;
  /** Stroke coverage, 0..65535. */
  cov: Uint16Array;
}

export class ColourStroke {
  readonly store: SparseMaskTiles;
  readonly opts: ColourStrokeOptions;
  private readonly tiles = new Map<number, TileState>();
  private readonly rgb: [number, number, number];
  private readonly noise: ((wx: number, wy: number) => number) | null;
  /** Scratch for writeRegion. */
  private buf = new Uint8Array(0);

  constructor(store: SparseMaskTiles, opts: ColourStrokeOptions) {
    if (store.channels !== 4) throw new Error('ColourStroke needs an RGBA (4-channel) store');
    this.store = store;
    this.opts = opts;
    this.rgb = unpackRgb(opts.colour);
    this.noise = opts.tip === 'cloud' ? terrainNoise(opts.seed ?? 0xc10d, Math.max(6, opts.radius * 0.45)) : null;
  }

  /** Stamp one dab at world (x, y) with per-dab `flow` (velocityFlow) and a pressure factor.
   * `stretch` (Plan/10 GLB6) widens it horizontally (rx = r x stretch: a round dab on the globe is
   * an ellipse in the equirect image); `noiseShiftX` moves where the cloud tip samples its noise
   * (a seam copy of a dab, x +- W, samples the original's noise so the cloud is continuous). The
   * defaults are the round dab, byte-identical. `sphere` (Plan/10 GLB-S3) is the globe dab: the
   * exact spherical cap (engine/sphereCap.ts) in place of the ellipse, `stretch` ignored. Returns
   * the keys of the tiles it changed. */
  dab(x: number, y: number, flow = 1, pressure = 1, cos = 1, sin = 0, stretch = 1, noiseShiftX = 0, sphere = false): number[] {
    const st = this.store;
    const s = st.scale;
    const ts = st.tileSize;
    const cx = x * s;
    const cy = y * s;
    const r = Math.max(0.75, this.opts.radius * s);
    const sc = sphere ? new SphereCap(cx, cy, r, st.width * s, st.height * s) : null;
    const hR = sc ? sc.havOf(r) : 0;
    const x0 = sc ? Math.max(0, sc.x0) : Math.max(0, Math.floor(cx - r * stretch));
    const y0 = sc ? sc.y0 : Math.max(0, Math.floor(cy - r));
    const x1 = sc ? Math.min(st.maskWidth - 1, sc.x1) : Math.min(st.maskWidth - 1, Math.ceil(cx + r * stretch));
    const y1 = sc ? Math.min(st.maskHeight - 1, sc.y1) : Math.min(st.maskHeight - 1, Math.ceil(cy + r));
    if (x1 < x0 || y1 < y0 || flow <= 0) return [];
    const cap = Math.min(1, Math.max(0, this.opts.opacity * pressure));
    const f = Math.min(1, flow);
    const changed: number[] = [];
    for (let ty = Math.floor(y0 / ts); ty <= Math.floor(y1 / ts); ty++) {
      for (let tx = Math.floor(x0 / ts); tx <= Math.floor(x1 / ts); tx++) {
        const key = tileKey(tx, ty);
        const ox = tx * ts;
        const oy = ty * ts;
        const ax = Math.max(x0, ox);
        const bx = Math.min(x1, ox + ts - 1);
        const ay = Math.max(y0, oy);
        const by = Math.min(y1, oy + ts - 1);
        let state = this.tiles.get(key);
        if (!state) {
          const existing = st.getTileByKey(key);
          if (!existing && this.opts.mode === 'erase') continue; // nothing to erase here
          state = { before: existing ? existing.slice() : null, cov: new Uint16Array(ts * ts) };
          this.tiles.set(key, state);
        }
        const w = bx - ax + 1;
        const h = by - ay + 1;
        if (this.buf.length < w * h * 4) this.buf = new Uint8Array(w * h * 4);
        const out = this.buf;
        const { before, cov } = state;
        const [cr, cg, cb] = this.rgb;
        const erase = this.opts.mode === 'erase';
        let o = 0;
        for (let py = ay; py <= by; py++) {
          const dy = py + 0.5 - cy;
          const row = (py - oy) * ts - ox;
          for (let px = ax; px <= bx; px++, o += 4) {
            const i = row + px;
            let dx: number;
            let ey = dy;
            let d: number;
            if (sc) {
              // The globe: great-circle distance; a custom tip reads the cap's local east / south.
              const h = sc.hav(px, py);
              d = h < hR ? sc.distOfHav(h) / r : 2;
              if (d < 1 && this.opts.customTip) [dx, ey] = sc.offset(px, py);
              else dx = 0;
            } else {
              dx = (px + 0.5 - cx) / stretch;
              d = Math.sqrt(dx * dx + dy * dy) / r;
            }
            let c = cov[i];
            if (d < 1) {
              const custom = this.opts.customTip;
              const n = !custom && this.noise ? 0.5 + 0.5 * this.noise((px + 0.5) / s - noiseShiftX, (py + 0.5) / s) : 0.5;
              const t = cap * (custom ? sampleDabTip(custom, dx / r, ey / r, cos, sin) : tipAlpha(this.opts.tip, d, r, n)) * 65535;
              if (t > c) {
                c = Math.min(65535, Math.round(c + (t - c) * f));
                cov[i] = c;
              }
            }
            const k = c / 65535;
            const j = i * 4;
            const br = before ? before[j] : 0;
            const bg = before ? before[j + 1] : 0;
            const bb = before ? before[j + 2] : 0;
            const ba = before ? before[j + 3] : 0;
            const keep = 1 - k;
            if (erase) {
              out[o] = Math.round(br * keep);
              out[o + 1] = Math.round(bg * keep);
              out[o + 2] = Math.round(bb * keep);
              out[o + 3] = Math.round(ba * keep);
            } else {
              out[o] = Math.round(cr * k + br * keep);
              out[o + 1] = Math.round(cg * k + bg * keep);
              out[o + 2] = Math.round(cb * k + bb * keep);
              out[o + 3] = Math.round(255 * k + ba * keep);
            }
          }
        }
        const keys = st.writeRegion(ax, ay, w, h, w * h * 4 === out.length ? out : out.subarray(0, w * h * 4), 'set');
        for (const k of keys) changed.push(k);
      }
    }
    return changed;
  }
}

/** Dab spacing as a fraction of the radius. Colour paint is soft, so 0.2 hides the dab steps
 * without the cost of 0.1. */
export const COLOUR_SPACING = 0.2;
