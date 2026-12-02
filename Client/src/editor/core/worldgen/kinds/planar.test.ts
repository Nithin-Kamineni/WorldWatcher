/** Plan 12 S13: the planar diagram generator - golden, determinism, the great wheel's planes, no
 * overlapping plane discs, connected graphs, everything on the canvas. */
import { describe, expect, it } from 'vitest';
import { buildPlanar, normalizePlanar, PLANAR_DEFAULTS, PLANAR_LAYOUTS, planarConnected, planarFingerprint, planarOverlaps, planarSummary } from './planar';

const SQ = { width: 4096, height: 4096 };

describe('buildPlanar', () => {
  it('golden', () => {
    expect(planarFingerprint(buildPlanar(SQ, { seed: 7, layout: 'great-wheel' }))).toBe('fa9e1e82');
  });

  it('is deterministic per layout and seeded', () => {
    for (const layout of PLANAR_LAYOUTS) {
      const a = buildPlanar(SQ, { seed: 3, layout });
      expect(planarFingerprint(a)).toBe(planarFingerprint(buildPlanar(SQ, { seed: 3, layout })));
      expect(planarFingerprint(a)).not.toBe(planarFingerprint(buildPlanar(SQ, { seed: 4, layout })));
    }
  });

  it('the great wheel has the 16 outer planes, the four inner planes, the rings and the Outlands', () => {
    const r = buildPlanar(SQ, { seed: 1, layout: 'great-wheel', links: 1 });
    expect(r.planes.filter((p) => p.id.startsWith('outer'))).toHaveLength(16);
    for (const n of ['Mount Celestia', 'The Nine Hells', 'The Abyss', 'Mechanus', 'Limbo', 'Arcadia', 'Ysgard', 'Hades (Gray Waste)']) expect(r.planes.some((p) => p.name === n), n).toBe(true);
    expect(r.planes.filter((p) => ['air', 'earth', 'fire', 'water'].includes(p.id))).toHaveLength(4);
    expect(r.planes.filter((p) => p.ring).map((p) => p.id)).toEqual(['ethereal', 'astral']);
    expect(r.hub?.name).toMatch(/Sigil/);
    expect(r.links.filter((l) => l.kind === 'gate')).toHaveLength(16);
    expect(planarOverlaps(r)).toEqual([]);
    expect(planarConnected(r)).toBe(true);
    // Celestia at the top
    const celestia = r.planes.find((p) => p.name === 'Mount Celestia')!;
    expect(celestia.y).toBeLessThan(2048);
    expect(Math.abs(celestia.x - 2048)).toBeLessThan(1);
  });

  it('every layout: no overlaps, connected, inside the canvas, portals on links', () => {
    for (const layout of PLANAR_LAYOUTS)
      for (const seed of [1, 2, 3, 8, 13]) {
        for (const planes of layout === 'custom' ? [3, 9, 20] : [8]) {
          const r = buildPlanar({ width: 3000, height: 3000 }, { seed, layout, planes, links: 0.5, portals: 1 });
          const tag = `${layout} seed ${seed} planes ${planes}`;
          expect(planarOverlaps(r), tag).toEqual([]);
          expect(planarConnected(r), tag).toBe(true);
          for (const p of r.planes) {
            if (p.ring) continue;
            expect(p.x - p.r, tag).toBeGreaterThanOrEqual(0);
            expect(p.y - p.r, tag).toBeGreaterThanOrEqual(0);
            expect(p.x + p.r, tag).toBeLessThanOrEqual(3000);
            expect(p.y + p.r, tag).toBeLessThanOrEqual(3000);
          }
          for (const o of r.portals) expect(r.links.some((l) => l.a === o.a && l.b === o.b), tag).toBe(true);
          if (layout === 'custom') expect(r.planes.length, tag).toBe(planes);
          expect(planarSummary(r)).toContain('planes');
        }
      }
  });

  it('centres on a non-square canvas and normalises settings', () => {
    const r = buildPlanar({ width: 3000, height: 2000 }, { layout: 'great-wheel' });
    expect(r.planes[0].x).toBe(1500);
    expect(r.planes[0].y).toBe(1000);
    expect(planarOverlaps(r)).toEqual([]);
    expect(normalizePlanar({ layout: 'nope', planes: 99, links: -1 })).toEqual({ ...PLANAR_DEFAULTS, planes: 20, links: 0 });
  });
});
