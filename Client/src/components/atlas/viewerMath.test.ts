import { describe, expect, it } from 'vitest';
import {
  centreOn,
  clampPan,
  dashSegments,
  declutterLabels,
  detailOutlines,
  fitView,
  labelsAlwaysOn,
  screenToWorld,
  worldToScreen,
  zoomAt,
  formatUnexploredPercent,
  hiddenBannerText,
  hiddenCountsList,
  zoomLimits,
} from './viewerMath';
import { resolveAtlasMapPrefs } from '../../store/useAtlasViewerStore';
import { PIN_GLYPHS } from '../../editor/core/document/pins';
import { PIN_GLYPH_PATHS, pinMarkerSvg, shadeHex } from '../../editor/core/atlas/pinGlyphPaths';

describe('atlas viewer camera', () => {
  it('fits the map centred with a margin', () => {
    const v = fitView({ width: 8000, height: 4000 }, { width: 1048, height: 1048 }, 24);
    expect(v.scale).toBeCloseTo(1000 / 8000);
    expect(v.x).toBeCloseTo(24);
    expect(v.y).toBeCloseTo((1048 - 500) / 2);
  });

  it('zooms about the cursor and clamps to the limits', () => {
    const v = { scale: 0.5, x: 10, y: 20 };
    const at = { x: 300, y: 200 };
    const before = screenToWorld(at, v);
    const z = zoomAt(v, 2, at, { min: 0.1, max: 4 });
    expect(z.scale).toBe(1);
    const after = worldToScreen(before, z);
    expect(after.x).toBeCloseTo(at.x);
    expect(after.y).toBeCloseTo(at.y);
    expect(zoomAt(v, 100, at, { min: 0.1, max: 4 }).scale).toBe(4);
    expect(zoomLimits(0.1)).toEqual({ min: 0.05, max: 4 });
  });

  it('keeps part of the map on screen', () => {
    const c = clampPan({ scale: 1, x: -5000, y: 9000 }, { width: 1000, height: 1000 }, { width: 800, height: 600 }, 80);
    expect(c.x).toBe(80 - 1000);
    expect(c.y).toBe(600 - 80);
    const ok = { scale: 1, x: 0, y: 0 };
    expect(clampPan(ok, { width: 1000, height: 1000 }, { width: 800, height: 600 })).toBe(ok);
  });

  it('centres on a point', () => {
    const v = centreOn({ x: 100, y: 50 }, 2, { width: 400, height: 300 });
    expect(worldToScreen({ x: 100, y: 50 }, v)).toEqual({ x: 200, y: 150 });
  });

  it('turns labels on past 1.75x the fit', () => {
    expect(labelsAlwaysOn(0.1, 0.1)).toBe(false);
    expect(labelsAlwaysOn(0.175, 0.1)).toBe(true);
  });
});

describe('label declutter', () => {
  it('keeps the higher-priority label of an overlapping pair', () => {
    const kept = declutterLabels([
      { id: 'a', x: 0, y: 0, w: 50, h: 10, priority: 1 },
      { id: 'b', x: 20, y: 5, w: 50, h: 10, priority: 2 },
      { id: 'c', x: 300, y: 300, w: 50, h: 10, priority: 0 },
    ]);
    expect([...kept].sort()).toEqual(['b', 'c']);
  });

  it('never lets a label cover a fixed marker, even overlapping markers', () => {
    const kept = declutterLabels([
      { id: '#m1', x: 0, y: 0, w: 20, h: 20, priority: 0, fixed: true },
      { id: '#m2', x: 10, y: 0, w: 20, h: 20, priority: 0, fixed: true },
      { id: 'l1', x: 25, y: 5, w: 40, h: 10, priority: 99 },
      { id: 'l2', x: 40, y: 40, w: 40, h: 10, priority: 1 },
    ]);
    expect(kept.has('#m1') && kept.has('#m2')).toBe(true);
    expect(kept.has('l1')).toBe(false);
    expect(kept.has('l2')).toBe(true);
  });

  it('stays fast and correct for 500 labels', () => {
    const boxes = Array.from({ length: 500 }, (_, i) => ({ id: `p${i}`, x: (i % 25) * 60, y: Math.floor(i / 25) * 20, w: 50, h: 12, priority: i }));
    const t0 = performance.now();
    const kept = declutterLabels(boxes);
    expect(performance.now() - t0).toBeLessThan(50);
    expect(kept.size).toBe(500); // a non-overlapping grid keeps every label
  });
});

