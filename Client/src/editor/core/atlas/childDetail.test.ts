import { describe, expect, it } from 'vitest';
import { tileKey } from '../../../engine/maskTiles';
import { boxDownsample, detailChildTiles, detailLandTile, fbm, mapRiverToChild, subtractCoverage, type ChildDetailParams } from './childDetail';
import { hashBytes, resampleTiles } from './detailResample';

const TS = 256;

/** A parent land tile: a wobbly disc with a ~1.5 px anti-aliased coast, plus a smooth height. */
function parentLand(): Uint8Array {
  const t = new Uint8Array(TS * TS);
  for (let y = 0; y < TS; y++)
    for (let x = 0; x < TS; x++) {
      const dx = x - 128;
      const dy = y - 120;
      const r = 70 + ((x ^ y) & 3);
      const d = Math.sqrt(dx * dx + dy * dy) - r;
      t[y * TS + x] = Math.max(0, Math.min(255, Math.round(128 - d * 85)));
    }
  return t;
}

function parentElev(land: Uint8Array): Uint8Array {
  const t = new Uint8Array(TS * TS);
  for (let i = 0; i < t.length; i++) if (land[i] >= 128) t[i] = 40 + (i % TS) / 4;
  return t;
}

function upsample(tile: Uint8Array, zoom: number, src = { x: 64, y: 56, width: 128, height: 128 }) {
  return new Map(resampleTiles({ source: { tileSize: TS, channels: 1, maskWidth: TS, maskHeight: TS, tiles: new Map([[0, tile]]) }, target: { src, dstWidth: src.width * zoom, dstHeight: src.height * zoom } }));
}

describe('child detail (Plan 12 S5)', () => {
  it('noise is bounded and roughly zero-mean', () => {
    let sum = 0;
    let n = 0;
    for (let y = 0; y < 400; y += 3)
      for (let x = 0; x < 400; x += 3) {
        const v = fbm(x, y, 16, 3, 7);
        expect(Math.abs(v)).toBeLessThanOrEqual(1);
        sum += v;
        n++;
      }
    expect(Math.abs(sum / n)).toBeLessThan(0.1);
  });

  it('only the transition band changes, and the edge is crisp again', () => {
    const plain = upsample(parentLand(), 4);
    const p: ChildDetailParams = { seed: 11, zoom: 4, mode: 'resample' };
    let changed = 0;
    let soft = 0;
    let softPlain = 0;
    for (const [k, t] of plain) {
      const d = detailLandTile(t, k % 65536, Math.floor(k / 65536), TS, p);
      for (let i = 0; i < t.length; i++) {
        if (t[i] === 0 || t[i] === 255) expect(d[i]).toBe(t[i]);
        if (d[i] !== t[i]) changed++;
        if (d[i] > 0 && d[i] < 255) soft++;
        if (t[i] > 0 && t[i] < 255) softPlain++;
      }
    }
    expect(changed).toBeGreaterThan(100);
    expect(soft).toBeLessThan(softPlain * 0.6);
  });

  it('shrunk back down, the detailed child matches the plain resample', () => {
    for (const mode of ['resample', 'refine'] as const) {
      const zoom = mode === 'resample' ? 4 : 8;
      const plain = upsample(parentLand(), zoom, { x: 64, y: 56, width: 64, height: 64 });
      const { land } = detailChildTiles(plain, null, TS, { seed: 5, zoom, mode });
      const W = 64 * zoom;
      const a = boxDownsample(plain, TS, W, W, zoom);
      const b = boxDownsample(land, TS, W, W, zoom);
      let sum = 0;
      let landA = 0;
      let landB = 0;
      for (let i = 0; i < a.length; i++) {
        sum += Math.abs(a[i] - b[i]);
        if (a[i] >= 128) landA++;
        if (b[i] >= 128) landB++;
      }
      expect(sum / a.length).toBeLessThan(4);
      expect(Math.abs(landA - landB) / Math.max(1, landA)).toBeLessThan(0.03);
    }
  });

  it('tile splits are byte-identical (each px from its whole-child position)', () => {
    const plain = upsample(parentLand(), 4);
    const p: ChildDetailParams = { seed: 3, zoom: 4, mode: 'refine' };
    const k = tileKey(1, 1);
    const once = detailLandTile(plain.get(k)!, 1, 1, TS, p);
    const twice = detailLandTile(plain.get(k)!.slice(), 1, 1, TS, p);
    expect(hashBytes(once)).toBe(hashBytes(twice));
  });

  it('elevation noise lands on land only', () => {
    const pl = parentLand();
    const plain = upsample(pl, 4);
    const elev = upsample(parentElev(pl), 4);
    const out = detailChildTiles(plain, elev, TS, { seed: 9, zoom: 4, mode: 'resample' });
    for (const [k, e] of out.elevation!) {
      const l = out.land.get(k)!;
      const before = elev.get(k)!;
      for (let i = 0; i < e.length; i++) if (l[i] < 128) expect(e[i]).toBe(before[i]);
    }
  });

  it('golden: resample + refine detail of a fixed coast', () => {
    const pl = parentLand();
    let h = 0x811c9dc5;
    for (const mode of ['resample', 'refine'] as const) {
      const plain = upsample(pl, 4);
      const elev = upsample(parentElev(pl), 4);
      const out = detailChildTiles(plain, elev, TS, { seed: 1234, zoom: 4, mode });
      for (const k of [...out.land.keys()].sort((x, y) => x - y)) h = hashBytes(out.land.get(k)!, h);
      for (const k of [...out.elevation!.keys()].sort((x, y) => x - y)) h = hashBytes(out.elevation!.get(k)!, h);
    }
    // Pinned once; changing the detail stage changes every child map made from now on.
    expect(h).toBe(GOLDEN);
  });

  it('rivers keep their id; width scaled but capped; coverage subtracts', () => {
    const item = { id: 'wg1.7', points: [0, 0, 100, 0], width: 16, roughness: 0.5, meander: 40, fadeIn: true, taper: true, seed: 3 };
    const xy = new Float64Array([10, 50, 20, 50, 30, 50, 40, 50]);
    const r = mapRiverToChild(item, { xy }, (x, y) => ({ x: (x - 10) * 30, y: (y - 40) * 30 }), 30, { width: 8192, height: 4096 })!;
    expect(r.id).toBe('wg1.7');
    expect(r.width).toBeLessThanOrEqual(8192 / 170 + 0.01);
    expect(r.width).toBeGreaterThanOrEqual(3);
    expect(r.points.slice(0, 2)).toEqual([0, 300]);
    expect(mapRiverToChild(item, { xy }, (x, y) => ({ x: x + 1e6, y }), 30, { width: 100, height: 100 })).toBeNull();
    const tiles = new Map([[0, new Uint8Array([200, 10, 0, 0])], [1, new Uint8Array([5, 0, 0, 0])]]);
    subtractCoverage(tiles, new Map([[0, new Uint8Array([100, 50, 0, 0])], [1, new Uint8Array([255, 0, 0, 0])]]));
    expect(Array.from(tiles.get(0)!)).toEqual([100, 0, 0, 0]);
    expect(tiles.has(1)).toBe(false);
  });
});

const GOLDEN = 3507371519;
