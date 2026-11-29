import { describe, expect, it } from 'vitest';
import { cumulativeLengths } from './spline';
import { buildStrokeMesh } from './strokeMesh';
import { clearVectorDrafts, setPathDraft, vectorDrafts } from './drafts';

describe('stroke mesh', () => {
  it('a straight line gives a strip of the right width, u = arc length, v across', () => {
    const xy = [0, 0, 50, 0, 100, 0];
    const m = buildStrokeMesh(xy, cumulativeLengths(xy), 5);
    expect(m.length).toBe(100);
    expect(Array.from(m.positions)).toEqual([0, -5, 0, 5, 50, -5, 50, 5, 100, -5, 100, 5]);
    expect(Array.from(m.uvs)).toEqual([0, 0, 0, 1, 50, 0, 50, 1, 100, 0, 100, 1]);
    expect(m.indices.length).toBe(12);
  });

  it('a closed square repeats the first sample with u = the loop length; inset moves inward', () => {
    const sq = [0, 0, 100, 0, 100, 100, 0, 100];
    const m = buildStrokeMesh(sq, cumulativeLengths(sq, true), 2, true, { inset: 2 });
    expect(m.length).toBe(400);
    expect(m.uvs[4 * 4]).toBe(400);
    // Clockwise on screen: the right-hand side is inside, so the inset strip lies within [0,100].
    for (let i = 0; i < m.positions.length; i++) expect(m.positions[i]).toBeGreaterThanOrEqual(-1e-9);
    for (let i = 0; i < m.positions.length; i++) expect(m.positions[i]).toBeLessThanOrEqual(100 + 1e-9);
  });

  it('miter is limited on a hairpin', () => {
    const xy = [0, 0, 100, 0, 0, 1];
    const m = buildStrokeMesh(xy, cumulativeLengths(xy), 4, false, { miterLimit: 3 });
    const tip = Math.hypot(m.positions[4] - 100, m.positions[5]);
    expect(tip).toBeLessThanOrEqual(12 + 1e-6);
  });
});

describe('drafts', () => {
  it('versions bump only on change', () => {
    const ed = {};
    const v0 = vectorDrafts(ed).version;
    const p = { id: 'd', layer: 'L', points: [0, 0, 1, 1], style: 'solid' as const, colour: '#000000', width: 2 };
    setPathDraft(ed, p);
    setPathDraft(ed, p);
    expect(vectorDrafts(ed).version).toBe(v0 + 1);
    clearVectorDrafts(ed);
    clearVectorDrafts(ed);
    expect(vectorDrafts(ed).version).toBe(v0 + 2);
  });
});
