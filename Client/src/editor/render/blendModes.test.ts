import { describe, expect, it } from 'vitest';
import { createDocument } from '../core/document/createDocument';
import type { MapProjectDoc } from '../core/document/types';
import { needsBackBuffer, syncBackBuffer } from './blendModes';

describe('back buffer only when a blend needs it (ED3a 6)', () => {
  const withBlend = (doc: MapProjectDoc, blend: string, kind?: string): MapProjectDoc => ({
    ...doc,
    groups: doc.groups.map((g, gi) => (gi === 0 ? { ...g, layers: g.layers.map((l, li) => (li === g.layers.length - 1 ? { ...l, blend: blend as never, ...(kind ? { kind: kind as never } : {}) } : l)) } : g)),
  });

  it('is off for a fresh map and normal / multiply / screen layers, on for overlay and soft light', () => {
    const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
    expect(needsBackBuffer(doc)).toBe(false);
    expect(needsBackBuffer(withBlend(doc, 'multiply', 'colourPaint'))).toBe(false);
    expect(needsBackBuffer(withBlend(doc, 'overlay', 'colourPaint'))).toBe(true);
    expect(needsBackBuffer(withBlend(doc, 'softLight', 'stamps'))).toBe(true);
    // Land always draws normal, whatever its record says.
    expect(needsBackBuffer(withBlend(doc, 'overlay', 'land'))).toBe(false);
  });

  it('an overlay-blended trace image needs it too', () => {
    const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
    const trace = { kind: 'trace', id: 'o1', layer: 'x', assetId: 'a', cx: 0, cy: 0, scale: 1 } as const;
    expect(needsBackBuffer({ ...doc, overlays: [{ ...trace, blend: 'multiply' }] } as MapProjectDoc)).toBe(false);
    expect(needsBackBuffer({ ...doc, overlays: [{ ...trace, blend: 'overlay' }] } as MapProjectDoc)).toBe(true);
  });

  it('flips only the WebGL system flag; WebGPU (no backBuffer) is left alone', () => {
    const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
    const gl = { backBuffer: { useBackBuffer: true } };
    syncBackBuffer(gl, doc);
    expect(gl.backBuffer.useBackBuffer).toBe(false);
    syncBackBuffer(gl, withBlend(doc, 'overlay', 'colourPaint'));
    expect(gl.backBuffer.useBackBuffer).toBe(true);
    expect(() => syncBackBuffer({}, doc)).not.toThrow();
    expect(() => syncBackBuffer(null, doc)).not.toThrow();
  });
});
