import { describe, expect, it } from 'vitest';
import { buildWorld } from '../worldgen/pipeline';
import { previewFromBuild, previewMasks, previewSpec } from '../worldgen/preview';
import { normalizeWorldSettings } from '../worldgen/settings';
import { previewKingdoms } from './previewPeople';

describe('previewKingdoms (New map Kingdoms tab, engine kinds)', () => {
  const settings = normalizeWorldSettings({ seed: 4242, landPct: 32, continents: 3, paintBiomes: true });
  const spec = previewSpec(settings, 'sphere', 2, 256, 128);
  const wp = previewFromBuild(buildWorld(spec), 0);
  const { mask } = previewMasks(wp, true);
  const opts = { canvasW: 8192, projection: 'equirect' as const, latitudes: [90, -90] as [number, number], kmPerPx: null };

  it('claims land only, honours the count, places one capital per kingdom, fast enough to redraw', () => {
    const out = previewKingdoms(wp, mask, opts, { seed: 7, kingdoms: 5, settlements: 1, cultures: 3 });
    expect(out.kingdoms.length).toBe(5);
    expect(out.capitals.length).toBe(5);
    let claimed = 0;
    for (let i = 0; i < out.owner.length; i++) {
      if (out.owner[i] < 0) continue;
      claimed++;
      expect(mask[i]).toBeGreaterThanOrEqual(128);
      expect(out.owner[i]).toBeLessThan(5);
    }
    expect(claimed).toBeGreaterThan(100);
    for (const c of out.capitals) {
      expect(c.x).toBeGreaterThanOrEqual(0);
      expect(c.x).toBeLessThan(256);
      expect(c.y).toBeGreaterThanOrEqual(0);
      expect(c.y).toBeLessThan(128);
    }
    // a preview redraw budget: ~100 ms cold in node here (2026-12-02); generous for slower machines
    expect(out.ms).toBeLessThan(1500);
  });

  it('is deterministic and "auto" picks a count from the land', () => {
    const a = previewKingdoms(wp, mask, opts, { seed: 7, kingdoms: null, settlements: 1, cultures: 3 });
    const b = previewKingdoms(wp, mask, opts, { seed: 7, kingdoms: null, settlements: 1, cultures: 3 });
    expect(a.kingdoms.length).toBeGreaterThan(0);
    expect(Array.from(a.owner)).toEqual(Array.from(b.owner));
  });
});
