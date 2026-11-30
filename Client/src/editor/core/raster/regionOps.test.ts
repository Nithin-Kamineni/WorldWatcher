import { describe, expect, it } from 'vitest';
import { SparseMaskTiles } from '../../../engine/maskTiles';
import { terrainNoise } from './noise';
import { maskRectOf, normalizeLasso, rasterizePaths, type Pt } from './polygon';
import { coastDab, coastDiscSpans, copySelection, fillSelection, jobTiles, mirrorSelection, pasteClipboard, runRegionJob, type RegionJob } from './regionOps';

const geo = { width: 4096, height: 2048, scale: 0.5, tileSize: 512 };
const store = () => new SparseMaskTiles(geo);
const rect = (x: number, y: number, w: number, h: number): Pt[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
const blob = (cx: number, cy: number, r: number, n = 200): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const k = 1 + 0.3 * Math.sin(a * 5) + 0.1 * Math.cos(a * 11);
    return { x: cx + Math.cos(a) * r * k, y: cy + Math.sin(a) * r * 0.7 * k };
  });

function snapshot(s: SparseMaskTiles): Map<number, string> {
  // latin1 decodes every byte to its own code point: an exact, comparable string per tile.
  const dec = new TextDecoder('latin1');
  return new Map([...s.entries()].map(([k, t]) => [k, dec.decode(t)]));
}

describe('region primitives', () => {
  it('readRegion / writeRegion round-trip across tile seams; writes create, empty tiles go away', () => {
    const s = store();
    const w = 700;
    const h = 600;
    const src = new Uint8Array(w * h);
    for (let i = 0; i < src.length; i++) src[i] = (i * 7) % 256;
    s.writeRegion(300, 200, w, h, src, 'set');
    expect(s.readRegion(300, 200, w, h)).toEqual(src);
    expect(s.tileCount).toBe(4); // mask 300..999 x 200..799 = tiles (0..1, 0..1)
    // Lowering to zero removes the tiles entirely.
    s.writeRegion(0, 0, s.maskWidth, s.maskHeight, new Uint8Array(s.maskWidth * s.maskHeight), 'min');
    expect(s.tileCount).toBe(0);
    // 'max' of zeros on empty space creates nothing.
    s.writeRegion(0, 0, 100, 100, new Uint8Array(100 * 100), 'max');
    expect(s.tileCount).toBe(0);
  });

  it('writes outside the canvas are clipped and reads there are 0', () => {
    const s = store();
    const src = new Uint8Array(100 * 100).fill(200);
    s.writeRegion(-50, -50, 100, 100, src, 'set');
    const back = s.readRegion(-50, -50, 100, 100);
    expect(back[0]).toBe(0);
    expect(back[99 * 100 + 99]).toBe(200);
    s.writeRegion(s.maskWidth - 10, 0, 100, 1, src, 'set');
    expect(s.sample(geo.width - 1, 0)).toBe(200);
  });

  it('beforeWrite fires once per tile on first change only', () => {
    const s = store();
    s.writeRegion(0, 0, 10, 10, new Uint8Array(100).fill(9), 'set');
    const seen: number[] = [];
    s.beforeWrite = (k) => seen.push(k);
    s.writeRegion(0, 0, 10, 10, new Uint8Array(100).fill(9), 'set'); // no change
    expect(seen).toEqual([]);
    s.writeRegion(0, 0, 600, 10, new Uint8Array(6000).fill(10), 'max');
    expect(seen).toEqual([0, 1]);
  });
});

describe('lasso region ops', () => {
  it('fill then erase of the same selection leaves nothing', () => {
    const s = store();
    const sel = normalizeLasso(blob(1500, 900, 400));
    fillSelection(s, sel, 'fill');
    expect(s.sample(1500, 900)).toBe(255);
    expect(s.tileCount).toBeGreaterThan(0);
    fillSelection(s, sel, 'erase');
    // The anti-aliased rim keeps a faint residue (v - v*cov), far below the coast threshold.
    let max = 0;
    for (const [, t] of s.entries()) for (const v of t) max = Math.max(max, v);
    expect(max).toBeLessThanOrEqual(64);
    expect(s.sample(1500, 900)).toBe(0);
  });

  it('copy + paste in place gives back identical bytes; paste elsewhere moves the land', () => {
    const s = store();
    fillSelection(s, normalizeLasso(blob(1000, 800, 300)), 'fill');
    const before = snapshot(s);
    const sel = normalizeLasso(rect(560, 450, 900, 700)); // contains the blob with margin
    const clip = copySelection(s, sel)!;
    pasteClipboard(s, clip, 0, 0, 'replace');
    expect(snapshot(s)).toEqual(before);
    // Paste 1000 world px right (500 mask px): the copy lands there, the original stays.
    pasteClipboard(s, clip, 500, 0, 'replace');
    expect(s.sample(2000, 800)).toBe(255);
    expect(s.sample(1000, 800)).toBe(255);
    const moved = s.readRegion(clip.rect.x + 500, clip.rect.y, clip.rect.w, clip.rect.h);
    expect(moved).toEqual(s.readRegion(clip.rect.x, clip.rect.y, clip.rect.w, clip.rect.h));
  });

  it('mirror twice is the identity, and once actually flips', () => {
    const s = store();
    fillSelection(s, normalizeLasso([{ x: 600, y: 600 }, { x: 1400, y: 700 }, { x: 700, y: 1200 }]), 'fill');
    const before = snapshot(s);
    const sel = normalizeLasso(rect(400, 400, 1200, 1000));
    const m1 = mirrorSelection(s, sel, 'h')!;
    expect(s.sample(760, 1100)).toBe(0); // inside the original only
    expect(s.sample(1240, 1100)).toBe(255); // inside the mirrored one only
    expect(snapshot(s)).not.toEqual(before);
    mirrorSelection(s, m1, 'h');
    expect(snapshot(s)).toEqual(before);
    const v1 = mirrorSelection(s, sel, 'v')!;
    mirrorSelection(s, v1, 'v');
    expect(snapshot(s)).toEqual(before);
  });

  it('a job on copies of the tiles matches the same op done in place', () => {
    const a = store();
    fillSelection(a, normalizeLasso(blob(1800, 1000, 600)), 'fill');
    const b = store();
    for (const [k, t] of a.entries()) b.putTile(k, t.slice());
    const sel = normalizeLasso(blob(2200, 1100, 500));
    const job: RegionJob = { op: 'erase', paths: sel };
    const out = runRegionJob({ geometry: geo, tiles: jobTiles(a, job), job });
    for (const [k, t] of out.tiles) a.putTile(k, t);
    fillSelection(b, sel, 'erase');
    expect(snapshot(a)).toEqual(snapshot(b));
  });
});

