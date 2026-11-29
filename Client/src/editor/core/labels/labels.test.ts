import { afterEach, describe, expect, it } from 'vitest';
import { normalizeLabels, normalizePresets, presetSizePx, presetStyle, type LabelItem } from '../document/labels';
import { frameOf, normalizeOverlays } from '../document/overlays';
import { migrate } from '../document/migrate';
import { createDocument } from '../document/createDocument';
import { mapLabelPresets, themeLabelPresets, WD_LABEL_PRESETS } from '../theme/labelPresets';
import { BUILTIN_THEMES } from '../theme/builtins';
import { VectorIndex } from '../vector/VectorIndex';
import { approximateMetrics, canonicalFamily, fontId, fontMetrics, kernKey, registerFontMetrics, resetFontRegistry, type FontMetrics, type GlyphMetrics } from './fonts';
import { labelHitDistance, labelLayout, layoutWith, shapeLines } from './layout';
import { overlayGeometry, overlayHitDistance, scaleBarLengthPx } from '../overlay/geometry';

afterEach(() => resetFontRegistry());

const label = (over: Partial<LabelItem> = {}): LabelItem => ({ id: 'l1', layer: 'L', text: 'Hello', x: 1000, y: 500, font: 'IM Fell DW Pica', size: 100, colour: '#000000', ...over });

/** A tiny monospace font: every glyph advances 0.5 em, 'AV' kerns -0.1 em. */
function mono(): FontMetrics {
  const glyphs = new Map<number, GlyphMetrics>();
  for (let c = 32; c < 127; c++) glyphs.set(c, c === 32 ? { advance: 0.5 } : { advance: 0.5, plane: { left: 0, top: -0.7, right: 0.5, bottom: 0.2 }, atlas: { x: 0, y: 0, w: 10, h: 10 } });
  return { family: 'IM Fell DW Pica', lineHeight: 1.2, ascender: 0.9, descender: -0.3, glyphs, kerning: new Map([[kernKey(65, 86), -0.1]]), distanceRange: 4, atlasWidth: 256, atlasHeight: 256, atlasEm: 32 };
}

describe('label document', () => {
  it('normalise drops bad entries, omits defaults and clamps; migrate keeps labels + overlays + presets', () => {
    const raw = [
      label({ curve: 3, letterSpacing: 0, lineHeight: 1.2, outline: { width: 4, colour: '#ffffff' } }),
      { ...label(), id: 'l2', text: '   ' }, // blank -> dropped
      { ...label(), id: 'l1' }, // duplicate -> dropped
      { ...label(), id: 'l3', spline: [0, 0, 10] }, // odd spline -> no spline, label kept
    ];
    const out = normalizeLabels(raw);
    expect(out.map((l) => l.id)).toEqual(['l1', 'l3']);
    expect(out[0].curve).toBe(1);
    expect('letterSpacing' in out[0]).toBe(false);
    expect('lineHeight' in out[0]).toBe(false);
    expect(out[1].spline).toBeUndefined();

    const doc = { ...createDocument({ mode: 'atlas', width: 4096, height: 2048 }), labels: raw, overlays: [{ kind: 'frame', id: 'f', layer: 'o', texture: 'celtic_dotted', tint: '#ffffff' }, { kind: 'frame', id: 'f2', layer: 'o', texture: 'x', tint: '#fff' }, { kind: 'nope', id: 'z', layer: 'o' }], labelPresets: [{ id: 'mine', name: 'Mine', font: 'Aladin', size: 20, colour: '#123456' }] };
    const m = migrate(doc);
    expect(m.labels.length).toBe(2);
    expect(m.overlays.map((o) => o.id)).toEqual(['f']); // one frame, unknown kind dropped
    expect(m.labelPresets?.[0].id).toBe('mine');
    // A pre-Phase 6 document gets empty collections and a full grid spec.
    const old = migrate({ ...createDocument({ mode: 'battlemap', width: 2048, height: 2048 }), overlays: undefined, canvas: { width: 2048, height: 2048, grid: { kind: 'square', pxPerSquare: 140 } } });
    expect(old.overlays).toEqual([]);
    expect(old.canvas.grid.hexOrientation).toBe('flat');
    expect(old.canvas.grid.exported).toBe(true);
    expect(old.labelPresets).toBeUndefined();
  });

  it('overlay normalisation: defaults, clamps, trace opacity default', () => {
    const o = normalizeOverlays([
      { kind: 'windrose', id: 'w', layer: 'o', x: 10, y: 10, divisions: 200, innerRadius: 50, outerRadius: 10 },
      { kind: 'trace', id: 't', layer: 'o', assetId: 'a1', cx: 0, cy: 0 },
      { kind: 'scaleBar', id: 's', layer: 'o', x: 0, y: 0, segments: 4, segmentUnits: 25 },
      { kind: 'box', id: 'b', layer: 'o', cx: 5, cy: 5 },
    ]);
    const w = o.find((x) => x.kind === 'windrose')!;
    expect(w.kind === 'windrose' && w.divisions).toBe(64);
    expect(w.kind === 'windrose' && w.outerRadius).toBe(51);
    expect(o.find((x) => x.kind === 'trace')!.opacity).toBe(0.5);
    expect(frameOf(o)).toBeUndefined();
  });
});

