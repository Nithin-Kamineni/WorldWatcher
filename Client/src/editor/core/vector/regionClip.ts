/** The territory overlap rule (Phase 5, decided 2026-11-29): a territory with a higher sort order
 * hides a lower one's fill AND border inside itself, so a shared frontier gets one border line and
 * no double fill. The stored polygons are never cut - the rule is applied at draw time: the
 * RegionRenderer gives each territory an INVERSE stencil mask made of the outlines of its
 * "hiders" (this module). Changing the sort or deleting the higher one restores the lower.
 *
 * (Not clipper2: clipper2-js 1.2.4's polytree execute returns nothing and its static Difference
 * leaves spikes; a stencil mask is exact to the pixel and costs one mask per clipped territory.)
 * Pure; tested in tools/territoryTool.test.ts. */
import { compareRegionOrder, type RegionItem } from '../document/vector';
import { regionGeometry, type AABB } from './geometry';

function overlaps(a: AABB, b: AABB): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/** The territories that hide part of `item`: same layer, higher in `compareRegionOrder`, drawn
 * bounds overlapping. `candidates` may include anything (an index query); order is kept. */
export function territoryHiders(item: RegionItem, candidates: Iterable<RegionItem>): RegionItem[] {
  const b = regionGeometry(item).bounds;
  const out: RegionItem[] = [];
  for (const h of candidates) {
    if (h.id === item.id || h.layer !== item.layer || compareRegionOrder(h, item) <= 0) continue;
    if (overlaps(regionGeometry(h).bounds, b)) out.push(h);
  }
  return out;
}
