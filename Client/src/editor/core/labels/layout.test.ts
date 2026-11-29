/** Label layout (Phase 6 part a): advances, kerning, curved placement, no overlap on the inside of
 * a tight curve, fallback glyphs, the msdf-atlas-gen JSON conversion and the label mesh. */
import { afterEach, describe, expect, it } from 'vitest';
import type { LabelItem } from '../document/labels';
import { fallbackMetrics, kernKey, registerFallbackMetrics, registerFontMetrics, resetFontRegistry, type FontMetrics, type GlyphMetrics } from './fonts';
import { effToArc, innerEdgeLengths, labelLayout, layoutWith, type LabelLayout } from './layout';
import { metricsFromAtlasJson, type MsdfAtlasJson } from './msdfAtlas';
import { buildLabelBuffers, chunkLabels, labelPasses, labelQuadCount, LABEL_FONT_SLOTS, MAX_REACH } from './labelMesh';

afterEach(() => resetFontRegistry());

const label = (over: Partial<LabelItem> = {}): LabelItem => ({ id: 'l1', layer: 'L', text: 'Hello', x: 1000, y: 500, font: 'IM Fell DW Pica', size: 100, colour: '#000000', ...over });

/** Glyph advances: 'M' 0.8 em, 'i' 0.25, space 0.3, everything else 0.5; 'AV' kerns -0.1 em, 'To' -0.05. */
function font(family = 'IM Fell DW Pica', lacking: number[] = []): FontMetrics {
  const glyphs = new Map<number, GlyphMetrics>();
  for (let c = 32; c < 127; c++) {
    if (lacking.includes(c)) continue;
    const advance = c === 77 ? 0.8 : c === 105 ? 0.25 : c === 32 ? 0.3 : 0.5;
    glyphs.set(c, c === 32 ? { advance } : { advance, plane: { left: -0.05, top: -0.8, right: advance + 0.05, bottom: 0.25 }, atlas: { x: c, y: 2 * c, w: 20, h: 30 } });
  }
  const kerning = new Map([
    [kernKey(65, 86), -0.1],
    [kernKey(84, 111), -0.05],
  ]);
  return { family, lineHeight: 1.25, ascender: 0.9, descender: -0.3, glyphs, kerning, distanceRange: 16, atlasWidth: 1024, atlasHeight: 512, atlasEm: 48 };
}

/** Do two convex quads (8 numbers each, in order) overlap by more than `tol` (separating axes)? */
function quadsOverlap(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, tol: number): boolean {
  for (const [q, o] of [
    [a, ao],
    [b, bo],
  ] as const) {
    for (let k = 0; k < 4; k++) {
      const x0 = q[o + 2 * k];
      const y0 = q[o + 2 * k + 1];
      const x1 = q[o + ((2 * k + 2) % 8)];
      const y1 = q[o + ((2 * k + 3) % 8)];
      const len = Math.hypot(x1 - x0, y1 - y0) || 1;
      const nx = -(y1 - y0) / len;
      const ny = (x1 - x0) / len;
      let amin = Infinity;
      let amax = -Infinity;
      let bmin = Infinity;
      let bmax = -Infinity;
      for (let i = 0; i < 4; i++) {
        const pa = a[ao + 2 * i] * nx + a[ao + 2 * i + 1] * ny;
        const pb = b[bo + 2 * i] * nx + b[bo + 2 * i + 1] * ny;
        amin = Math.min(amin, pa);
        amax = Math.max(amax, pa);
        bmin = Math.min(bmin, pb);
        bmax = Math.max(bmax, pb);
      }
      if (amax <= bmin + tol || bmax <= amin + tol) return false;
    }
  }
  return true;
}

/** Overlapping neighbour cells on each line. */
function overlaps(l: LabelLayout, tol: number): number {
  let n = 0;
  for (let i = 1; i < l.glyphs.length; i++) {
    if (l.glyphs[i].line !== l.glyphs[i - 1].line) continue;
    if (quadsOverlap(l.cells, (i - 1) * 8, l.cells, i * 8, tol)) n++;
  }
  return n;
}

