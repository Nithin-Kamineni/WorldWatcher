/** THE player-visibility filter (Phase 8, Plan Q4, Plan/05 §5.2): what of an atlas document a
 * player may see. ONE pure function used by the Atlas viewer's "preview as players", the player
 * render (Publish builds the player pyramid from it) and - mirrored line for line in
 * `Server/app/services/atlas_visibility.py` - every player-facing endpoint. Both sides run the
 * SAME cases (`playerFilter.cases.json`, read by `visibility.test.ts` and pytest), so the two
 * can't drift.
 *
 * Rules (decided 2026-11-29):
 *  1. A GM-only LAYER is gone, and with it everything on it: its stamps, paths, shapes,
 *     territories, labels, overlays, pins (a GM-only pin group is a GM-only `pins` layer) and its
 *     raster tiles (every sub-store, rasterIds.ts).
 *  2. A GM-only PIN is gone. A pin linked to a NOTE is gone too - notes are DM content (6R).
 *  3. A GM-only TERRITORY (a secret faction, 7R) keeps its shape - the shape is art - but loses
 *     its faction link and its name. To hide the shape too, put it on a GM-only layer. It also
 *     draws in its OWN colour, never the faction's (RegionRenderer), so the render can't leak it.
 *  4. Trace images are GM reference (never exported) and are gone.
 *  5. `raw` (import reports, unknown parts) is gone.
 *  6. The `gmOnly` flags themselves are dropped from what remains.
 *  7. (Plan/10 GLB2) The UNEXPLORED layer (document/unexplored.ts) is what hides things, so it is
 *     always KEPT (its tiles too), even if flagged GM-only. When the document has one and the
 *     caller passes `isUnexplored(x, y)` (image px -> under the blackout?), what lies under it is
 *     dropped: pins and labels whose anchor point is under it; territories (incl. detail-map
 *     links) ENTIRELY under it (`polygonFullyUnexplored`: every vertex and every interior grid
 *     sample). A partly covered territory keeps its shape - the viewer masks its outline. With no
 *     Unexplored layer the sampler is ignored (output unchanged). The sampler comes from the mask
 *     store (client) or the tiles on disk (server, services/unexplored_mask.py); the shared cases
 *     carry a tiny inline mask.
 *  8. (Plan 12 S6, S8, S12) `people`, `magic` and `city` (worldgen/people/record.ts: why each town is here, kingdoms' facts,
 *     landmark names - GM facts, some from GM-only layers) is gone whole. Pin `tier` and a pins
 *     layer's `showFromTier` are view choices, not visibility: they pass through untouched.
 *
 * What a player sees of a LINKED ENTITY (an article's body, an NPC's secrets) is not decided
 * here: the server's link resolver redacts that (`services/atlas_links.py`, `player=True`). */
import { rasterOwner } from '../document/rasterIds';
import type { Layer, MapProjectDoc } from '../document/types';
import type { PinItem } from '../document/pins';
import type { OverlayItem } from '../document/overlays';
import type { RegionItem } from '../document/vector';

/** Ids of every GM-only layer (never the Unexplored layer: rule 7). */
export function gmOnlyLayerIds(doc: Pick<MapProjectDoc, 'groups'>): Set<string> {
  const out = new Set<string>();
  for (const g of doc.groups) for (const l of g.layers) if (l.gmOnly && l.kind !== 'unexplored') out.add(l.id);
  return out;
}

/** Image px -> is this point under the blackout? */
export type UnexploredSampler = (x: number, y: number) => boolean;

/** Interior samples per bbox side for `polygonFullyUnexplored` (mirrored in Python). */
export const COVER_GRID = 8;

