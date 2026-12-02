import { describe, expect, it } from 'vitest';
import { frameBounds, frameChildToParent, frameParentToChild, frameRows, makeGlobeFrame, parentKmPerPx, rectKm, formatLatLon, lonLatToPx } from './geoFrame';
import { resampleRows, resampleTiles, hashBytes, type ResampleSource } from './detailResample';
import { tileKey } from '../../../engine/maskTiles';
import { aboutText, defaultPlaceFor, fitsText, placeKm, REAL_PLACES } from './realPlaces';
import { bestRung, childRungs, fitAdvice, fitFor, modeForZoom, rung } from './scaleLadder';

const globe = { width: 8192, height: 4096, projection: 'equirect' as const };

describe('geoFrame', () => {
  it('a globe without units is the nominal Earth', () => {
    expect(parentKmPerPx(globe)).toBeCloseTo(40075 / 8192, 6);
    expect(parentKmPerPx({ width: 1000, height: 1000 })).toBeNull();
    expect(parentKmPerPx({ width: 1000, height: 1000, units: { name: 'mi', perPixel: 1 } })).toBeCloseTo(1.609344, 6);
  });

  it('round-trips child <-> parent', () => {
    const c = lonLatToPx(12, 38, globe.width, globe.height);
    const f = makeGlobeFrame(globe, c, 1180, 820, { width: 8192, height: 5693 });
    for (const [u, v] of [
      [0, 0],
      [4096, 2846],
      [8000, 5600],
      [1234, 4567],
    ]) {
      const p = frameChildToParent(f, u, v);
      const q = frameParentToChild(f, p.x, p.y);
      expect(q.x).toBeCloseTo(u, 6);
      expect(q.y).toBeCloseTo(v, 6);
    }
    // the centre lands where it was asked
    const m = frameChildToParent(f, 4096, 5693 / 2);
    expect(m.x).toBeCloseTo(c.x, 6);
    expect(m.y).toBeCloseTo(c.y, 6);
  });

  it('fixes the 60-degree stretch: a square box at 60N is twice as wide in parent px, not in the child', () => {
    const c = lonLatToPx(0, 60, globe.width, globe.height);
    const f = makeGlobeFrame(globe, c, 1000, 1000, { width: 8192, height: 8192 });
    const b = frameBounds(f);
    // ~1000 km tall = 1000 / (40075/8192) px; the width in parent px ~2x that at cos 60 = 0.5
    const hPx = 1000 / (40075 / 8192);
    expect(b.height).toBeGreaterThan(hPx * 0.98);
    expect(b.height).toBeLessThan(hPx * 1.03);
    expect(b.width / b.height).toBeGreaterThan(1.8);
    // and the old pixel-crop reading of the same box is true km again
    const km = rectKm(globe, b)!;
    expect(km.heightKm).toBeGreaterThan(980);
    expect(km.heightKm).toBeLessThan(1030);
  });

  it('frameRows agree with frameChildToParent at pixel centres', () => {
    const f = makeGlobeFrame(globe, lonLatToPx(-40, -35, globe.width, globe.height), 3000, 2000, { width: 8192, height: 5461 });
    const scaleP = 0.25;
    const scaleC = 0.25;
    const rows = frameRows(f, scaleP, scaleC, Math.ceil(5461 * scaleC));
    for (const [col, r] of [
      [0, 0],
      [100, 700],
      [2047, 1364],
    ]) {
      const p = frameChildToParent(f, (col + 0.5) / scaleC, (r + 0.5) / scaleC);
      expect(rows[r * 3]).toBeCloseTo(p.y * scaleP - 0.5, 6);
      expect(rows[r * 3 + 1] + rows[r * 3 + 2] * (col + 0.5) - 0.5).toBeCloseTo(p.x * scaleP - 0.5, 6);
    }
  });

  it('formats lat / lon', () => {
    expect(formatLatLon(38.2, 12.4)).toBe('38° N, 12° E');
    expect(formatLatLon(-5, -190)).toBe('5° S, 170° E');
  });
});

