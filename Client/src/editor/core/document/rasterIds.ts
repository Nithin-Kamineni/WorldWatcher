/** Raster ids vs layer ids (Phase 3).
 *
 * Most raster layers own exactly one R8 tile store, under their own layer id. A texture-paint
 * layer owns up to 16 - one weight mask per material slot (editor/core/paint/materials.ts):
 * slot 0 is the layer id itself (so a Phase 1 texture layer's flat-colour paint carries over as
 * its first material), slot i > 0 is `${layerId}~m${i}`.
 *
 * `TileRef.layer`, the journal's raster records and `Editor.raster` all key on the RASTER id; the
 * document's layer list keys on the LAYER id. `rasterOwner` maps one to the other, which is what
 * save, copy and layer delete use to decide which stores belong to a live layer. Pure. */

/** Separates a layer id from a sub-store suffix. Layer ids never contain it (newId: `kind_xxx`). */
export const RASTER_SUB_SEPARATOR = '~';

/** The layer a raster id belongs to. */
export function rasterOwner(rasterId: string): string {
  const i = rasterId.indexOf(RASTER_SUB_SEPARATOR);
  return i < 0 ? rasterId : rasterId.slice(0, i);
}

/** Does `rasterId` belong to `layerId` (its own store or one of its sub-stores)? */
export function ownsRaster(layerId: string, rasterId: string): boolean {
  return rasterId === layerId || (rasterId.startsWith(layerId) && rasterId[layerId.length] === RASTER_SUB_SEPARATOR);
}
