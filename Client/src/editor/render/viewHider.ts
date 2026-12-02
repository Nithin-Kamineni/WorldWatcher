/** Plan 12 S4: the map views switch hides layers at RENDER time (core/view/mapView.ts
 * `hiddenLayerIds`) - the DM's own eye toggles, the document and the undo history are untouched.
 *
 * Same mechanics as the floor hider (render/floorHider.ts): runs after every renderer's own
 * visibility sync each frame, hides every container of a hidden layer (so a container a renderer
 * (re)creates is caught at once), and gives a container back `layer.visible` when the view stops
 * hiding it. `release()` puts everything back for a region render (exports never see a view);
 * the next frame hides again. Cost: nothing on the Political view (the default); a few lookups
 * per hidden layer otherwise. */
import type { Container } from 'pixi.js';
import { findLayer } from '../core/document/createDocument';
import type { MapProjectDoc } from '../core/document/types';
import { hiddenLayerIds, type MapViewId } from '../core/view/mapView';

export class ViewHider {
  private hidden = new Map<Container, string>();
  private cacheDoc: MapProjectDoc | null = null;
  private cacheView: MapViewId | null = null;
  private ids: string[] = [];

  apply(doc: MapProjectDoc, view: MapViewId, containers: (layerId: string) => readonly (Container | null | undefined)[]): void {
    if (doc !== this.cacheDoc || view !== this.cacheView) {
      this.cacheDoc = doc;
      this.cacheView = view;
      this.ids = hiddenLayerIds(doc, view);
    }
    if (!this.ids.length && !this.hidden.size) return;
    const now = new Map<Container, string>();
    for (const id of this.ids)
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

  /** Show everything the view hid, as the layers have it (a region render). */
  release(doc: MapProjectDoc): void {
    for (const [c, id] of this.hidden) if (!c.destroyed) c.visible = findLayer(doc, id)?.visible ?? false;
    this.hidden.clear();
  }

  get hiddenCount(): number {
    return this.hidden.size;
  }
}