describe('glyph advance and kerning', () => {
  it('advances by each glyph, letter spacing and kerning', () => {
    const m = font();
    const l = layoutWith(label({ text: 'MiM', x: 0, y: 0 }), m);
    // widths: 0.8 + 0.25 + 0.8 = 1.85 em = 185 px, centred on x = 0
    expect(l.lines[0].width).toBeCloseTo(185, 6);
    expect(l.glyphs.map((g) => g.x)).toEqual([expect.closeTo(-92.5 + 40, 6), expect.closeTo(-92.5 + 80 + 12.5, 6), expect.closeTo(92.5 - 40, 6)]);
    const spaced = layoutWith(label({ text: 'MiM', x: 0, y: 0, letterSpacing: 0.1 }), m);
    expect(spaced.lines[0].width).toBeCloseTo(185 + 2 * 10, 6); // no trailing spacing
    expect(spaced.glyphs[1].x - spaced.glyphs[0].x).toBeCloseTo(40 + 10 + 12.5, 6);
    // 'AV' kerns -0.1 em = -10 px, 'AX' doesn't.
    const av = layoutWith(label({ text: 'AV', x: 0, y: 0 }), m);
    const ax = layoutWith(label({ text: 'AX', x: 0, y: 0 }), m);
    expect(av.lines[0].width).toBeCloseTo(90, 6);
    expect(ax.lines[0].width).toBeCloseTo(100, 6);
    expect(av.glyphs[1].x - av.glyphs[0].x).toBeCloseTo(40, 6);
    expect(ax.glyphs[1].x - ax.glyphs[0].x).toBeCloseTo(50, 6);
  });

  it('a glyph the font lacks lays out with the fallback font once it has loaded', () => {
    registerFontMetrics(font('IM Fell DW Pica', [77]));
    const item = label({ text: 'iM' });
    const before = labelLayout(item);
    expect(before.glyphs[1].missing).toBe(true);
    expect(before.glyphs[1].fromFallback).toBe(false);
    expect(before.glyphs[1].glyph.advance).toBe(0.5); // the font's '?'
    const fb = font('default');
    registerFallbackMetrics(fb);
    expect(fallbackMetrics()).not.toBeNull();
    const after = labelLayout(item); // same item, cache invalidated by the fallback arriving
    expect(after).not.toBe(before);
    expect(after.glyphs[1].fromFallback).toBe(true);
    expect(after.glyphs[1].glyph.advance).toBe(0.8);
    expect(labelLayout(item)).toBe(after);
  });
});

