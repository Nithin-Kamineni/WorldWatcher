import { describe, expect, it } from 'vitest';
import {
  LANDMASS_PATTERNS,
  generateLandmassTiles,
  hashTiles,
  landFraction,
  maskGrid,
  normalizeLandmassParams,
  prepare,
  renderGrid,
  type LandmassParams,
  type LandmassPattern,
} from './landmass';

const base = (over: Partial<LandmassParams> = {}): LandmassParams => normalizeLandmassParams({ pattern: 'continent', seed: 1234, ...over });
const sumOf = (d: Uint8Array) => d.reduce((a, b) => a + b, 0);

describe('landmass generator', () => {
  it('is bit-for-bit stable: pinned golden hashes (a change to the output must fail here)', () => {
    // A 2048x1024 world at 1:2 = a 1024x512 grid in 128² tiles - small enough for node, big
    // enough to use a warp step of 2 and every octave of detail 4.
    const grid = maskGrid(2048, 1024, 0.5, 128);
    const hashes: Record<string, string> = {};
    for (const pattern of LANDMASS_PATTERNS) hashes[pattern] = hashTiles(generateLandmassTiles(base({ pattern }), grid));
    expect(hashes).toEqual(GOLDEN);
  });

  it('same params + seed give identical bytes; different seeds differ', () => {
    const a = renderGrid(base(), 300, 150).data;
    const b = renderGrid(base(), 300, 150).data;
    const c = renderGrid(base({ seed: 1235 }), 300, 150).data;
    expect(a).toEqual(b);
    let diff = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== c[i]) diff++;
    expect(diff / a.length).toBeGreaterThan(0.05);
  });

  it('invert is the exact complement', () => {
    for (const pattern of LANDMASS_PATTERNS) {
      const a = renderGrid(base({ pattern }), 200, 100).data;
      const b = renderGrid(base({ pattern, invert: true }), 200, 100).data;
      for (let i = 0; i < a.length; i++) if (a[i] + b[i] !== 255) throw new Error(`${pattern}: pixel ${i} is ${a[i]} / ${b[i]}`);
    }
  });

  it('coast edges are anti-aliased, not 0/255', () => {
    const { data } = renderGrid(base(), 400, 200);
    let mid = 0;
    for (const v of data) if (v > 0 && v < 255) mid++;
    expect(mid).toBeGreaterThan(100);
  });

  it('water level is monotonic in land %', () => {
    for (const pattern of LANDMASS_PATTERNS) {
      let prev = Infinity;
      for (let wl = 0; wl <= 1.0001; wl += 0.1) {
        const r = renderGrid(base({ pattern, waterLevel: wl }), 160, 80);
        expect(r.sum).toBeLessThanOrEqual(prev);
        prev = r.sum;
      }
      expect(landFraction(renderGrid(base({ pattern, waterLevel: 0 }), 160, 80).sum, 160, 80)).toBeGreaterThan(0.6);
      expect(landFraction(renderGrid(base({ pattern, waterLevel: 1 }), 160, 80).sum, 160, 80)).toBeLessThan(0.1);
    }
  });

  it('each pattern gives a plausible land % at the default water level', () => {
    const ranges: Record<LandmassPattern, [number, number]> = {
      continent: [0.1, 0.4],
      archipelago: [0.08, 0.35],
      pangaea: [0.25, 0.7],
      island: [0.12, 0.4],
      uniform: [0.25, 0.8],
    };
    for (const pattern of LANDMASS_PATTERNS) {
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        const r = renderGrid(base({ pattern, seed }), 256, 128);
        const f = landFraction(r.sum, 256, 128);
        expect(f, `${pattern} seed ${seed}`).toBeGreaterThanOrEqual(ranges[pattern][0]);
        expect(f, `${pattern} seed ${seed}`).toBeLessThanOrEqual(ranges[pattern][1]);
      }
    }
  });

  it('island stays off the map edge; uniform does not', () => {
    const edgeLand = (pattern: LandmassPattern) => {
      const W = 256;
      const H = 128;
      const { data } = renderGrid(base({ pattern, seed: 7 }), W, H);
      let s = 0;
      for (let x = 0; x < W; x++) s += data[x] + data[(H - 1) * W + x];
      return s / (255 * 2 * W);
    };
    expect(edgeLand('island')).toBe(0);
    expect(edgeLand('uniform')).toBeGreaterThan(0.05);
  });

  it('a tile split gives exactly the whole-map bytes (any size, edge tiles included)', () => {
    // 2200x1210 world -> a 1100x605 grid: warp step 2, ragged right and bottom tiles.
    const grid = maskGrid(2200, 1210, 0.5, 256);
    const params = base({ pattern: 'archipelago', roughness: 0.8, detail: 6 });
    const whole = renderGrid(params, grid.gridW, grid.gridH);
    const tiles = generateLandmassTiles(params, grid);
    let tileSum = 0;
    for (const t of tiles) {
      tileSum += t.sum;
      const tx = t.key % 65536;
      const ty = Math.floor(t.key / 65536);
      for (let y = 0; y < grid.tileSize; y++) {
        for (let x = 0; x < grid.tileSize; x++) {
          const gx = tx * grid.tileSize + x;
          const gy = ty * grid.tileSize + y;
          const v = t.data ? t.data[y * grid.tileSize + x] : 0;
          const want = gx < grid.gridW && gy < grid.gridH ? whole.data[gy * grid.gridW + gx] : 0;
          if (v !== want) throw new Error(`tile ${tx},${ty} px ${x},${y}: ${v} != ${want}`);
        }
      }
    }
    expect(tileSum).toBe(whole.sum);
  });

  it('only non-empty tiles carry data; add mode unions with the existing land', () => {
    const grid = maskGrid(2048, 1024, 0.5, 128);
    const tiles = generateLandmassTiles(base({ pattern: 'island' }), grid);
    expect(tiles.length).toBe(grid.tilesX * grid.tilesY);
    const empty = tiles.filter((t) => !t.data);
    expect(empty.length).toBeGreaterThan(0);
    for (const t of empty) expect(t.sum).toBe(0);

    const existing = new Uint8Array(128 * 128).fill(200);
    const added = generateLandmassTiles(base({ pattern: 'island' }), grid, (key) => (key === 0 ? existing : null));
    const t0 = added.find((t) => t.key === 0)!;
    expect(t0.data).not.toBeNull();
    for (let i = 0; i < t0.data!.length; i++) expect(t0.data![i]).toBeGreaterThanOrEqual(200);
    expect(t0.sum).toBe(sumOf(t0.data!));
  });

  it('a small preview keeps the full map land % (dropped octaves keep the amplitude)', () => {
    const p = base({ pattern: 'uniform', seed: 99 });
    const small = renderGrid(p, 256, 128);
    const big = renderGrid(p, 1024, 512);
    expect(Math.abs(landFraction(small.sum, 256, 128) - landFraction(big.sum, 1024, 512))).toBeLessThan(0.05);
    expect(prepare(p, 256, 128).octaves).toBeLessThan(prepare(p, 4096, 2048).octaves);
  });

  it('normalises and clamps params', () => {
    expect(normalizeLandmassParams({ detail: 99, roughness: -1, waterLevel: 7, seed: -1, pattern: 'nope' as LandmassPattern })).toEqual({
      pattern: 'continent',
      roughness: 0,
      detail: 8,
      waterLevel: 1,
      seed: 4294967295,
      invert: false,
    });
  });
});

/** Golden output hashes. If a deliberate generator change moves them, update these AND say so
 * in the commit: every saved seed now generates a different map. */
const GOLDEN: Record<string, string> = {
  continent: 'f672ac7d',
  archipelago: 'b44fe5e3',
  pangaea: '2e791661',
  island: '8dd01666',
  uniform: '02a7a3ea',
};
