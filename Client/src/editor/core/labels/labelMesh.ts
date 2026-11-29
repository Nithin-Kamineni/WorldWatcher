/** Label batching for the GPU (Phase 6). Pure; the Pixi side is render/LabelRenderer.ts, the
 * shader engine/shaders/msdf.ts.
 *
 * CHUNKS: a labels layer's labels draw in `compareZ` order, merged into meshes of consecutive
 * labels (one draw call each). A mesh binds up to LABEL_FONT_SLOTS atlases and every vertex names
 * its slot, so labels in different fonts - which interleave freely in z / id order - still batch
 * (splitting on font made ~one mesh per label). Boundaries are content-defined like the paths'
 * (vector/pathBatch.ts): a chunk ends after a label whose id hashes to 0 mod LABEL_CHUNK_SPREAD,
 * when it would need one atlas too many, or at the vertex cap - so an edit rebuilds the chunk it
 * touched and keeps every other mesh. Fonts whose atlas hasn't loaded make no quads (their
 * stand-in metrics have no atlas rects) and take no slot.
 *
 * QUADS: one per glyph per PASS, a label's passes in painter's order - shadow, glow, outline,
 * fill - each pass over all of the label's glyphs, so a label's outline never covers its own
 * neighbouring letters' fill. The glyph quad in the glyph's local frame (origin on the line's
 * midline at the advance centre, layout.ts) spans
 *   x: (plane.left - advance / 2) * size .. (plane.right - advance / 2) * size
 *   y: (plane.top - midEm) * size .. (plane.bottom - midEm) * size,  midEm = -(ascender + descender) / 2
 * (em units, y down from the baseline; the label font's ascender / descender even for a glyph
 * drawn from the fallback font, since the frame is the label's line). */
import { compareZ } from '../document/vector';
import type { LabelItem, LabelStroke } from '../document/labels';
import { idHash, hexRgb } from '../vector/pathBatch';
import { labelLayout, type LabelLayout, type PlacedGlyph } from './layout';
import { FALLBACK_FONT_ID, canonicalFamily, type FontMetrics } from './fonts';

export const LABEL_CHUNK_SPREAD = 32;
/** Atlases one mesh can bind (engine/shaders/msdf.ts uFont0..7; the fallback font takes a slot
 * only in chunks that draw a glyph from it). */
export const LABEL_FONT_SLOTS = 8;
export const LABEL_CHUNK_MAX_VERTICES = 65536;
/** A pass may reach at most this fraction of the field's half range (it saturates past 0.5). */
export const MAX_REACH = 0.47;

/** aStyle.w = FLAG_TRUE_SDF (+1) + 2 x atlas slot (engine/shaders/msdf.ts). */
export const FLAG_TRUE_SDF = 1;

export interface LabelChunk {
  /** The atlases the chunk binds, in slot order: canonical families, `FALLBACK_FONT_ID` for the
   * fallback font. */
  fonts: string[];
  items: LabelItem[];
  vertices: number;
}

/** The atlases one label draws from (its family; the fallback if any glyph comes from it). */
export function labelAtlases(item: LabelItem, layout: LabelLayout = labelLayout(item)): string[] {
  let own = false;
  let fb = false;
  for (const g of layout.glyphs) {
    if (!g.glyph.plane || !g.glyph.atlas) continue;
    if (g.fromFallback) fb = true;
    else own = true;
  }
  const out: string[] = [];
  if (own) out.push(canonicalFamily(item.font));
  if (fb) out.push(FALLBACK_FONT_ID);
  return out;
}

/** Quads (passes x drawn glyphs) one label needs. */
export function labelQuadCount(item: LabelItem, layout: LabelLayout = labelLayout(item)): number {
  let drawn = 0;
  for (const g of layout.glyphs) if (g.glyph.plane && g.glyph.atlas) drawn++;
  return drawn * passCount(item);
}