/** Even-odd point in polygon over flat [x0, y0, x1, y1, ...] (mirrored in Python). */
export function pointInFlatPolygon(pts: readonly number[], x: number, y: number): boolean {
  let inside = false;
  const n = pts.length >> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2];
    const yi = pts[i * 2 + 1];
    const xj = pts[j * 2];
    const yj = pts[j * 2 + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Is a polygon ENTIRELY under the blackout? Every vertex, and every point of a COVER_GRID² grid
 * over its bounds (cell centres) that lies inside it, must be unexplored. A degenerate polygon
 * (< 3 points) counts by its vertices alone; no points at all = not covered. */
export function polygonFullyUnexplored(pts: readonly number[], isUnexplored: UnexploredSampler): boolean {
  if (pts.length < 2) return false;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < pts.length; i += 2) {
    if (!isUnexplored(pts[i], pts[i + 1])) return false;
    minX = Math.min(minX, pts[i]);
    maxX = Math.max(maxX, pts[i]);
    minY = Math.min(minY, pts[i + 1]);
    maxY = Math.max(maxY, pts[i + 1]);
  }
  if (pts.length < 6) return true;
  const w = (maxX - minX) / COVER_GRID;
  const h = (maxY - minY) / COVER_GRID;
  for (let j = 0; j < COVER_GRID; j++) {
    const y = minY + (j + 0.5) * h;
    for (let i = 0; i < COVER_GRID; i++) {
      const x = minX + (i + 0.5) * w;
      if (pointInFlatPolygon(pts, x, y) && !isUnexplored(x, y)) return false;
    }
  }
  return true;
}

export interface PlayerFilterOptions {
  /** Plan/10 GLB2: the Unexplored mask as a sampler. Ignored when the doc has no Unexplored layer. */
  isUnexplored?: UnexploredSampler | null;
}

/** Can a player see this pin? (`layer` = its group; a missing layer counts as hidden.) */
export function isPinPlayerVisible(pin: PinItem, layer: Pick<Layer, 'gmOnly'> | undefined): boolean {
  if (!layer || layer.gmOnly) return false;
  if (pin.gmOnly) return false;
  if (pin.link?.type === 'note') return false;
  return true;
}

function stripPin(p: PinItem): PinItem {
  if (!('gmOnly' in p)) return p;
  const { gmOnly: _g, ...rest } = p;
  return rest;
}

function stripRegion(r: RegionItem): RegionItem {
  if (!r.gmOnly) {
    if (!('gmOnly' in r)) return r;
    const { gmOnly: _g, ...rest } = r;
    return rest;
  }
  const { gmOnly: _g, factionId: _f, name: _n, ...rest } = r;
  return rest;
}

const notOn =
  (gm: ReadonlySet<string>) =>
  <T extends { layer: string }>(it: T): boolean =>
    !gm.has(it.layer);

/** The document as a player may see it. Never mutates `doc`; untouched parts keep identity. */
export function playerDocument(doc: MapProjectDoc, opts: PlayerFilterOptions = {}): MapProjectDoc {
  const gm = gmOnlyLayerIds(doc);
  const keep = notOn(gm);
  const layerById = new Map<string, Layer>();
  for (const g of doc.groups) for (const l of g.layers) layerById.set(l.id, l);
  // Rule 7: only with an Unexplored layer does the sampler apply.
  const hasUnexplored = doc.groups.some((g) => g.layers.some((l) => l.kind === 'unexplored'));
  const under = hasUnexplored && opts.isUnexplored ? opts.isUnexplored : null;
  const visiblePoint = (x: number, y: number) => !under || !under(x, y);

  const groups = doc.groups.map((g) => {
    const layers = g.layers.filter((l) => !l.gmOnly || l.kind === 'unexplored').map((l) => (l.gmOnly === false ? l : { ...l, gmOnly: false }));
    return { ...g, layers };
  });
  const objects: MapProjectDoc['objects'] = {};
  for (const [k, v] of Object.entries(doc.objects)) if (!gm.has(k)) objects[k] = v;

  const pins = doc.pins.filter((p) => isPinPlayerVisible(p, layerById.get(p.layer)) && visiblePoint(p.x, p.y)).map(stripPin);
  const regions = doc.regions.filter((r) => keep(r) && !(under && polygonFullyUnexplored(r.points, under))).map(stripRegion);
  const overlays = doc.overlays.filter((o: OverlayItem) => keep(o) && o.kind !== 'trace');

  const { raw: _raw, people: _people, magic: _magic, city: _city, ...rest } = doc;
  return {
    ...rest,
    groups,
    objects,
    paths: doc.paths.filter(keep),
    shapes: doc.shapes.filter(keep),
    labels: doc.labels.filter((l) => keep(l) && visiblePoint(l.x, l.y)),
    regions,
    overlays,
    pins,
    // Phase 7: battle data reaches players only through battle/floorVisibility.ts.
    walls: [],
    doors: [],
    lights: [],
    raster: { ...doc.raster, tiles: doc.raster.tiles.filter((t) => !gm.has(rasterOwner(t.layer))) },
  };
}
