/** Phase 7 floors: the scene shows only one floor's layers (document/battle.ts `offFloorLayerIds`).
 *
 * Every layer renderer already exposes its per-layer containers (`containersFor(layerId)`, the
 * Phase 8 export hook) and sets their `visible` from `layer.visible` - some every frame, some only
 * when the layer changes. So the hider runs after the renderers each frame and:
 *   - hides every container of an off-floor layer (re-applied each frame, so a container a
 *     renderer (re)creates or re-shows - a new item, a context-loss rebuild - is caught at once);
 *   - when a container stops being off-floor, gives it back `layer.visible` (what every renderer
 *     sets), because a renderer that syncs only on change would otherwise leave it hidden.
 *
 * Cost: a few map lookups per off-floor layer per frame; nothing at all on a one-floor map (the
 * work list is cached per doc identity + floor). */
import type { Container } from 'pixi.js';
import { offFloorLayerIds } from '../core/document/battle';
import { findLayer } from '../core/document/createDocument';
import type { MapProjectDoc } from '../core/document/types';

export class FloorHider {
  private hidden = new Map<Container, string>();
  private cacheDoc: MapProjectDoc | null = null;
  private cacheFloor = '';
  private off: string[] = [];

  /** `floorId` = the floor to show; `containers(id)` = every container drawing layer `id`. */
  apply(doc: MapProjectDoc, floorId: string, containers: (layerId: string) => readonly (Container | null | undefined)[]): void {
    if (doc !== this.cacheDoc || floorId !== this.cacheFloor) {
      this.cacheDoc = doc;
      this.cacheFloor = floorId;
      this.off = doc.floors && doc.floors.length > 1 ? offFloorLayerIds(doc, floorId) : [];
    }
    const now = new Map<Container, string>();
    for (const id of this.off)
      for (const c of containers(id)) {
        if (!c || c.destroyed) continue;
        c.visible = false;
        now.set(c, id);
      }
    for (const [c, id] of this.hidden) {
      if (now.has(c) || c.destroyed) continue;
      c.visible = findLayer(doc, id)?.visible ?? false;
    }
    this.hidden = now;
  }

  /** Containers the hider currently holds hidden (tests / the perf HUD). */
  get hiddenCount(): number {
    return this.hidden.size;
  }
}