describe('presets', () => {
  it('every built-in theme offers the core six, with fonts mapped onto the extracted families', () => {
    for (const t of BUILTIN_THEMES) {
      const ps = themeLabelPresets(t.id);
      expect(ps.slice(0, 6).map((p) => p.id)).toEqual(['country', 'region', 'city', 'town', 'water', 'terrain']);
      for (const p of ps) expect(canonicalFamily(p.font)).toBe(p.font);
    }
    expect(Object.keys(WD_LABEL_PRESETS).length).toBe(9);
  });

  it('a map preset overrides the theme one by id; battlemaps get Room / Area / Note', () => {
    const own = normalizePresets([{ id: 'town', name: 'Town', font: 'Aladin', size: 10, colour: '#ff0000' }]);
    const ps = mapLabelPresets({ mode: 'atlas', themeId: 'adventure', labelPresets: own });
    expect(ps.filter((p) => p.id === 'town').map((p) => p.font)).toEqual(['Aladin']);
    expect(mapLabelPresets({ mode: 'battlemap', themeId: 'none' }).map((p) => p.id)).toEqual(['room', 'area', 'note']);
  });

  it('sizes scale from WD 1920 px to the map', () => {
    expect(presetSizePx({ size: 28 }, { width: 8192, height: 4096 })).toBe(Math.round((28 * 8192) / 1920));
    const s = presetStyle(themeLabelPresets('adventure')[3], { width: 3840, height: 2160 });
    expect(s.size).toBe(56);
    expect(s.outline!.width).toBe(6);
  });
});

describe('fonts', () => {
  it('family names match WD spellings; ids are url-safe', () => {
    expect(canonicalFamily('IM FELL DW Pica')).toBe('IM Fell DW Pica');
    expect(canonicalFamily('Gentium Book Basic Bold')).toBe('Gentium Book Basic');
    expect(canonicalFamily('Comic Sans')).toBe('IM Fell DW Pica');
    expect(fontId('Fredericka the Great')).toBe('fredericka-the-great');
  });

  it('stand-in until real metrics register; registering swaps them', () => {
    expect(fontMetrics('Aladin').approximate).toBe(true);
    registerFontMetrics({ ...mono(), family: 'aladin' });
    expect(fontMetrics('Aladin').approximate).toBe(false);
    expect(approximateMetrics('X').glyphs.get(0x4e2d)?.advance).toBeGreaterThan(0); // any code point
  });
});

