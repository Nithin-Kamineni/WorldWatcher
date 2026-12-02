import { describe, expect, it } from 'vitest';
import {
  boxCorners,
  boxFacts,
  boxForRung,
  boxOutline,
  childSizeFor,
  clampBox,
  drawBox,
  fitBarRungs,
  formatBoxSize,
  formatZoom,
  goodZone,
  moveBox,
  pickerRungs,
  pickerSpace,
  placeOutline,
  pointInPolygon,
  resizeBox,
  svgPoints,
} from './areaPicker';
import { MAX_FRAME_LAT, NOMINAL_EQUATOR_KM, pxToLonLat } from './geoFrame';
import { placeKm } from './realPlaces';
import { fitFor, rung } from './scaleLadder';

const globe = pickerSpace({ width: 8192, height: 4096, projection: 'equirect' });
const flatKm = pickerSpace({ width: 4000, height: 3000, units: { name: 'km', perPixel: 2 } });
const flatPx = pickerSpace({ width: 4096, height: 2048 });

const widthPx = (pts: Array<{ x: number }>) => Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x));

describe('areaPicker', () => {
  it('a globe box is true km: wider in px near the poles, same km', () => {
    const eq = boxOutline(globe, { cx: 4096, cy: 2048, w: 1000, h: 800 });
    const north = boxOutline(globe, { cx: 4096, cy: 4096 * (30 / 180), w: 1000, h: 800 }); // 60 N
    const k = NOMINAL_EQUATOR_KM / 8192;
    expect(widthPx(eq)).toBeCloseTo(1000 / k, -1);
    expect(widthPx(north) / widthPx(eq)).toBeGreaterThan(1.9);
    const f = boxFacts(globe, { cx: 4096, cy: 4096 * (30 / 180), w: 1000, h: 800 }, 'kingdom');
    expect(f.widthKm).toBe(1000);
    expect(Math.round(f.lat!)).toBe(60);
  });

  it('clamps off the poles and away from the date line', () => {
    const b = clampBox(globe, { cx: 10, cy: 5, w: 2000, h: 2000 });
    const { lat } = pxToLonLat(b.cx, b.cy, 8192, 4096);
    expect(lat + 1000 / (NOMINAL_EQUATOR_KM / 360)).toBeLessThanOrEqual(MAX_FRAME_LAT + 1e-6);
    const o = boxOutline(globe, b);
    expect(Math.min(...o.map((p) => p.x))).toBeGreaterThanOrEqual(-1e-6);
    const e = boxOutline(globe, clampBox(globe, { cx: 8190, cy: 2048, w: 3000, h: 1000 }));
    expect(Math.max(...e.map((p) => p.x))).toBeLessThanOrEqual(8192 + 1e-6);
  });

  it('flat boxes stay inside the canvas and keep a minimum size', () => {
    const b = clampBox(flatKm, { cx: 3990, cy: 10, w: 400, h: 300 });
    const o = boxOutline(flatKm, b);
    expect(Math.max(...o.map((p) => p.x))).toBeCloseTo(4000);
    expect(Math.min(...o.map((p) => p.y))).toBeCloseTo(0);
    expect(clampBox(flatPx, { cx: 100, cy: 100, w: 3, h: 3 }).w).toBe(64);
  });

  it('move, draw and resize', () => {
    const b = { cx: 1000, cy: 1000, w: 400, h: 200 };
    expect(moveBox(flatKm, b, 50, -20)).toEqual({ cx: 1050, cy: 980, w: 400, h: 200 });
    const d = drawBox(flatKm, { x: 100, y: 100 }, { x: 300, y: 200 });
    expect(d).toEqual({ cx: 200, cy: 150, w: 400, h: 200 });
    // Shift keeps the aspect: the bigger side wins, the anchor stays.
    const r = resizeBox(flatKm, b, 2, { x: 1300, y: 1050 }, true);
    expect(r.w / r.h).toBeCloseTo(2);
    expect(boxCorners(flatKm, r)[0]).toEqual(boxCorners(flatKm, b)[0]);
    // Free resize on a globe: the opposite corner stays (close - sinusoidal shear is small).
    const g = { cx: 4096, cy: 1400, w: 900, h: 600 };
    const tl = boxCorners(globe, g)[0];
    const g2 = resizeBox(globe, g, 2, { x: boxCorners(globe, g)[2].x + 40, y: boxCorners(globe, g)[2].y + 30 }, false);
    expect(g2.w).toBeGreaterThan(900);
    const tl2 = boxCorners(globe, g2)[0];
    expect(Math.hypot(tl2.x - tl.x, tl2.y - tl.y)).toBeLessThan(6);
  });

  it('chips place the recommended size, keeping the aspect', () => {
    const k = boxForRung(globe, rung('kingdom'), { x: 4096, y: 1500 }, null);
    expect(Math.max(k.w, k.h)).toBe(900);
    const p = boxForRung(globe, rung('province'), { x: k.cx, y: k.cy }, k);
    expect(p.w / p.h).toBeCloseTo(k.w / k.h);
    expect(fitFor(rung('kingdom'), Math.max(k.w, k.h)).verdict).toBe('good');
  });

  it('facts: child size, km per px, zoom, mode, frame', () => {
    const f = boxFacts(globe, { cx: 4096, cy: 2048, w: 1180, h: 820 }, 'kingdom');
    expect(f.child).toEqual({ width: 8192, height: 5693 });
    expect(f.childKmPerPx).toBeCloseTo(1180 / 8192, 6);
    expect(f.zoom).toBeCloseTo(NOMINAL_EQUATOR_KM / 8192 / (1180 / 8192), 3);
    expect(f.mode).toBe('refine');
    expect(f.frame!.childWidth).toBe(8192);
    expect(f.rect.width).toBeGreaterThan(200);
    expect(formatBoxSize(f)).toBe('1,180 × 820 km');
    const town = boxFacts(globe, { cx: 4096, cy: 2048, w: 1, h: 0.7 }, 'town');
    expect(town.child.width).toBe(4096);
    expect(town.mode).toBe('context');
    expect(childSizeFor({ w: 1000, h: 10 }, 8192).height).toBe(256);
    expect(formatZoom(34.4)).toBe('34×');
    expect(formatZoom(2)).toBe('2×');
  });

  it('flat maps without a scale work in px', () => {
    const f = boxFacts(flatPx, { cx: 500, cy: 500, w: 1000, h: 500 }, null);
    expect(f.widthKm).toBeNull();
    expect(formatBoxSize(f)).toBe('1,000 × 500 px');
    expect(f.zoom).toBeCloseTo(8192 / 1000);
    expect(f.rect).toEqual({ x: 0, y: 250, width: 1000, height: 500 });
  });

  it('offers rungs smaller than the parent, bars for the picked one and its neighbours', () => {
    expect(pickerRungs(globe).map((r) => r.id)).toEqual(['continent', 'kingdom', 'province', 'city', 'town']);
    expect(pickerRungs(flatKm).map((r) => r.id)).toEqual(['continent', 'kingdom', 'province', 'city', 'town']);
    const region = pickerSpace({ width: 4000, height: 3000, units: { name: 'km', perPixel: 0.5 } }); // 2,000 km
    expect(pickerRungs(region).map((r) => r.id)).toEqual(['kingdom', 'province', 'city', 'town']);
    expect(fitBarRungs(pickerRungs(globe), 'kingdom').map((r) => r.id)).toEqual(['continent', 'kingdom', 'province']);
    expect(fitBarRungs(pickerRungs(globe), 'continent').map((r) => r.id)).toEqual(['continent', 'kingdom']);
    const z = goodZone(rung('kingdom'));
    expect(fitFor(rung('kingdom'), 400).position).toBeCloseTo(z.from);
    expect(fitFor(rung('kingdom'), 1500).position).toBeCloseTo(z.to);
  });

  it('a real place is centred in the box at the same scale', () => {
    const place = placeKm('france')!;
    expect(place).toBeTruthy();
    const b = { cx: 4096, cy: 2048, w: 1180, h: 820 };
    const rings = placeOutline(globe, b, place);
    const k = NOMINAL_EQUATOR_KM / 8192;
    const all = rings.flat();
    expect(widthPx(all) * k).toBeCloseTo(place.widthKm, -1);
    const flat = placeOutline(flatKm, { cx: 1000, cy: 1000, w: 1180, h: 820 }, place).flat();
    expect(widthPx(flat) * 2).toBeCloseTo(place.widthKm, 3);
  });

  it('point in polygon and svg points', () => {
    const sq = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    expect(pointInPolygon({ x: 5, y: 5 }, sq)).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, sq)).toBe(false);
    expect(svgPoints(sq, (p) => (p.x > 5 ? null : { x: p.x * 2, y: p.y }))).toBe('0.0,0.0 0.0,10.0');
  });
});