describe('curved placement', () => {
  it('places glyphs along a spline: on the curve, turned to its tangent, spaced by their advance', () => {
    const m = font();
    // A straight spline along +x: identical to a straight label, centred on the curve's middle.
    const straight = layoutWith(label({ text: 'Hello', x: 0, y: 0, spline: [-300, 0, 300, 0] }), m);
    const flat = layoutWith(label({ text: 'Hello', x: 0, y: 0 }), m);
    straight.glyphs.forEach((g, i) => {
      expect(g.x).toBeCloseTo(flat.glyphs[i].x, 3);
      expect(g.y).toBeCloseTo(0, 6);
      expect(g.rot).toBeCloseTo(0, 6);
    });
    // A vertical spline going down: the text runs down, rotated +90 degrees (clockwise).
    const down = layoutWith(label({ text: 'Hi', x: 0, y: 0, spline: [0, -300, 0, 300] }), m);
    for (const g of down.glyphs) {
      expect(g.x).toBeCloseTo(0, 6);
      expect(g.rot).toBeCloseTo(Math.PI / 2, 6);
    }
    expect(down.glyphs[1].y - down.glyphs[0].y).toBeCloseTo(25 + 12.5, 3);
    // A gentle arch: every glyph sits on the sampled curve and follows its tangent.
    const arch = layoutWith(label({ text: 'Mountains', x: 0, y: 0, spline: [-600, 100, 0, -100, 600, 100] }), m);
    const path = arch.path;
    for (const g of arch.glyphs) {
      let best = Infinity;
      for (let i = 0; i + 3 < path.length; i += 2) {
        const ax = path[i];
        const ay = path[i + 1];
        const ex = path[i + 2] - ax;
        const ey = path[i + 3] - ay;
        const t = Math.max(0, Math.min(1, ((g.x - ax) * ex + (g.y - ay) * ey) / (ex * ex + ey * ey || 1)));
        best = Math.min(best, Math.hypot(g.x - ax - ex * t, g.y - ay - ey * t));
      }
      expect(best).toBeLessThan(0.01);
    }
    // left half rises (rot < 0), right half falls (rot > 0)
    expect(arch.glyphs[0].rot).toBeLessThan(0);
    expect(arch.glyphs[arch.glyphs.length - 1].rot).toBeGreaterThan(0);
  });

  it('inner-edge lengths: a circle shrinks by turn x offset on the inside and grows outside', () => {
    const r = 500;
    const xy: number[] = [];
    for (let i = 0; i <= 180; i++) {
      const a = (i / 180) * Math.PI;
      xy.push(-r * Math.cos(a), -r * Math.sin(a)); // upper half, left to right (clockwise on screen)
    }
    const cum: number[] = [0];
    for (let i = 1; i <= 180; i++) cum.push(cum[i - 1] + Math.hypot(xy[2 * i] - xy[2 * i - 2], xy[2 * i + 1] - xy[2 * i - 1]));
    const L = cum[180];
    // Clockwise turn = toward +n (below, i.e. toward the centre): offset +100 is the inner side.
    const inner = innerEdgeLengths(xy, cum, 100, 100);
    const outer = innerEdgeLengths(xy, cum, -100, -100);
    expect(inner[180] / L).toBeCloseTo(400 / 500, 2);
    expect(outer[180] / L).toBeCloseTo(600 / 500, 2);
    // a cell spanning both sides is measured on its inner edge
    expect(innerEdgeLengths(xy, cum, -100, 100)[180]).toBeCloseTo(inner[180], 6);
    expect(effToArc(inner, cum, inner[90])).toBeCloseTo(cum[90], 6);
    expect(effToArc(inner, cum, -5)).toBe(-5);
    expect(effToArc(inner, cum, inner[180] + 7)).toBeCloseTo(L + 7, 6);
  });

  it('no overlap on the inside of a tight spline curve', () => {
    const m = font();
    // A loop of midline radius ~1.3 em (cell half-height is 0.6 em): very tight.
    const pts: number[] = [];
    const R = 130;
    for (let i = 0; i <= 8; i++) {
      const a = Math.PI + (i / 8) * Math.PI * 1.5;
      pts.push(R * Math.cos(a), R * Math.sin(a));
    }
    // (No kerned pairs: a negative kern overlaps cells by design, even on a straight line.)
    for (const text of ['MMMMMMMMMMMM', 'Wide Mountains', 'Hello World of Iii']) {
      const l = layoutWith(label({ text, x: 0, y: 0, spline: pts }), m);
      expect(overlaps(l, 0.05)).toBe(0);
      // Sanity: the midline spacing really is stretched on the bend (the old placement overlapped).
      const g = l.glyphs;
      const mid = Math.floor(g.length / 2);
      expect(Math.hypot(g[mid].x - g[mid - 1].x, g[mid].y - g[mid - 1].y)).toBeGreaterThan((g[mid].advance + g[mid - 1].advance) / 2 + 1);
    }
    // Bending the other way (text on the outside of the loop) needs no stretch, and still no overlap.
    const rev: number[] = [];
    for (let i = pts.length - 2; i >= 0; i -= 2) rev.push(pts[i], pts[i + 1]);
    expect(overlaps(layoutWith(label({ text: 'MMMMMMMMMMMM', x: 0, y: 0, spline: rev }), m), 0.05)).toBe(0);
  });

  it('no overlap on WD arcs, up and down, one and several lines', () => {
    const m = font();
    for (const curve of [1, 0.6, -1, -0.6]) {
      for (const text of ['MMMM', 'Kingdom of\nthe North', 'AB\nMMMMMMMM\nCD']) {
        const l = layoutWith(label({ text, x: 0, y: 0, curve }), m);
        expect(overlaps(l, 0.05)).toBe(0);
      }
    }
    // curve = 1: the middle line's inner edge spans 180 degrees, so the first and last glyph of a
    // one-line label are turned by about -/+ (90 degrees - half a glyph's angle).
    const half = layoutWith(label({ text: 'MMMMMMMM', x: 0, y: 0, curve: 1 }), m);
    const g = half.glyphs;
    expect(g[0].rot).toBeLessThan(0);
    expect(g[g.length - 1].rot).toBeCloseTo(-g[0].rot, 6);
    expect(g[g.length - 1].rot).toBeGreaterThan(Math.PI / 2 - 0.3);
    expect(g[g.length - 1].rot).toBeLessThan(Math.PI / 2);
  });
});