describe('layout', () => {
  it('advance, letter spacing and kerning', () => {
    const m = mono();
    const [line] = shapeLines('AVA', m, 100, 0.1);
    // 3 x 50 + kern(-10) + 2 x spacing(10) - no trailing spacing
    expect(line.width).toBeCloseTo(150 - 10 + 20);
    expect(line.chars[1].cx).toBeCloseTo(50 + 10 - 10 + 25);
  });

  it('straight: centred on the anchor, lines stacked, rotation turns the block', () => {
    const m = mono();
    const l = layoutWith(label({ text: 'ab\ncd' }), m);
    expect(l.lines.map((x) => x.width)).toEqual([100, 100]);
    const ys = [...new Set(l.glyphs.map((g) => Math.round(g.y)))];
    expect(ys).toEqual([440, 560]);
    expect(l.glyphs[0].x).toBeCloseTo(1000 - 25);
    const r = layoutWith(label({ text: 'ab', rotation: Math.PI / 2 }), m);
    expect(r.glyphs[0].x).toBeCloseTo(1000);
    expect(r.glyphs[0].y).toBeCloseTo(500 - 25);
  });

  it('arc: + arches up (ends lower than the middle), glyphs turn with the tangent, symmetric', () => {
    const l = layoutWith(label({ text: 'abcdefg', curve: 0.5 }), mono());
    const g = l.glyphs;
    expect(g[3].y).toBeCloseTo(500, 5);
    expect(g[0].y).toBeGreaterThan(g[3].y);
    expect(g[0].rot).toBeLessThan(0);
    expect(g[6].rot).toBeCloseTo(-g[0].rot, 6);
    expect(g[0].x - 1000).toBeCloseTo(-(g[6].x - 1000), 6);
    const sag = layoutWith(label({ text: 'abcdefg', curve: -0.5 }), mono());
    expect(sag.glyphs[0].y).toBeLessThan(sag.glyphs[3].y);
  });

  it('spline: glyphs ride the curve, centred, turned to its tangent', () => {
    const l = layoutWith(label({ text: 'abcd', spline: [-500, 0, 500, 0] }), mono());
    expect(l.glyphs.map((g) => Math.round(g.x))).toEqual([925, 975, 1025, 1075]);
    for (const g of l.glyphs) expect(g.rot).toBeCloseTo(0);
    const down = layoutWith(label({ text: 'ab', spline: [0, -500, 0, 500] }), mono());
    expect(down.glyphs[0].rot).toBeCloseTo(Math.PI / 2);
    expect(down.glyphs[0].y).toBeLessThan(down.glyphs[1].y);
  });

  it('hit test: cells hit, gaps between words hit, far away misses; layout cached per identity', () => {
    const item = label({ text: 'ab cd' });
    const l = labelLayout(item);
    expect(labelLayout(item)).toBe(l);
    expect(labelHitDistance(l, 1000, 500, 0)).toBe(0); // the space in the middle
    expect(labelHitDistance(l, 1000, 900, 4)).toBeNull();
    expect(l.bounds.minX).toBeLessThan(l.textBounds.minX);
  });

  it('a font loading re-lays the label (cache keyed on metrics)', () => {
    const item = label();
    const before = labelLayout(item);
    registerFontMetrics(mono());
    const after = labelLayout(item);
    expect(after).not.toBe(before);
    expect(after.lines[0].width).toBeCloseTo(250);
  });
});

describe('overlay geometry + index', () => {
  const ctx = { canvasWidth: 4000, canvasHeight: 2000, perPixel: 0.5, unit: 'mi' as const };
  it('scale bar length from map units; frame hit only on its margin', () => {
    expect(scaleBarLengthPx({ segments: 4, segmentUnits: 25 }, 0.5)).toBe(200);
    const [frame] = normalizeOverlays([{ kind: 'frame', id: 'f', layer: 'o', texture: 'celtic_dotted', tint: '#ffffff' }]);
    expect(overlayHitDistance(frame, ctx, 5, 5, 2)).toBe(0);
    expect(overlayHitDistance(frame, ctx, 2000, 1000, 2)).toBeNull();
    expect(overlayGeometry(frame, ctx)).toBe(overlayGeometry(frame, ctx));
  });

  it('VectorIndex indexes labels and overlays; labels rank above paths; fonts refresh bounds', () => {
    const doc = {
      paths: [{ id: 'p', layer: 'P', points: [900, 500, 1100, 500], style: 'solid' as const, colour: '#000000', width: 4 }],
      regions: [],
      shapes: [],
      labels: [label()],
      overlays: normalizeOverlays([{ kind: 'compass', id: 'c', layer: 'o', x: 3000, y: 1500, size: 400 }]),
      canvas: { width: 4000, height: 2000, units: { name: 'mi' as const, perPixel: 0.5 } },
    };
    const idx = new VectorIndex();
    idx.attach({ doc, onVector: () => () => undefined });
    expect(idx.size).toBe(3);
    expect(idx.hitTest(1000, 500, 2).map((h) => h.coll)).toEqual(['labels', 'paths']);
    expect(idx.hitTest(3100, 1500, 2).map((h) => h.item.id)).toEqual(['c']);
    const w0 = idx.search({ minX: 0, minY: 0, maxX: 4000, maxY: 2000 }, 'labels')[0];
    registerFontMetrics(mono());
    const w1 = idx.search({ minX: 0, minY: 0, maxX: 4000, maxY: 2000 }, 'labels')[0];
    expect(w1.maxX - w1.minX).not.toBeCloseTo(w0.maxX - w0.minX);
    idx.detach();
  });
});
