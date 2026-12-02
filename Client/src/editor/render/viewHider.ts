/** Plan 12 S4: the map views switch hides layers at RENDER time (core/view/mapView.ts
 * `hiddenLayerIds`) - the DM's own eye toggles, the document and the undo history are untouched.
 * Plan 12 S8: a view may also SHOW layers whatever their eye says (`shownLayerIds`: the Magic view
 * shows the hidden Magic zones) - same mechanics in the other direction.
 *
 * Same mechanics as the floor hider (render/floorHider.ts): runs after every renderer's own
 * visibility sync each frame, hides (or shows) every container of a listed layer (so a container a
 * renderer (re)creates is caught at once), and gives a container back `layer.visible` when the
 * view stops listing it. `release()` puts everything back for a region render (exports never see a
 * view); the next frame applies again. Cost: nothing on the Political view (the default); a few
 * lookups per listed layer otherwise. */
import type { Container } from 'pixi.js';
import { findLayer } from '../core/document/createDocument';
import type { MapProjectDoc } from '../core/document/types';
import { hiddenLayerIds, shownLayerIds, type MapViewId } from '../core/view/mapView';

export class ViewHider {
  private hidden = new Map<Container, string>();
  private cacheDoc: MapProjectDoc | null = null;
  private cacheView: MapViewId | null = null;
  private ids: string[] = [];
  private shownIds: string[] = [];

  apply(doc: MapProjectDoc, view: MapViewId, containers: (layerId: string) => readonly (Container | null | undefined)[]): void {
    if (doc !== this.cacheDoc || view !== this.cacheView) {
      this.cacheDoc = doc;
      this.cacheView = view;
      this.ids = hiddenLayerIds(doc, view);
      this.shownIds = shownLayerIds(doc, view);
    }
    if (!this.ids.length && !this.shownIds.length && !this.hidden.size) return;
    const now = new Map<Container, string>();
    for (const [list, vis] of [
      [this.ids, false],
      [this.shownIds, true],
    ] as const)
      for (const id of list)
        for (const c of containers(id)) {
          if (!c || c.destroyed) continue;
          c.visible = vis;
          now.set(c, id);
        }
    for (const [c, id] of this.hidden) {
      if (now.has(c) || c.destroyed) continue;
      c.visible = findLayer(doc, id)?.visible ?? false;
    }
    this.hidden = now;
  }

  /** Put everything the view hid or showed back as the layers have it (a region render). */
  release(doc: MapProjectDoc): void {
    for (const [c, id] of this.hidden) if (!c.destroyed) c.visible = findLayer(doc, id)?.visible ?? false;
    this.hidden.clear();
  }

  get hiddenCount(): number {
    return this.hidden.size;
  }
}