describe('msdf-atlas-gen JSON', () => {
  const json: MsdfAtlasJson = {
    atlas: { type: 'mtsdf', distanceRange: 16, size: 48, width: 1024, height: 512, yOrigin: 'top' },
    metrics: { emSize: 1, lineHeight: 1.25, ascender: -0.912, descender: 0.338 },
    glyphs: [
      { unicode: 32, advance: 0.214 },
      { unicode: 65, advance: 0.637, planeBounds: { left: -0.166, top: -0.906, right: 0.813, bottom: 0.177 }, atlasBounds: { left: 902.5, top: 253.5, right: 949.5, bottom: 305.5 } },
    ],
    kerning: [{ unicode1: 39, unicode2: 65, advance: -0.033 }],
  };

  it('converts yorigin-top output into our metrics (ascender +, descender -, y down)', () => {
    const m = metricsFromAtlasJson(json, 'Aladin');
    expect(m.ascender).toBeCloseTo(0.912, 6);
    expect(m.descender).toBeCloseTo(-0.338, 6);
    expect(m.glyphs.get(32)).toEqual({ advance: 0.214 });
    const a = m.glyphs.get(65)!;
    expect(a.plane!.top).toBeLessThan(a.plane!.bottom);
    expect(a.atlas).toEqual({ x: 902.5, y: 253.5, w: 47, h: 52 });
    expect(m.kerning.get(kernKey(39, 65))).toBeCloseTo(-0.033, 6);
    expect([m.distanceRange, m.atlasWidth, m.atlasHeight, m.atlasEm]).toEqual([16, 1024, 512, 48]);
  });

  it('yorigin bottom flips the plane and atlas rects to the same thing', () => {
    const bottom: MsdfAtlasJson = {
      ...json,
      atlas: { ...json.atlas, yOrigin: 'bottom' },
      metrics: { ...json.metrics, ascender: 0.912, descender: -0.338 },
      glyphs: [{ unicode: 65, advance: 0.637, planeBounds: { left: -0.166, top: 0.906, right: 0.813, bottom: -0.177 }, atlasBounds: { left: 902.5, top: 512 - 253.5, right: 949.5, bottom: 512 - 305.5 } }],
    };
    const a = metricsFromAtlasJson(json, 'x').glyphs.get(65)!;
    const b = metricsFromAtlasJson(bottom, 'x').glyphs.get(65)!;
    expect(b.plane).toEqual(a.plane);
    expect(b.atlas).toEqual(a.atlas);
  });
});

