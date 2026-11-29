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
 *
 * What a player sees of a LINKED ENTITY (an article's body, an NPC's secrets) is not decided
 * here: the server's link resolver redacts that (`services/atlas_links.py`, `player=True`). */
import { rasterOwner } from '../document/rasterIds';
import type { Layer, MapProjectDoc } from '../document/types';
import type { PinItem } from '../document/pins';
import type { OverlayItem } from '../document/overlays';
import type { RegionItem } from '../document/vector';

/** Ids of every GM-only layer. */
export function gmOnlyLayerIds(doc: Pick<MapProjectDoc, 'groups'>): Set<string> {
  const out = new Set<string>();
  for (const g of doc.groups) for (const l of g.layers) if (l.gmOnly) out.add(l.id);
  return out;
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
export function playerDocument(doc: MapProjectDoc): MapProjectDoc {
  const gm = gmOnlyLayerIds(doc);
  const keep = notOn(gm);
  const layerById = new Map<string, Layer>();
  for (const g of doc.groups) for (const l of g.layers) layerById.set(l.id, l);

  const groups = doc.groups.map((g) => {
    const layers = g.layers.filter((l) => !l.gmOnly).map((l) => (l.gmOnly === false ? l : { ...l, gmOnly: false }));
    return { ...g, layers };
  });
  const objects: MapProjectDoc['objects'] = {};
  for (const [k, v] of Object.entries(doc.objects)) if (!gm.has(k)) objects[k] = v;

  const pins = doc.pins.filter((p) => isPinPlayerVisible(p, layerById.get(p.layer))).map(stripPin);
  const regions = doc.regions.filter(keep).map(stripRegion);
  const overlays = doc.overlays.filter((o: OverlayItem) => keep(o) && o.kind !== 'trace');

  const { raw: _raw, ...rest } = doc;
  return {
    ...rest,
    groups,
    objects,
    paths: doc.paths.filter(keep),
    shapes: doc.shapes.filter(keep),
    labels: doc.labels.filter(keep),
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