describe('raise / lower coast', () => {
  const island = () => {
    const s = store();
    fillSelection(s, normalizeLasso(blob(2000, 1000, 400)), 'fill');
    return s;
  };
  const stroke = (s: SparseMaskTiles, mode: 'raise' | 'lower', roughness = 0.6) => {
    const noise = terrainNoise(0xc0a57, 64);
    for (let y = 600; y <= 1400; y += 24) coastDab(s, { x: 2380, y, radius: 120, hardness: 0.3, strength: 1, roughness, mode, noise });
  };
  const land = (s: SparseMaskTiles) => [...s.entries()].reduce((n, [, t]) => n + t.reduce((a, v) => a + v, 0), 0);

  it('raise pushes the coast out, lower pulls it in; open sea and solid land are untouched', () => {
    const base = land(island());
    const up = island();
    stroke(up, 'raise');
    expect(land(up)).toBeGreaterThan(base);
    const down = island();
    stroke(down, 'lower');
    expect(land(down)).toBeLessThan(base);
    // In open sea there is no coast to move.
    const sea = store();
    coastDab(sea, { x: 500, y: 500, radius: 200, hardness: 0.5, strength: 1, roughness: 0.5, mode: 'raise', noise: terrainNoise() });
    expect(sea.tileCount).toBe(0);
    // Deep inside solid land, lowering does nothing either.
    const solid = island();
    const sum = land(solid);
    coastDab(solid, { x: 2000, y: 1000, radius: 60, hardness: 0.5, strength: 1, roughness: 0.5, mode: 'lower', noise: terrainNoise() });
    expect(land(solid)).toBe(sum);
  });

  it('grows a round neighbourhood, not a square one (ED2a)', () => {
    expect(coastDiscSpans(1)).toEqual([0, 1, 0]);
    expect(coastDiscSpans(2)).toEqual([1, 2, 2, 2, 1]);
    expect(coastDiscSpans(4)).toEqual([1, 3, 3, 4, 4, 4, 3, 3, 1]);
    // One land pixel, raised again and again by a big hard dab (k = 4 mask px per dab).
    const s = store();
    const c = 500; // mask px
    s.writeRegion(c, c, 1, 1, new Uint8Array([255]), 'set');
    for (let i = 0; i < 12; i++) coastDab(s, { x: (c + 0.5) / 0.5, y: (c + 0.5) / 0.5, radius: 300, hardness: 1, strength: 1, roughness: 0, mode: 'raise', noise: terrainNoise() });
    const at = (x: number, y: number) => s.readRegion(x, y, 1, 1)[0];
    let axis = 0;
    while (at(c + axis + 1, c) > 127) axis++;
    let diag = 0;
    while (at(c + diag + 1, c + diag + 1) > 127) diag++;
    expect(axis).toBeGreaterThan(30);
    // A square neighbourhood reaches diag == axis (sqrt 2 further); a disc ~ axis / sqrt 2.
    const ratio = (diag * Math.SQRT2) / axis;
    expect(ratio).toBeGreaterThan(0.9);
    expect(ratio).toBeLessThan(1.12);
  });

  it('is deterministic: the same dabs give the same bytes', () => {
    const a = island();
    const b = island();
    stroke(a, 'raise');
    stroke(b, 'raise');
    expect(snapshot(a)).toEqual(snapshot(b));
    // ...and roughness actually changes the result.
    const c = island();
    stroke(c, 'raise', 0);
    expect(snapshot(c)).not.toEqual(snapshot(a));
  });
});

describe('timings (main thread budget is 4 ms)', () => {
  it('measures lasso fills of growing size on an 8192x4096 map', () => {
    const g = { width: 8192, height: 4096, scale: 0.5, tileSize: 512 };
    const big = new SparseMaskTiles(g);
    const rows: string[] = [];
    const time = (fn: () => void) => {
      fn(); // warm the JIT, then take the best of 3
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        fn();
        best = Math.min(best, performance.now() - t0);
      }
      return best;
    };
    for (const r of [300, 724, 1500, 3000]) {
      const sel = normalizeLasso(blob(4096, 2048, r, 400));
      const job: RegionJob = { op: 'fill', paths: sel };
      const rect = maskRectOf(sel, 0.5)!;
      const raster = time(() => rasterizePaths(sel, 0.5, rect));
      let tiles = 0;
      const total = time(() => {
        tiles = runRegionJob({ geometry: g, tiles: jobTiles(big, job), job }).tiles.length;
      });
      rows.push(`r=${r} world px (${rect.w}x${rect.h} mask px): ${tiles} tiles, rasterise ${raster.toFixed(2)} ms, whole job ${total.toFixed(2)} ms`);
    }
    console.log(`[lasso timings]\n${rows.join('\n')}`);
    expect(rows).toHaveLength(4);
  });
});
