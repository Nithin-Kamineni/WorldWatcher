import { describe, expect, it } from 'vitest';
import { SparseMaskTiles } from '../../../engine/maskTiles';
import { fillCoverage, floodFill, landCoverage, runFillJob, type FillJobInput } from './colourFill';

/** A 2048x1024 world: land at 1:2 (1024x512 mask), colour at 1:4 (512x256 mask, one tile). */
function world() {
  const land = new SparseMaskTiles({ width: 2048, height: 1024, scale: 0.5, tileSize: 512 });
  const colour = new SparseMaskTiles({ width: 2048, height: 1024, scale: 0.25, tileSize: 512, channels: 4 });
  return { land, colour };
}

/** Two islands: world x 100..500 and x 1200..1600, y 100..500. */
function islands(land: SparseMaskTiles) {
  const block = (x0: number, x1: number) => {
    const w = (x1 - x0) * 0.5;
    const h = 200;
    land.writeRegion(x0 * 0.5, 50, w, h, new Uint8Array(w * h).fill(255), 'set');
  };
  block(100, 500);
  block(1200, 1600);
}

function input(w: ReturnType<typeof world>, over: Partial<FillJobInput>): FillJobInput {
  const c = w.colour;
  return {
    mode: 'land',
    colour: 0xff0000,
    opacity: 1,
    tolerance: 0.1,
    geometry: { maskWidth: c.maskWidth, maskHeight: c.maskHeight, tileSize: c.tileSize, scale: c.scale },
    rect: { x: 0, y: 0, w: c.maskWidth, h: c.maskHeight },
    tiles: [...c.entries()].map(([k, t]) => [k, t.slice()]),
    land: { ratio: 2, tileSize: w.land.tileSize, tiles: [...w.land.entries()].map(([k, t]) => [k, t.slice()]) },
    selection: null,
    seed: null,
    ...over,
  };
}

const apply = (store: SparseMaskTiles, out: ReturnType<typeof runFillJob>) => {
  for (const [k, t] of out.tiles) store.replaceTile(k, t);
};
const at = (s: SparseMaskTiles, wx: number, wy: number) => [...s.readRegion(Math.floor(wx * s.scale), Math.floor(wy * s.scale), 1, 1)];

describe('floodFill', () => {
  it('fills a 4-connected area and stops at walls', () => {
    // 6x3, a wall at column 2 except row 2
    const wall = new Set([2, 8]);
    const out = floodFill(6, 3, { x: 0, y: 0 }, (i) => !wall.has(i));
    expect([...out].filter(Boolean).length).toBe(16); // everything but the 2 wall cells
    const sealed = new Set([2, 8, 14]);
    const left = floodFill(6, 3, { x: 0, y: 0 }, (i) => !sealed.has(i));
    expect([...left].filter(Boolean).length).toBe(6);
  });

  it('a seed outside, or on a non-member, fills nothing', () => {
    expect([...floodFill(4, 4, { x: 9, y: 0 }, () => true)].some(Boolean)).toBe(false);
    expect([...floodFill(4, 4, { x: 0, y: 0 }, () => false)].some(Boolean)).toBe(false);
  });
});

describe('fill coverage', () => {
  it('land coverage averages the land px under each colour px', () => {
    const w = world();
    islands(w.land);
    const cov = landCoverage({ x: 0, y: 0, w: 512, h: 256 }, input(w, {}).land!);
    expect(cov[Math.floor(300 * 0.25) * 512 + Math.floor(300 * 0.25)]).toBe(255);
    expect(cov[Math.floor(800 * 0.25) * 512 + Math.floor(800 * 0.25)]).toBe(0);
  });

  it('land / water / region / selection pick the right pixels', () => {
    const w = world();
    islands(w.land);
    const count = (c: Uint8Array) => c.reduce((n, v) => n + (v ? 1 : 0), 0);
    const landN = count(fillCoverage(input(w, { mode: 'land' })));
    const waterN = count(fillCoverage(input(w, { mode: 'water' })));
    expect(landN + waterN).toBe(512 * 256);
    expect(landN).toBe(2 * 100 * 100);
    // region on an empty layer from inside the first island = that island only
    const region = fillCoverage(input(w, { mode: 'region', seed: { x: 300 * 0.25, y: 300 * 0.25 } }));
    expect(count(region)).toBe(100 * 100);
    // selection: a world-px square
    const sel = fillCoverage(input(w, { mode: 'selection', land: null, selection: [[{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 400 }, { x: 0, y: 400 }]] }));
    expect(count(sel)).toBe(100 * 100);
  });

  it('region fill stops at a different colour (tolerance)', () => {
    const w = world();
    // paint a vertical blue bar through the middle of an all-land world
    w.land.writeRegion(0, 0, w.land.maskWidth, w.land.maskHeight, new Uint8Array(w.land.maskWidth * w.land.maskHeight).fill(255), 'set');
    const bar = new Uint8Array(10 * 256 * 4);
    for (let i = 0; i < bar.length; i += 4) bar.set([0, 0, 255, 255], i);
    w.colour.writeRegion(250, 0, 10, 256, bar, 'set');
    const left = fillCoverage(input(w, { mode: 'region', seed: { x: 10, y: 10 } }));
    expect(left.reduce((n, v) => n + (v ? 1 : 0), 0)).toBe(250 * 256);
    const loose = fillCoverage(input(w, { mode: 'region', seed: { x: 10, y: 10 }, tolerance: 1 }));
    expect(loose.reduce((n, v) => n + (v ? 1 : 0), 0)).toBe(512 * 256);
  });
});

describe('runFillJob', () => {
  it('composites at opacity, writes only changed tiles, and erases', () => {
    const w = world();
    islands(w.land);
    apply(w.colour, runFillJob(input(w, { mode: 'land', opacity: 1 })));
    expect(at(w.colour, 300, 300)).toEqual([255, 0, 0, 255]);
    expect(at(w.colour, 800, 800)).toEqual([0, 0, 0, 0]);
    // the same fill again changes nothing
    expect(runFillJob(input(w, { mode: 'land', opacity: 1 })).tiles.length).toBe(0);
    // half-opacity blue over red
    apply(w.colour, runFillJob(input(w, { mode: 'land', colour: 0x0000ff, opacity: 0.5 })));
    const mixed = at(w.colour, 300, 300);
    [128, 0, 128, 255].forEach((v, i) => expect(Math.abs(mixed[i] - v)).toBeLessThanOrEqual(1));
    // erase everything
    apply(w.colour, runFillJob(input(w, { mode: 'land', erase: true, land: null })));
    expect(w.colour.tileCount).toBe(0);
  });

  it('no land layer: land mode fills everything, water nothing', () => {
    const w = world();
    const out = runFillJob(input(w, { mode: 'land', land: null }));
    expect(out.pixels).toBe(512 * 256);
    expect(runFillJob(input(w, { mode: 'water', land: null })).pixels).toBe(0);
  });
});
