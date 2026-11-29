import { describe, expect, it } from 'vitest';
import { PATH_STYLE_INFO, TEXTURED_PATH_STYLES, WD_PATH_STYLES } from '../document/vector';
import { bytesHash } from '../paint/materialGen';
import { fallbackPathStrip, generatePathStrip, PATH_STRIP_HEIGHT } from './pathStripGen';

/** Golden hashes at the real 128 px height. Changing a generator changes every textured path on
 * every map - do it on purpose and update these. */
const GOLDEN: Record<string, string> = {
  road: '9993c7d3',
  cobble: '3bc8b0a4',
  stream: '50af1794',
  cliff: 'd99eed57',
  wall: 'f043f235',
};

describe('generated path strips', () => {
  it.each(TEXTURED_PATH_STYLES)('%s is deterministic (golden hash) and sized period x height', (style) => {
    const s = generatePathStrip(style);
    expect(s.height).toBe(PATH_STRIP_HEIGHT);
    expect(s.width).toBe(PATH_STYLE_INFO[style].period * PATH_STRIP_HEIGHT);
    expect(bytesHash(s.data)).toBe(GOLDEN[style]);
  });

  it.each(TEXTURED_PATH_STYLES)('%s tiles seamlessly along u', (style) => {
    const s = generatePathStrip(style);
    // The last column continues into the first about as smoothly as neighbouring columns do.
    const col = (x: number, y: number, c: number) => s.data[(y * s.width + x) * 4 + c];
    let seam = 0;
    let inner = 0;
    for (let y = 0; y < s.height; y++)
      for (let c = 0; c < 4; c++) {
        seam += Math.abs(col(s.width - 1, y, c) - col(0, y, c));
        inner += Math.abs(col(s.width >> 1, y, c) - col((s.width >> 1) - 1, y, c));
      }
    expect(seam).toBeLessThan(inner * 2.5 + s.height * 8);
  });

  it.each(TEXTURED_PATH_STYLES)('%s has soft, transparent rims and an opaque body', (style) => {
    const s = generatePathStrip(style);
    let rim = 0;
    for (let x = 0; x < s.width; x++) rim = Math.max(rim, s.data[x * 4 + 3], s.data[((s.height - 1) * s.width + x) * 4 + 3]);
    expect(rim).toBeLessThan(64);
    // Somewhere across the strip it is (nearly) opaque.
    let body = 0;
    for (let y = 0; y < s.height; y++) body = Math.max(body, s.data[(y * s.width + (s.width >> 1)) * 4 + 3]);
    expect(body).toBeGreaterThan(200);
  });

  it('is fast enough for the main thread', () => {
    const t = performance.now();
    for (const style of TEXTURED_PATH_STYLES) generatePathStrip(style);
    expect(performance.now() - t).toBeLessThan(250);
  });
});

describe('fallback strips', () => {
  it.each(WD_PATH_STYLES)('%s is 16 px tall and one period wide', (style) => {
    const s = fallbackPathStrip(style);
    expect(s.height).toBe(16);
    expect(s.width).toBe(Math.round(PATH_STYLE_INFO[style].period * 16));
  });

  it('dashed keeps its gap; solid has none', () => {
    const a = (s: ReturnType<typeof fallbackPathStrip>, x: number) => s.data[(8 * s.width + x) * 4 + 3];
    const dashed = fallbackPathStrip('dashed');
    expect(a(dashed, 10)).toBe(255);
    expect(a(dashed, 40)).toBe(0);
    const solid = fallbackPathStrip('solid');
    for (let x = 0; x < solid.width; x++) expect(a(solid, x)).toBe(255);
  });
});
