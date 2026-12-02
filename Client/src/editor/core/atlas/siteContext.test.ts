import { describe, expect, it } from 'vitest';
import { hashBytes } from './detailResample';
import { readSiteContext, siteContext, siteElevationTile, siteLandTile, siteRiver, siteTileKeys, type SiteContext, type SiteGeometry } from './siteContext';

/** Parent: sea east of x = 100, land west; elevation rises to the west. */
const sampler = {
  land: (x: number) => (x < 100 ? 255 : 0),
  elevation: (x: number) => (x < 100 ? Math.max(0, Math.min(255, Math.round((100 - x) * 2))) : 0),
  freshwater: () => 0,
  biomeWeights: () => [0, 0, 0, 0, 0, 200, 0, 0, 0],
};

describe('site context (Plan 12 S5)', () => {
  it('reads coast facing, river, height, biome, territory and roads', () => {
    const ctx = siteContext({
      at: { x: 98, y: 50 },
      sampler,
      regions: [{ id: 'r', layer: 'l', points: [0, 0, 200, 0, 200, 100, 0, 100], name: 'Aldmark', factionId: 'f1' } as never],
      paths: [{ id: 'p', layer: 'l', points: [98, 0, 98, 100], style: 'x', colour: '#000000', width: 2 } as never],
      rivers: [{ id: 'wg1.3', points: [90, 20, 99, 60], width: 4, roughness: 0, meander: 0, fadeIn: true, taper: true, seed: 1 }],
      featureNames: { 'wg1.3': { kind: 'river', name: 'Silverrun', at: '2026-12-01T00:00:00.000Z' } },
      elevationPeakM: 5100,
      kmPerPx: 5,
    });
    expect(ctx.coast.present).toBe(true);
    expect(ctx.coast.facingDeg).toBeGreaterThan(60);
    expect(ctx.coast.facingDeg).toBeLessThan(120);
    expect(ctx.river).toMatchObject({ present: true, id: 'wg1.3', name: 'Silverrun' });
    expect(ctx.river.flowDeg! > 150 && ctx.river.flowDeg! < 180).toBe(true);
    expect(ctx.heightM).toBe(Math.round((4 / 255) * 5100));
    expect(ctx.biome).toBe('forest-floor');
    expect(ctx.territory).toEqual({ name: 'Aldmark', factionId: 'f1' });
    expect(ctx.roads).toEqual([0, 180]);
    expect(readSiteContext(JSON.parse(JSON.stringify(ctx)))).toEqual(ctx);
  });

  it('inland with no water: no coast, no river', () => {
    const ctx = siteContext({ at: { x: 20, y: 50 }, sampler, regions: [], paths: [], kmPerPx: 5 });
    expect(ctx.coast).toEqual({ present: false });
    expect(ctx.river).toEqual({ present: false });
    expect(ctx.roads).toEqual([]);
  });

  it('builds a site: sea on the facing side, a river along the flow; golden', () => {
    const ctx: SiteContext = { coast: { present: true, facingDeg: 90 }, river: { present: true, id: 'wg1.3', flowDeg: 90 }, heightM: 80, slopeDeg: 1, roads: [] };
    const g: SiteGeometry = { width: 2048, height: 1024, scale: 0.5, tileSize: 256, seed: 42 };
    const keys = siteTileKeys(g);
    expect(keys).toHaveLength(8);
    let h = 0x811c9dc5;
    let westLand = 0;
    let eastLand = 0;
    for (const k of keys) {
      const land = siteLandTile(ctx, g, k);
      if (land) {
        h = hashBytes(land, h);
        const tx = k % 65536;
        const sum = land.reduce((a, v) => a + (v >= 128 ? 1 : 0), 0);
        if (tx === 0) westLand += sum;
        if (tx === 3) eastLand += sum;
        const elev = siteElevationTile(4, land, g, k);
        if (elev) h = hashBytes(elev, h);
        // Split-independent: the same tile again is the same bytes.
        expect(hashBytes(siteLandTile(ctx, g, k)!)).toBe(hashBytes(land));
      }
    }
    expect(westLand).toBeGreaterThan(eastLand);
    const river = siteRiver(ctx, g)!;
    expect(river.id).toBe('wg1.3');
    expect(river.points[0]).toBeLessThan(river.points[river.points.length - 2]);
    expect(h).toBe(GOLDEN);
  });
});

// Pinned once; changing the site builder changes every From-context child made from now on.
const GOLDEN = 3443246730;
