import { describe, expect, it } from 'vitest';
import { sampleDabTip, tipFromRgba, type DabTip } from '../../../engine/dabTip';
import { SparseMaskTiles } from '../../../engine/maskTiles';
import { ColourStroke } from './colourBrush';
import { activeCustomBrush, brushJitter, brushSpacing, clampBrushParams, customDab, setActiveCustomBrush, type CustomBrush } from './customBrush';

/** A 4x4 tip: only the right half paints. */
function halfTip(): DabTip {
  const alpha = new Float32Array(16);
  for (let y = 0; y < 4; y++) for (let x = 2; x < 4; x++) alpha[y * 4 + x] = 1;
  return { size: 4, alpha };
}

const brush: CustomBrush = { id: 'b1', name: 'Splat', spacing: 0.5, scatter: 0.5, rotationJitter: 1 };

describe('dab tips', () => {
  it('samples inside the circle only, rotated by the dab angle', () => {
    const t = halfTip();
    expect(sampleDabTip(t, 0.6, 0)).toBeCloseTo(1, 5);
    expect(sampleDabTip(t, -0.6, 0)).toBe(0);
    expect(sampleDabTip(t, 0.9, 0.9)).toBe(0); // outside the inscribed circle
    // Half a turn: the left half paints.
    expect(sampleDabTip(t, -0.6, 0, -1, 0)).toBeCloseTo(1, 5);
    expect(sampleDabTip(t, 0.6, 0, -1, 0)).toBe(0);
  });

  it('builds a tip from alpha, else from darkness, fitted into a square', () => {
    const rgba = new Uint8Array(2 * 1 * 4);
    rgba.set([0, 0, 0, 255, 255, 255, 255, 0]); // opaque black, transparent white
    const t = tipFromRgba(rgba, 2, 1, 2);
    // 2x1 centred in a 2x2: row 0 is half padding... the top row samples the image row.
    expect(t.alpha.length).toBe(4);
    expect(Math.max(...t.alpha)).toBeGreaterThan(0.9);
    expect(Math.min(...t.alpha)).toBe(0);
    const grey = new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]); // no transparency: darkness
    const g = tipFromRgba(grey, 2, 1, 2);
    expect(Math.max(...g.alpha)).toBeCloseTo(1, 5);
  });

  it('stamps a tipped dab into R8 tiles without touching the round path', () => {
    const tiles = new SparseMaskTiles({ worldSize: 512, scale: 1, tileSize: 256 });
    tiles.stampDab({ x: 100, y: 100, radius: 40, hardness: 1, mode: 'add', strength: 1, tip: halfTip() });
    expect(tiles.sample(125, 100)).toBe(255);
    expect(tiles.sample(75, 100)).toBe(0);
    // Erase with the same tip clears the right half again.
    tiles.stampDab({ x: 100, y: 100, radius: 40, hardness: 1, mode: 'erase', strength: 1, tip: halfTip() });
    expect(tiles.sample(125, 100)).toBe(0);
    // The round dab is unchanged by the new field.
    const a = new SparseMaskTiles({ worldSize: 512, scale: 1, tileSize: 256 });
    const b = new SparseMaskTiles({ worldSize: 512, scale: 1, tileSize: 256 });
    a.stampDab({ x: 60, y: 60, radius: 30, hardness: 0.5, mode: 'add', strength: 0.8 });
    b.stampDab({ x: 60, y: 60, radius: 30, hardness: 0.5, mode: 'add', strength: 0.8, tip: undefined });
    expect(a.checksum()).toBe(b.checksum());
  });

  it('paints a tipped colour dab', () => {
    const store = new SparseMaskTiles({ worldSize: 256, scale: 1, tileSize: 256, channels: 4 });
    const stroke = new ColourStroke(store, { mode: 'paint', colour: 0xff0000, opacity: 1, tip: 'hard', radius: 40, customTip: halfTip() });
    stroke.dab(100, 100, 1, 1);
    const px = store.readRegion(125, 100, 1, 1);
    expect(px[0]).toBe(255);
    expect(px[3]).toBe(255);
    expect(store.readRegion(75, 100, 1, 1)[3]).toBe(0);
  });
});

describe('custom brushes', () => {
  it('jitters deterministically from the world position', () => {
    const a = brushJitter(brush, 10.1, 20.2, 50);
    expect(brushJitter(brush, 10.1, 20.2, 50)).toEqual(a);
    expect(brushJitter(brush, 30, 20.2, 50)).not.toEqual(a);
    expect(Math.hypot(a.dx, a.dy)).toBeLessThanOrEqual(25 + 1e-9);
    expect(Math.abs(a.angle)).toBeLessThanOrEqual(Math.PI);
    const still = brushJitter({ ...brush, scatter: 0, rotationJitter: 0 }, 10, 20, 50);
    expect(still).toMatchObject({ dx: 0, dy: 0, angle: 0, cos: 1, sin: 0 });
    // Golden: changing the hash changes every saved brush stroke.
    expect([a.dx.toFixed(4), a.dy.toFixed(4), a.angle.toFixed(4)]).toMatchSnapshot();
  });

  it('is per-editor UI state that brings its own spacing', () => {
    const editor = {};
    expect(activeCustomBrush(editor)).toBeNull();
    expect(brushSpacing(editor, 0.2)).toBe(0.2);
    expect(customDab(editor, 1, 2, 3)).toBeNull();
    setActiveCustomBrush(editor, { brush, tip: halfTip() });
    expect(brushSpacing(editor, 0.2)).toBe(1); // 0.5 of the diameter = 1 radius
    expect(customDab(editor, 1, 2, 3)?.tip.size).toBe(4);
    setActiveCustomBrush(editor, null);
    expect(activeCustomBrush(editor)).toBeNull();
    expect(clampBrushParams({ spacing: 99, scatter: -1 })).toEqual({ spacing: 4, scatter: 0, rotationJitter: 0 });
  });
});
