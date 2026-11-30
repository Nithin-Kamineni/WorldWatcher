/** Plan/10 GLB6: the ellipse dab (`stampEllipseDab`) and the guarantee that the round dab - and
 * the colour / splat / coast brushes at stretch 1 - are byte-identical to before it existed. The
 * round goldens below were taken from the code BEFORE the ellipse branch was added. */
import { describe, expect, it } from 'vitest';
import { SparseMaskTiles } from './maskTiles';
import { ColourStroke } from '../editor/core/paint/colourBrush';
import { SplatStroke } from '../editor/core/paint/splatBrush';
import { coastDab } from '../editor/core/raster/regionOps';
import type { DabTip } from './dabTip';

/** Integer-hash noise, -1..1 (deterministic everywhere). */
const hashNoise = (wx: number, wy: number) => {
  let h = Math.imul(Math.floor(wx) | 0, 0x27d4eb2d) ^ Math.imul(Math.floor(wy) | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return ((h & 0xffff) / 65535) * 2 - 1;
};
const mk = (channels: 1 | 4 = 1) => new SparseMaskTiles({ width: 2048, height: 1024, scale: 0.5, tileSize: 128, channels });

describe('round dabs are unchanged (goldens from before GLB6)', () => {
  it('R8 round dab, erase and rough edge', () => {
    const a = mk();
    a.stampDab({ x: 300.3, y: 200.7, radius: 90, hardness: 0.6, mode: 'add', strength: 1 });
    a.stampDab({ x: 260, y: 230, radius: 50, hardness: 0.2, mode: 'erase', strength: 0.7 });
    expect([a.checksum(), a.tileCount]).toEqual([3822402651, 4]);
    const b = mk();
    b.stampDab({ x: 1000, y: 500, radius: 120, hardness: 0.4, mode: 'add', strength: 0.9, roughness: 0.6, noise: hashNoise });
    expect([b.checksum(), b.tileCount]).toEqual([2720724377, 4]);
    // stretchX: 1 is the round dab.
    const c = mk();
    c.stampDab({ x: 1000, y: 500, radius: 120, hardness: 0.4, mode: 'add', strength: 0.9, roughness: 0.6, noise: hashNoise, stretchX: 1 });
    expect(c.checksum()).toBe(b.checksum());
  });

  it('colour, splat and coast brushes at stretch 1', () => {
    const c = mk(4);
    const cs = new ColourStroke(c, { mode: 'paint', colour: 0x336699, opacity: 0.8, tip: 'cloud', radius: 80, seed: 7 });
    cs.dab(400, 300, 0.7);
    cs.dab(430, 310, 0.7);
    expect(c.checksum()).toBe(3706704140);
    const stores = new Map<string, SparseMaskTiles>();
    const host = {
      raster: stores,
      strokeStores(fn: (open: (id: string) => SparseMaskTiles) => void) {
        fn((id) => {
          let s = stores.get(id);
          if (!s) stores.set(id, (s = mk()));
          return s;
        });
      },
    };
    const sp = new SplatStroke(host, 'L', 3, 1, 0.9);
    sp.dabs([
      { x: 500, y: 400, radius: 70, hardness: 0.3, flow: 0.6 },
      { x: 520, y: 410, radius: 70, hardness: 0.3, flow: 0.6 },
    ]);
    let sum = 0;
    for (const s of stores.values()) sum = (sum + s.checksum()) >>> 0;
    expect(sum).toBe(1227496544);
    const land = mk();
    land.stampDab({ x: 700, y: 500, radius: 150, hardness: 0.9, mode: 'add', strength: 1 });
    coastDab(land, { x: 820, y: 500, radius: 60, hardness: 0.3, strength: 0.8, roughness: 0.6, mode: 'raise', noise: hashNoise });
    expect(land.checksum()).toBe(1000682614);
  });
});

describe('stampEllipseDab (GLB6)', () => {
  it('is rx = r x stretch wide and r tall', () => {
    const t = mk();
    t.stampDab({ x: 1000, y: 500, radius: 100, hardness: 0.999, mode: 'add', strength: 1, stretchX: 3 });
    expect(t.sample(1000 + 280, 500)).toBe(255);
    expect(t.sample(1000 + 310, 500)).toBe(0);
    expect(t.sample(1000, 500 + 90)).toBe(255);
    expect(t.sample(1000, 500 + 110)).toBe(0);
    // Same profile as the round dab, measured in dx / stretch.
    const round = mk();
    round.stampDab({ x: 1000, y: 500, radius: 100, hardness: 0.5, mode: 'add', strength: 1 });
    const ell = mk();
    ell.stampDab({ x: 1000, y: 500, radius: 100, hardness: 0.5, mode: 'add', strength: 1, stretchX: 3 });
    // Mask px 591 (centre dx 91.5 mask px) on the x3 ellipse = mask px 530 (dx 30.5) on the round dab.
    expect(ell.sample(1182.5, 500)).toBe(round.sample(1060.5, 500));
    expect(round.sample(1060.5, 500)).toBeGreaterThan(0);
  });

  it('erase never creates tiles; add then erase with the same ellipse leaves nothing', () => {
    const t = mk();
    t.stampDab({ x: 1000, y: 500, radius: 100, hardness: 0.5, mode: 'erase', strength: 1, stretchX: 2 });
    expect(t.tileCount).toBe(0);
    t.stampDab({ x: 1000, y: 500, radius: 100, hardness: 0.999, mode: 'add', strength: 1, stretchX: 2 });
    t.stampDab({ x: 1000, y: 500, radius: 130, hardness: 0.999, mode: 'erase', strength: 1, stretchX: 2 });
    expect(t.sample(1000, 500)).toBe(0);
    expect(t.sample(1180, 500)).toBe(0);
  });

  it('goldens: hard, soft + rough, tipped, clipped at the canvas edge', () => {
    const a = mk();
    a.stampDab({ x: 600.25, y: 300.5, radius: 80, hardness: 0.6, mode: 'add', strength: 1, stretchX: 2.5 });
    a.stampDab({ x: 640, y: 320, radius: 40, hardness: 0.2, mode: 'erase', strength: 0.8, stretchX: 2.5 });
    const b = mk();
    b.stampDab({ x: 1000, y: 120, radius: 100, hardness: 0.4, mode: 'add', strength: 0.9, roughness: 0.6, noise: hashNoise, stretchX: 4.2 });
    const tip: DabTip = { size: 4, alpha: new Float32Array([0, 1, 1, 0, 1, 0.5, 0.5, 1, 1, 0.5, 0.5, 1, 0, 1, 1, 0]) };
    const c = mk();
    c.stampDab({ x: 1500, y: 700, radius: 64, hardness: 1, mode: 'add', strength: 1, tip, cos: 0.6, sin: 0.8, stretchX: 1.7 });
    const d = mk();
    d.stampDab({ x: 10, y: 1000, radius: 60, hardness: 0.5, mode: 'add', strength: 1, stretchX: 3 });
    expect([a, b, c, d].map((t) => [t.checksum(), t.tileCount])).toMatchInlineSnapshot(`
      [
        [
          3071703148,
          5,
        ],
        [
          234962624,
          5,
        ],
        [
          3193251060,
          2,
        ],
        [
          1811538569,
          1,
        ],
      ]
    `);
  });
});