describe('label mesh', () => {
  it('one quad per drawn glyph per pass, in shadow / glow / outline / fill order, centred on the midline', () => {
    registerFontMetrics(font());
    const item = label({ text: 'A A', x: 0, y: 0, outline: { width: 4, colour: '#ffffff' }, glow: { width: 6, colour: '#ff0000', opacity: 0.5 }, shadow: { dx: 3, dy: 5, blur: 2, colour: '#000000', opacity: 0.4 } });
    expect(labelQuadCount(item)).toBe(2 * 4); // the space draws nothing
    const b = buildLabelBuffers([item], ['IM Fell DW Pica']);
    expect(b.quads).toBe(8);
    const k = (16 * 100) / 48;
    // Pass order via thresholds / softness (aStyle per vertex, 4 vertices per quad).
    const style = (q: number) => Array.from(b.styles.slice(q * 16, q * 16 + 4));
    expect(style(0)).toEqual([expect.closeTo(k, 4), 4, 4, 1]); // shadow: thr = outline, soft = 2 x blur, true SDF
    expect(style(2)).toEqual([expect.closeTo(k, 4), 7, 6, 1]); // glow: outline + glow / 2
    expect(style(4)).toEqual([expect.closeTo(k, 4), 4, 0, 0]); // outline
    expect(style(6)).toEqual([expect.closeTo(k, 4), 0, 0, 0]); // fill
    expect(b.colours[6 * 16 + 3]).toBe(1);
    expect(b.colours[2 * 16 + 3]).toBe(0.5);
    // The fill quad of the first 'A': midEm = -(0.9 - 0.3) / 2 = -0.3 -> y from (-0.8 + 0.3) to (0.25 + 0.3) em.
    const lay = labelLayout(item);
    const gx = lay.glyphs[0].x;
    const fill = b.positions.slice(6 * 8, 6 * 8 + 8);
    expect(fill[0]).toBeCloseTo(gx + (-0.05 - 0.25) * 100, 3);
    expect(fill[1]).toBeCloseTo(-50, 3);
    expect(fill[5]).toBeCloseTo(55, 3);
    // The shadow is the same quad offset by (dx, dy).
    expect(b.positions[0]).toBeCloseTo(fill[0] + 3, 3);
    expect(b.positions[1]).toBeCloseTo(fill[1] + 5, 3);
    // uvs: atlas rect of 'A' (x 65, y 130, 20 x 30) over 1024 x 512
    expect(b.uvs[6 * 8]).toBeCloseTo(65 / 1024, 6);
    expect(b.uvs[6 * 8 + 5]).toBeCloseTo(160 / 512, 6);
    expect(Array.from(b.indices.slice(0, 6))).toEqual([0, 1, 2, 0, 2, 3]);
  });

  it('clamps every pass inside the field band', () => {
    const k = 10;
    const passes = labelPasses(label({ outline: { width: 50, colour: '#ffffff' }, glow: { width: 50, colour: '#ffffff' }, shadow: { dx: 0, dy: 0, blur: 50, colour: '#000000', opacity: 1 } }), k);
    for (const p of passes) expect(p.thr + p.soft / 2).toBeLessThanOrEqual(MAX_REACH * k + 1e-9);
    // outline already fills the band: no glow pass left, the shadow is crisp
    expect(passes.length).toBe(3);
  });

  it('chunks by font and content, and keeps other chunks when one label changes', () => {
    registerFontMetrics(font());
    registerFontMetrics(font('Aladin'));
    const items: LabelItem[] = [];
    for (let i = 0; i < 200; i++) items.push(label({ id: `l${i}`, font: i < 120 ? 'IM Fell DW Pica' : 'Aladin', x: i * 10 }));
    const a = chunkLabels(items);
    expect(a.length).toBeGreaterThan(2);
    // Fonts share a mesh (each chunk lists the atlases it binds, in slot order).
    expect(a.some((c) => c.fonts.length === 2)).toBe(true);
    for (const c of a) expect(c.fonts.slice().sort()).toEqual([...new Set(c.items.map((it) => it.font))].sort());
    const edited = items.slice();
    edited[50] = { ...edited[50], text: 'Changed' };
    const b = chunkLabels(edited);
    const changed = b.filter((c, i) => !a[i] || c.items.length !== a[i].items.length || c.items.some((it, j) => it !== a[i].items[j]));
    expect(changed.length).toBe(1);
  });

  it('a chunk binds at most LABEL_FONT_SLOTS atlases and each vertex names its slot', () => {
    const fams = ['IM Fell DW Pica', 'Aladin', 'Bilbo', 'Lancelot', 'Katibeh', 'Merriweather', 'Metamorphous', 'Marko One', 'Uncial Antiqua', 'Barlow Condensed'];
    for (const f of fams) registerFontMetrics(font(f));
    // Ids chosen so no content boundary falls inside: only the slot cap splits.
    const items = fams.map((f, i) => label({ id: `x${i}`, font: f }));
    const chunks = chunkLabels(items);
    for (const c of chunks) expect(c.fonts.length).toBeLessThanOrEqual(LABEL_FONT_SLOTS);
    expect(chunks.reduce((n, c) => n + c.items.length, 0)).toBe(fams.length);
    const c = chunks.find((ch) => ch.fonts.length > 1)!;
    const b = buildLabelBuffers(c.items, c.fonts);
    const slots = new Set<number>();
    for (let v = 0; v < b.quads * 4; v++) slots.add(Math.floor(b.styles[v * 4 + 3] / 2));
    expect([...slots].sort()).toEqual(c.fonts.map((_, i) => i));
  });
});
