/** Plan 12 S12: the city generator's SITE - what `buildCity` gets to know about the ground.
 *
 * Two sources, one shape (`CityInput`):
 *   - a real map (applyCity.ts `cityInputFor`): the land and freshwater layers sampled on a coarse
 *     grid, doc.rivers, and the From-context record a "Make city map" child carries;
 *   - a blank map or the New map preview: a SYNTHETIC site from the settings (`syntheticSite`), the
 *     very same coast / river builders S5's From-context children use (atlas/siteContext.ts), so a
 *     blank "City" map and a city made from a world pin look alike.
 * Pure. */
import { hash3 } from '../../atlas/childDetail';
import { siteLandTile, siteRiver, type SiteContext, type SiteGeometry } from '../../atlas/siteContext';
import type { CityInput, CitySettings } from './types';

const SALT = 0x0c17e5;

/** The setting a blank map's city is built on: the coast / river / roads its `site` asks for,
 * facing a seeded direction. */
export function syntheticSite(settings: Pick<CitySettings, 'site' | 'seed'>): SiteContext {
  const h = (i: number) => hash3(i, 3, (settings.seed ^ SALT) | 0) >>> 0;
  // Coasts face one of eight directions (south / east more often reads well, but any is fine).
  const facing = (h(1) % 8) * 45;
  const flow = (h(2) % 8) * 45 + 22;
  const s = settings.site;
  const coast = s === 'coast' || s === 'lake' || s === 'cliffside';
  const river = s === 'river';
  const roadsN = s === 'crossroads' ? 4 : s === 'hilltop' ? 2 : 3;
  const base = h(3) % 360;
  const roads: number[] = [];
  for (let i = 0; i < roadsN; i++) {
    let b = (base + Math.round((360 * i) / roadsN) + ((h(10 + i) % 31) - 15)) % 360;
    if (coast) {
      // no road straight out to sea
      const off = ((b - facing + 540) % 360) - 180;
      if (Math.abs(off) < 50) b = (facing + 180 + (off < 0 ? -70 : 70) + 360) % 360;
    }
    roads.push(b);
  }
  roads.sort((a, b) => a - b);
  return {
    coast: coast ? { present: true, facingDeg: facing } : { present: false },
    river: river ? { present: true, flowDeg: flow } : { present: false },
    heightM: s === 'hilltop' || s === 'cliffside' ? 120 : 20,
    slopeDeg: s === 'hilltop' ? 6 : s === 'cliffside' ? 12 : 1,
    roads,
  };
}

/** A site's water as the generator's grid (`w` cells across), plus its river line. Uses the
 * site builders at the grid's own scale, so the coast is the one the land layer would get. */
export function siteWaterGrid(ctx: SiteContext, width: number, height: number, seed: number, w: number): { water: CityInput['water']; rivers: CityInput['rivers'] } {
  const gw = Math.max(8, Math.round(w));
  const gh = Math.max(8, Math.round((gw * height) / width));
  const scale = gw / width;
  const tileSize = Math.max(gw, gh);
  const g: SiteGeometry = { width, height, scale, tileSize, seed };
  const data = new Uint8Array(gw * gh);
  const land = ctx.coast.present ? siteLandTile(ctx, g, 0) : null;
  let any = false;
  if (ctx.coast.present) {
    for (let y = 0; y < gh; y++)
      for (let x = 0; x < gw; x++) {
        const v = land ? land[y * tileSize + x] : 0;
        if (v < 128) {
          data[y * gw + x] = 1;
          any = true;
        }
      }
  }
  const rivers: CityInput['rivers'] = [];
  const r = siteRiver(ctx, g);
  if (r) {
    rivers.push({ points: r.points, width: r.width });
    any = stampRiver(data, gw, gh, width / gw, r.points, r.width) || any;
  }
  return { water: any ? { w: gw, h: gh, data } : null, rivers };
}

/** Mark the grid cells within half a river's width of its centre line. Returns whether any were. */
export function stampRiver(data: Uint8Array, gw: number, gh: number, cell: number, pts: readonly number[], width: number): boolean {
  const half = Math.max(cell * 0.5, width / 2);
  let any = false;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i];
    const ay = pts[i + 1];
    const bx = pts[i + 2];
    const by = pts[i + 3];
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - half) / cell));
    const x1 = Math.min(gw - 1, Math.floor((Math.max(ax, bx) + half) / cell));
    const y0 = Math.max(0, Math.floor((Math.min(ay, by) - half) / cell));
    const y1 = Math.min(gh - 1, Math.floor((Math.max(ay, by) + half) / cell));
    const dx = bx - ax;
    const dy = by - ay;
    const L2 = dx * dx + dy * dy || 1;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const px = (x + 0.5) * cell;
        const py = (y + 0.5) * cell;
        let t = ((px - ax) * dx + (py - ay) * dy) / L2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = ax + dx * t - px;
        const ey = ay + dy * t - py;
        if (ex * ex + ey * ey <= half * half) {
          data[y * gw + x] = 1;
          any = true;
        }
      }
  }
  return any;
}

/** The generator's input for a blank map / the New map preview: the synthetic site on a grid. */
export function cityPreviewInput(settings: CitySettings, width: number, height: number, mPerPx: number): CityInput {
  const ctx = syntheticSite(settings);
  const { water, rivers } = siteWaterGrid(ctx, width, height, settings.seed, Math.min(256, Math.max(32, Math.round(width / 4))));
  return {
    width,
    height,
    mPerPx: mPerPx > 0 ? mPerPx : 0.5,
    water,
    ...(ctx.coast.present ? { coastFacingDeg: ctx.coast.facingDeg } : {}),
    rivers,
    roads: ctx.roads,
    ...(ctx.coast.present ? { downhillDeg: ctx.coast.facingDeg } : settings.site === 'hilltop' ? {} : {}),
  };
}