describe('resampleRows', () => {
  const ts = 64;
  function source(): ResampleSource {
    const tiles = new Map<number, Uint8Array>();
    for (let ty = 0; ty < 2; ty++)
      for (let tx = 0; tx < 4; tx++) {
        const t = new Uint8Array(ts * ts);
        for (let i = 0; i < t.length; i++) t[i] = (i * 7 + tx * 31 + ty * 13) & 255;
        tiles.set(tileKey(tx, ty), t);
      }
    return { tileSize: ts, channels: 1, maskWidth: 256, maskHeight: 128, tiles };
  }

  it('with constant rows equals the separable resampler', () => {
    const src = source();
    const dw = 200;
    const dh = 90;
    const k = 100 / dw;
    const ky = 60 / dh;
    const rows = new Float64Array(dh * 3);
    for (let r = 0; r < dh; r++) {
      rows[r * 3] = 20 + (r + 0.5) * ky - 0.5;
      rows[r * 3 + 1] = 30;
      rows[r * 3 + 2] = k;
    }
    const a = resampleRows({ source: src, dstWidth: dw, dstHeight: dh, rows, wrapX: false });
    const b = resampleTiles({ source: src, target: { src: { x: 30, y: 20, width: 100, height: 60 }, dstWidth: dw, dstHeight: dh } });
    expect(a.map(([key, t]) => [key, hashBytes(t)])).toEqual(b.map(([key, t]) => [key, hashBytes(t)]));
  });

  it('wraps across the seam on a globe', () => {
    const src = source();
    const rows = new Float64Array(3 * 8);
    for (let r = 0; r < 8; r++) {
      rows[r * 3] = 10;
      rows[r * 3 + 1] = 250; // starts 6 px before the right edge
      rows[r * 3 + 2] = 1;
    }
    const out = resampleRows({ source: src, dstWidth: 16, dstHeight: 8, rows, wrapX: true });
    const t = out[0][1];
    // col 10 reads source x = 260 -> 4 (wrapped)
    const s = src.tiles.get(tileKey(0, 0))!;
    expect(t[10]).toBe(s[10 * ts + 4]);
  });

  it('golden', () => {
    const src = source();
    const f = makeGlobeFrame({ width: 1024, height: 512, projection: 'equirect' }, { x: 512, y: 128 }, 2000, 1500, { width: 512, height: 384 });
    const rows = frameRows(f, 0.25, 0.25, 96);
    const out = resampleRows({ source: src, dstWidth: 128, dstHeight: 96, rows, wrapX: true });
    let h = 0x811c9dc5;
    for (const [, t] of out) h = hashBytes(t, h);
    expect(out.length).toBeGreaterThan(0);
    expect(h).toMatchInlineSnapshot(`672183354`);
  });
});

describe('scale ladder', () => {
  it('fits and modes', () => {
    expect(fitFor(rung('kingdom'), 1180).verdict).toBe('good');
    expect(fitFor(rung('province'), 1180).verdict).toBe('farBig');
    expect(fitFor(rung('city'), 1180).verdict).toBe('farBig');
    expect(fitFor(rung('kingdom'), 2000).verdict).toBe('big');
    expect(fitFor(rung('kingdom'), 300).verdict).toBe('small');
    expect(modeForZoom(5)).toBe('resample');
    expect(modeForZoom(34)).toBe('refine');
    expect(modeForZoom(1000)).toBe('context');
    expect(modeForZoom(90, 'kingdom')).toBe('refine');
    expect(modeForZoom(90, 'city')).toBe('context');
    expect(bestRung(6500).id).toBe('continent');
    expect(bestRung(3).id).toBe('city');
    expect(childRungs(40075).map((r) => r.id)).toEqual(['continent', 'kingdom', 'province', 'city', 'town']);
    expect(fitAdvice(rung('kingdom'), 6560, 0.8)).toMatch(/Too big for a kingdom/);
    expect(fitAdvice(rung('kingdom'), 900, 0.1)).toBeNull();
  });
});

describe('real places', () => {
  it('areas match the published figures within 12%', () => {
    const want: Record<string, number> = { france: 551_700, 'united-kingdom': 230_000, japan: 377_975, spain: 498_000, iceland: 103_000, australia: 7_690_000, egypt: 1_010_000 };
    for (const [id, km2] of Object.entries(want)) {
      const p = placeKm(id);
      expect(p, id).not.toBeNull();
      expect(p!.areaKm2 / km2, id).toBeGreaterThan(0.88);
      expect(p!.areaKm2 / km2, id).toBeLessThan(1.12);
    }
    expect(REAL_PLACES.length).toBeGreaterThan(20);
  });

  it('reads in plain words', () => {
    expect(aboutText(36_000_000)).toBe('a little bigger than Africa');
    expect(aboutText(550_000)).toBe('about the size of France');
    expect(fitsText(placeKm('france')!, 551_700 * 3)).toBe('France fits here 3 times');
    expect(defaultPlaceFor(1000)).toBeTruthy();
  });
});
