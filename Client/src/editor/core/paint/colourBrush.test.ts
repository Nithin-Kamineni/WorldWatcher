import { describe, expect, it } from 'vitest';
import { SparseMaskTiles } from '../../../engine/maskTiles';
import { ColourStroke, REF_DWELL_MS, tipAlpha, velocityFlow } from './colourBrush';

const rgbaStore = () => new SparseMaskTiles({ width: 4096, height: 2048, scale: 0.25, tileSize: 512, channels: 4 });
const px = (s: SparseMaskTiles, wx: number, wy: number) => [...s.readRegion(Math.floor(wx * s.scale), Math.floor(wy * s.scale), 1, 1)];

describe('velocityFlow (stroke speed -> flow)', () => {
  it('velocity 1 is always full flow, 0 is none', () => {
    for (const dt of [1, 16, 200]) expect(velocityFlow(1, dt)).toBe(1);
    expect(velocityFlow(0, 16)).toBe(0);
  });

  it('at the reference pace, flow equals velocity', () => {
    expect(velocityFlow(0.5, REF_DWELL_MS)).toBeCloseTo(0.5);
    expect(velocityFlow(0.3, REF_DWELL_MS)).toBeCloseTo(0.3);
  });

  it('slower strokes (more time per dab) lay down more, faster ones less - monotonic, bounded', () => {
    const slow = velocityFlow(0.5, 64);
    const ref = velocityFlow(0.5, 16);
    const fast = velocityFlow(0.5, 2);
    expect(slow).toBeGreaterThan(ref);
    expect(fast).toBeLessThan(ref);
    expect(velocityFlow(0.5, 1e6)).toBeLessThanOrEqual(1);
    expect(velocityFlow(0.5, 0)).toBeGreaterThan(0);
    expect(velocityFlow(0.5, Number.NaN)).toBeCloseTo(0.5);
  });
});

describe('tips', () => {
  it('soft falls off smoothly to zero at the rim; hard is solid with a 1px rim', () => {
    expect(tipAlpha('soft', 0, 32)).toBe(1);
    expect(tipAlpha('soft', 0.5, 32)).toBeCloseTo(0.5);
    expect(tipAlpha('soft', 1, 32)).toBe(0);
    expect(tipAlpha('hard', 0.9, 32)).toBe(1);
    expect(tipAlpha('hard', 1 - 0.5 / 32, 32)).toBeCloseTo(0.5);
  });

  it('cloud is broken up by noise and never exceeds soft', () => {
    expect(tipAlpha('cloud', 0.3, 32, 0.1)).toBeLessThan(tipAlpha('cloud', 0.3, 32, 0.9));
    for (const n of [0, 0.5, 1]) expect(tipAlpha('cloud', 0.4, 32, n)).toBeLessThanOrEqual(tipAlpha('soft', 0.4, 32) + 1e-9);
  });
});

describe('ColourStroke', () => {
  it('paints premultiplied colour; opacity is a cap that overlapping dabs never pass', () => {
    const s = rgbaStore();
    const st = new ColourStroke(s, { mode: 'paint', colour: 0xff0000, opacity: 0.5, tip: 'hard', radius: 64 });
    for (let i = 0; i < 10; i++) st.dab(1000, 1000, 1);
    const [r, g, b, a] = px(s, 1000, 1000);
    expect(a).toBe(128);
    expect(r).toBe(128); // premultiplied: 255 * 0.5
    expect(g).toBe(0);
    expect(b).toBe(0);
    expect(s.tileCount).toBe(1);
  });

  it('flow < 1 builds up toward the cap over repeated dabs', () => {
    const s = rgbaStore();
    const st = new ColourStroke(s, { mode: 'paint', colour: 0x00ff00, opacity: 1, tip: 'hard', radius: 64 });
    st.dab(500, 500, 0.25);
    const a1 = px(s, 500, 500)[3];
    st.dab(500, 500, 0.25);
    const a2 = px(s, 500, 500)[3];
    expect(a1).toBeGreaterThan(50);
    expect(a1).toBeLessThan(80);
    expect(a2).toBeGreaterThan(a1);
    for (let i = 0; i < 60; i++) st.dab(500, 500, 0.25);
    expect(px(s, 500, 500)[3]).toBe(255);
  });

  it('paints over existing colour from the before-stroke pixel, and erase removes', () => {
    const s = rgbaStore();
    new ColourStroke(s, { mode: 'paint', colour: 0x0000ff, opacity: 1, tip: 'hard', radius: 64 }).dab(800, 800);
    expect(px(s, 800, 800)).toEqual([0, 0, 255, 255]);
    new ColourStroke(s, { mode: 'paint', colour: 0xff0000, opacity: 0.5, tip: 'hard', radius: 64 }).dab(800, 800);
    const mixed = px(s, 800, 800);
    [128, 0, 128, 255].forEach((v, i) => expect(Math.abs(mixed[i] - v)).toBeLessThanOrEqual(1));
    new ColourStroke(s, { mode: 'erase', colour: 0, opacity: 1, tip: 'hard', radius: 200 }).dab(800, 800);
    expect(px(s, 800, 800)).toEqual([0, 0, 0, 0]);
    expect(s.tileCount).toBe(0); // fully erased tiles disappear
  });

  it('erasing where nothing is painted creates no tile; soft edges stay inside the radius', () => {
    const s = rgbaStore();
    new ColourStroke(s, { mode: 'erase', colour: 0, opacity: 1, tip: 'soft', radius: 64 }).dab(300, 300);
    expect(s.tileCount).toBe(0);
    new ColourStroke(s, { mode: 'paint', colour: 0xffffff, opacity: 1, tip: 'soft', radius: 64 }).dab(300, 300);
    expect(px(s, 300 + 80, 300)[3]).toBe(0);
    expect(px(s, 300, 300)[3]).toBeGreaterThan(200);
  });

  it('is deterministic (cloud noise is seeded, world space)', () => {
    const a = rgbaStore();
    const b = rgbaStore();
    for (const s of [a, b]) {
      const st = new ColourStroke(s, { mode: 'paint', colour: 0x336699, opacity: 0.8, tip: 'cloud', radius: 300 });
      for (let x = 200; x < 1400; x += 60) st.dab(x, 700 + Math.sin(x) * 40, 0.6);
    }
    expect(a.checksum()).toBe(b.checksum());
    expect(a.tileCount).toBeGreaterThan(0);
  });

  it('refuses an R8 store', () => {
    expect(() => new ColourStroke(new SparseMaskTiles({ worldSize: 1024, scale: 0.5, tileSize: 512 }), { mode: 'paint', colour: 0, opacity: 1, tip: 'soft', radius: 8 })).toThrow(/RGBA/);
  });
});