describe('dashed outlines', () => {
  it('cuts a square into dashes of the given length', () => {
    const segs = dashSegments([0, 0, 10, 0, 10, 10, 0, 10], 4, 2);
    // perimeter 40, period 6 -> 6 full dashes + a 4 px one
    const total = segs.reduce((s, [ax, ay, bx, by]) => s + Math.hypot(bx - ax, by - ay), 0);
    expect(total).toBeCloseTo(28);
    expect(segs[0]).toEqual([0, 0, 4, 0]);
  });
});

describe('detail outlines', () => {
  it('draws child rects and territory-linked maps once each', () => {
    const out = detailOutlines(
      [
        { id: 'c1', name: 'Port', rect: { x: 10, y: 20, width: 30, height: 40 } },
        { id: 'c2', name: 'No rect', rect: null },
      ],
      [
        { detailProjectId: 'c1', outline: [0, 0, 1, 0, 1, 1] },
        { detailProjectId: 'c3', outline: [0, 0, 5, 0, 5, 5], name: 'Forest' },
        { outline: [0, 0, 5, 0, 5, 5] },
      ],
      (id) => (id === 'c3' ? 'Dark Forest' : undefined),
    );
    expect(out.map((o) => o.projectId)).toEqual(['c1', 'c3']);
    expect(out[0].points).toEqual([10, 20, 40, 20, 40, 60, 10, 60]);
    expect(out[1].name).toBe('Dark Forest');
  });
});

describe('pin glyph art', () => {
  it('has a path for every glyph', () => {
    for (const g of PIN_GLYPHS) expect(PIN_GLYPH_PATHS[g]?.d.length).toBeGreaterThan(10);
  });
  it('builds a marker svg and shades colours', () => {
    const svg = pinMarkerSvg('#b23a2a', 'castle', 30);
    expect(svg).toContain('width="30"');
    expect(svg).toContain('#b23a2a');
    expect(shadeHex('#ffffff', 0.5)).toBe('#808080');
    expect(shadeHex('bad', 0.5)).toBe('bad');
  });
});

describe('atlas viewer prefs', () => {
  it('fills in a legacy record', () => {
    expect(resolveAtlasMapPrefs(undefined)).toEqual({ hiddenGroups: [], showTerritories: true });
    expect(resolveAtlasMapPrefs({ hiddenGroups: ['a', 3 as unknown as string] })).toEqual({ hiddenGroups: ['a'], showTerritories: true });
  });
});

describe('Plan/10 GLB-S3: blackout legend + banner text', () => {
  it('formats the unexplored share without lying at the ends', () => {
    expect(formatUnexploredPercent(0)).toBe('0%');
    expect(formatUnexploredPercent(0.004)).toBe('<1%');
    expect(formatUnexploredPercent(0.4612)).toBe('46%');
    expect(formatUnexploredPercent(0.995)).toBe('>99%');
    expect(formatUnexploredPercent(1)).toBe('100%');
    expect(formatUnexploredPercent(Number.NaN)).toBe('0%');
  });

  it('lists only what is hidden, with plurals', () => {
    const none = { pins: 0, labels: 0, territories: 0, detailMaps: 0 };
    expect(hiddenBannerText(none)).toBeNull();
    expect(hiddenBannerText({ ...none, pins: 3, territories: 1 })).toBe('3 pins and 1 territory are under unexplored land and hidden');
    expect(hiddenBannerText({ ...none, pins: 1 })).toBe('1 pin is under unexplored land and hidden');
    expect(hiddenCountsList({ pins: 2, labels: 1, territories: 4, detailMaps: 1 })).toBe('2 pins, 1 label, 4 territories and 1 detail map');
  });
});