function passCount(item: LabelItem): number {
  return 1 + (item.outline ? 1 : 0) + (item.glow ? 1 : 0) + (item.shadow ? 1 : 0);
}

/** Split `sorted` (one layer, in draw order) into chunks. */
export function chunkLabels(sorted: readonly LabelItem[]): LabelChunk[] {
  const out: LabelChunk[] = [];
  let cur: LabelChunk | null = null;
  let closeAfter = false;
  for (const it of sorted) {
    const lay = labelLayout(it);
    const verts = labelQuadCount(it, lay) * 4;
    if (verts === 0) continue;
    const need = labelAtlases(it, lay);
    const extra = cur ? need.filter((f) => !cur!.fonts.includes(f)).length : 0;
    if (!cur || closeAfter || cur.fonts.length + extra > LABEL_FONT_SLOTS || cur.vertices + verts > LABEL_CHUNK_MAX_VERTICES) {
      cur = { fonts: [], items: [], vertices: 0 };
      out.push(cur);
    }
    for (const f of need) if (!cur.fonts.includes(f)) cur.fonts.push(f);
    cur.items.push(it);
    cur.vertices += verts;
    closeAfter = idHash(it.id) % LABEL_CHUNK_SPREAD === 0;
  }
  return out;
}

/** `items` sorted into draw order (z, then id), without touching the input. */
export function sortLabels(items: readonly LabelItem[]): LabelItem[] {
  return [...items].sort(compareZ);
}

export interface LabelBuffers {
  positions: Float32Array;
  uvs: Float32Array;
  /** Straight rgb + alpha per vertex. */
  colours: Float32Array;
  /** k, threshold, softness, flags per vertex (engine/shaders/msdf.ts aStyle). */
  styles: Float32Array;
  indices: Uint32Array;
  quads: number;
}

interface Pass {
  rgb: [number, number, number];
  alpha: number;
  /** Image px. */
  thr: number;
  soft: number;
  trueSdf: boolean;
  dx: number;
  dy: number;
}

/** The passes of one label for a field of `k` image px per field unit, clamped into the band the
 * field can represent (thr + soft / 2 <= MAX_REACH x k). */
export function labelPasses(item: LabelItem, k: number): Pass[] {
  const reach = MAX_REACH * k;
  const op = item.opacity ?? 1;
  const out: Pass[] = [];
  const o = item.outline ? Math.min(item.outline.width, reach) : 0;
  const stroke = (s: LabelStroke) => ({ rgb: hexRgb(s.colour), alpha: (s.opacity ?? 1) * op });
  if (item.shadow) {
    const sh = item.shadow;
    const b = Math.max(0, Math.min(sh.blur, reach - o));
    out.push({ rgb: hexRgb(sh.colour), alpha: sh.opacity * op, thr: o, soft: 2 * b, trueSdf: b > 0, dx: sh.dx, dy: sh.dy });
  }
  if (item.glow) {
    const g = Math.min(item.glow.width, reach - o);
    if (g > 0) out.push({ ...stroke(item.glow), thr: o + g / 2, soft: g, trueSdf: true, dx: 0, dy: 0 });
  }
  if (item.outline && o > 0) out.push({ ...stroke(item.outline), thr: o, soft: 0, trueSdf: false, dx: 0, dy: 0 });
  out.push({ rgb: hexRgb(item.colour), alpha: op, thr: 0, soft: 0, trueSdf: false, dx: 0, dy: 0 });
  return out;
}

/** One mesh's buffers for `items` (in order; later labels draw over earlier ones). `fonts` is the
 * chunk's slot order (`LabelChunk.fonts`); glyphs drawn from the fallback font index its slot and
 * the fallback metrics each layout was made with. */
