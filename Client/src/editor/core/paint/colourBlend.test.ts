import { describe, expect, it } from 'vitest';
import { blendChannel, compositePremul, floatsToHex, packRgb, parseHex, premultiply, toHex, unpackRgb, unpremultiply, type Rgba } from './colourBlend';

const close = (a: number[], b: number[], eps = 1e-6) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], -Math.log10(eps)));

describe('blend modes (W3C separable formulas)', () => {
  it('normal returns the source, multiply / screen are the usual products', () => {
    expect(blendChannel('normal', 0.3, 0.8)).toBe(0.8);
    expect(blendChannel('multiply', 0.5, 0.5)).toBe(0.25);
    expect(blendChannel('screen', 0.5, 0.5)).toBe(0.75);
  });

  it('overlay is multiply below mid-grey backdrop and screen above', () => {
    expect(blendChannel('overlay', 0.25, 0.5)).toBeCloseTo(0.25);
    expect(blendChannel('overlay', 0.75, 0.5)).toBeCloseTo(0.75);
    expect(blendChannel('overlay', 0.25, 1)).toBeCloseTo(0.5);
    expect(blendChannel('overlay', 1, 0)).toBeCloseTo(1);
  });

  it('soft light: mid-grey source leaves the backdrop alone, light lightens, dark darkens', () => {
    for (const cb of [0.1, 0.4, 0.8]) expect(blendChannel('softLight', cb, 0.5)).toBeCloseTo(cb);
    expect(blendChannel('softLight', 0.4, 0.9)).toBeGreaterThan(0.4);
    expect(blendChannel('softLight', 0.4, 0.1)).toBeLessThan(0.4);
    // both branches of D(Cb)
    expect(blendChannel('softLight', 0.2, 1)).toBeCloseTo(((16 * 0.2 - 12) * 0.2 + 4) * 0.2);
    expect(blendChannel('softLight', 0.64, 1)).toBeCloseTo(0.8);
  });
});

describe('compositePremul', () => {
  const grey: Rgba = [0.5, 0.5, 0.5, 1];
  it('opaque normal source replaces; transparent source changes nothing', () => {
    close(compositePremul(grey, [1, 0, 0, 1]), [1, 0, 0, 1]);
    close(compositePremul(grey, [0, 0, 0, 0]), grey);
  });

  it('half-transparent normal source is a straight mix', () => {
    close(compositePremul(grey, premultiply([1, 0, 0, 0.5])), [0.75, 0.25, 0.25, 1]);
  });

  it('multiply with an opaque backdrop and a partial source', () => {
    // backdrop 0.5, source red at 0.5: 0.5 * (1-0.5) + 0.5 * B(0.5, 1) = 0.25 + 0.25 for red
    close(compositePremul(grey, premultiply([1, 0, 0, 0.5]), 'multiply'), [0.5, 0.25, 0.25, 1]);
  });

  it('over an empty backdrop every mode is just the source', () => {
    for (const mode of ['normal', 'multiply', 'screen', 'overlay', 'softLight'] as const) close(compositePremul([0, 0, 0, 0], [0.2, 0.3, 0.1, 0.4], mode), [0.2, 0.3, 0.1, 0.4]);
  });

  it('premultiply / unpremultiply round-trip', () => {
    close(unpremultiply(premultiply([0.2, 0.4, 0.6, 0.5])), [0.2, 0.4, 0.6, 0.5]);
    expect(unpremultiply([0, 0, 0, 0])).toEqual([0, 0, 0, 0]);
  });
});

describe('colour values', () => {
  it('parses and formats hex', () => {
    expect(parseHex('#7a9a52')).toBe(0x7a9a52);
    expect(parseHex('7A9A52')).toBe(0x7a9a52);
    expect(parseHex('#abc')).toBe(0xaabbcc);
    expect(parseHex('nope')).toBeNull();
    expect(toHex(0x0a0b0c)).toBe('#0a0b0c');
    expect(unpackRgb(packRgb(1, 2, 300))).toEqual([1, 2, 255]);
    expect(floatsToHex([1, 0.5, 0, 1])).toBe('#ff8000');
  });
});
