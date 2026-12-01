import { describe, expect, it } from 'vitest';
import { depthBandColour, depthBandSample } from './depthBands';
import { lookUniforms, resolveLook } from './resolve';
import { BUILTIN_THEMES } from './builtins';
import { LOOK_FIELDS, LOOK_KEYS, type LookSettings } from './types';

/** AU5 sea depth bands. These numbers are what `engine/shaders/terrain.ts` draws - the GLSL and
 * WGSL mirror `depthBands.ts` line for line, so a change here must change all three. */
const look = (over: Partial<LookSettings> = {}): LookSettings => resolveLook('adventure', { depthBands: 0.5, depthCount: 4, depthSpacing: 50, depthStyle: 'steps', ...over });

describe('depth bands', () => {
  it('is off by default, and off means no change at all', () => {
    const base = resolveLook('adventure', {});
    expect(base.depthBands).toBe(0);
    const s = depthBandSample(120, base);
    expect(s).toEqual({ q: 0, tint: 0, line: 0 });
    const water = [0.3, 0.5, 0.6] as const;
    expect(depthBandColour(water, 120, base, [1, 1, 1], [0, 0, 0])).toEqual([...water]);
  });

  it('steps from the shallowest band at the coast to the deepest, then stays there', () => {
    const l = look();
    // Band edges at 50, 100, 150; the 4th band runs from 150 px out to the open sea.
    expect(depthBandSample(10, l).q).toBe(0);
    expect(depthBandSample(60, l).q).toBeCloseTo(1 / 3, 6);
    expect(depthBandSample(120, l).q).toBeCloseTo(2 / 3, 6);
    expect(depthBandSample(160, l).q).toBe(1);
    expect(depthBandSample(5000, l).q).toBe(1);
    // Land (a negative distance never reaches the sea branch) reads as the shallowest band.
    expect(depthBandSample(-30, l).q).toBe(0);
  });

  it('one band is a flat tint, and the tint is the strength', () => {
    const l = look({ depthCount: 1 });
    expect(depthBandSample(400, l).q).toBe(0);
    expect(depthBandSample(400, l).tint).toBe(0.5);
    expect(depthBandColour([1, 1, 1], 400, l, [0, 0, 0], [0, 0, 0])).toEqual([0.5, 0.5, 0.5]);
  });

  it('lines draw at the band edges only - never on the shoreline or past the last band', () => {
    const l = look({ depthStyle: 'lines' });
    expect(depthBandSample(0, l).line).toBe(0);
    expect(depthBandSample(50, l).line).toBeGreaterThan(0.4);
    expect(depthBandSample(150, l).line).toBeGreaterThan(0.4);
    expect(depthBandSample(200, l).line).toBe(0); // the last band edge is the open sea
    expect(depthBandSample(75, l).line).toBe(0);
    // "lines" leaves the water colour alone between the lines; "both" tints as well.
    expect(depthBandSample(75, l).tint).toBe(0);
    expect(depthBandSample(75, look({ depthStyle: 'both' })).tint).toBe(0.5);
    expect(depthBandSample(75, look({ depthStyle: 'steps' })).line).toBe(0);
  });

  it('anti-aliasing softens the edge without moving it', () => {
    const l = look();
    const hard = depthBandSample(49.9, l).q;
    const soft = depthBandSample(49.9, l, 0.1).q;
    expect(hard).toBe(0);
    expect(soft).toBeGreaterThan(0);
    expect(soft).toBeLessThan(1 / 3);
    expect(depthBandSample(25, l, 0.1).q).toBe(0);
  });

  it('every theme brings its own shallow / deep pair, and both are real colours', () => {
    for (const t of BUILTIN_THEMES) {
      const l = resolveLook(t.id, {});
      expect(l.depthShallow, t.id).toMatch(/^#[0-9a-f]{6}$/);
      expect(l.depthDeep, t.id).toMatch(/^#[0-9a-f]{6}$/);
      expect(l.depthShallow, `${t.id} shallow should differ from deep`).not.toBe(l.depthDeep);
    }
  });

  it('the six keys are in the registry, resolve and reach the uniforms', () => {
    for (const k of ['depthBands', 'depthCount', 'depthSpacing', 'depthStyle', 'depthShallow', 'depthDeep'] as const) {
      expect(LOOK_KEYS).toContain(k);
      expect(LOOK_FIELDS[k]).toBeTruthy();
    }
    const u = lookUniforms(look({ depthStyle: 'both' }));
    expect(u.depth).toEqual([0.5, 4, 50, 2]);
    expect(u.depthShallow).toHaveLength(3);
    expect(u.depthDeep).toHaveLength(3);
    // Out-of-range values are clamped by sanitizeOverrides before they ever reach the shader.
    expect(resolveLook('adventure', { depthCount: 99 }).depthCount).toBe(8);
    expect(resolveLook('adventure', { depthBands: -1 }).depthBands).toBe(0);
  });
});