export function buildLabelBuffers(items: readonly LabelItem[], fonts: readonly string[]): LabelBuffers {
  let quads = 0;
  for (const it of items) quads += labelQuadCount(it);
  const positions = new Float32Array(quads * 8);
  const uvs = new Float32Array(quads * 8);
  const colours = new Float32Array(quads * 16);
  const styles = new Float32Array(quads * 16);
  const indices = new Uint32Array(quads * 6);
  let q = 0;
  for (const it of items) {
    const lay = labelLayout(it);
    const m = lay.metrics;
    const fallback: FontMetrics | null = lay.fallback;
    const size = lay.scale;
    const midEm = -(m.ascender + m.descender) / 2;
    const drawn: PlacedGlyph[] = lay.glyphs.filter((g) => g.glyph.plane && g.glyph.atlas);
    if (!drawn.length) continue;
    const kOwn = (m.distanceRange * size) / Math.max(1, m.atlasEm);
    const kFb = fallback ? (fallback.distanceRange * size) / Math.max(1, fallback.atlasEm) : kOwn;
    // The passes are computed with the label font's k (the fallback's is the same build).
    const passes = labelPasses(it, kOwn);
    const ownSlot = Math.max(0, fonts.indexOf(canonicalFamily(it.font)));
    const fbSlot = Math.max(0, fonts.indexOf(FALLBACK_FONT_ID));
    for (const p of passes) {
      for (const g of drawn) {
        const fb = !!g.fromFallback && !!fallback;
        const src = fb ? fallback! : m;
        const k = fb ? kFb : kOwn;
        const pl = g.glyph.plane!;
        const at = g.glyph.atlas!;
        const half = g.glyph.advance / 2;
        const x0 = (pl.left - half) * size;
        const x1 = (pl.right - half) * size;
        const y0 = (pl.top - midEm) * size;
        const y1 = (pl.bottom - midEm) * size;
        const c = Math.cos(g.rot);
        const s = Math.sin(g.rot);
        const ox = g.x + p.dx;
        const oy = g.y + p.dy;
        const o = q * 8;
        // TL, TR, BR, BL
        corner(positions, o, ox, oy, x0, y0, c, s);
        corner(positions, o + 2, ox, oy, x1, y0, c, s);
        corner(positions, o + 4, ox, oy, x1, y1, c, s);
        corner(positions, o + 6, ox, oy, x0, y1, c, s);
        const iw = 1 / Math.max(1, src.atlasWidth);
        const ih = 1 / Math.max(1, src.atlasHeight);
        const u0 = at.x * iw;
        const u1 = (at.x + at.w) * iw;
        const v0 = at.y * ih;
        const v1 = (at.y + at.h) * ih;
        uvs[o] = u0;
        uvs[o + 1] = v0;
        uvs[o + 2] = u1;
        uvs[o + 3] = v0;
        uvs[o + 4] = u1;
        uvs[o + 5] = v1;
        uvs[o + 6] = u0;
        uvs[o + 7] = v1;
        const flags = (p.trueSdf ? FLAG_TRUE_SDF : 0) + 2 * (fb ? fbSlot : ownSlot);
        for (let v = 0; v < 4; v++) {
          const ci = (q * 4 + v) * 4;
          colours[ci] = p.rgb[0];
          colours[ci + 1] = p.rgb[1];
          colours[ci + 2] = p.rgb[2];
          colours[ci + 3] = p.alpha;
          styles[ci] = k;
          styles[ci + 1] = p.thr;
          styles[ci + 2] = p.soft;
          styles[ci + 3] = flags;
        }
        const ii = q * 6;
        const b = q * 4;
        indices[ii] = b;
        indices[ii + 1] = b + 1;
        indices[ii + 2] = b + 2;
        indices[ii + 3] = b;
        indices[ii + 4] = b + 2;
        indices[ii + 5] = b + 3;
        q++;
      }
    }
  }
  return { positions, uvs, colours, styles, indices, quads: q };
}

function corner(out: Float32Array, o: number, x: number, y: number, lx: number, ly: number, c: number, s: number): void {
  out[o] = x + lx * c - ly * s;
  out[o + 1] = y + lx * s + ly * c;
}
