/** Plan 12 S6 (R2): hides labels layers whose `params.minZoom` the camera is below
 * (core/view/labelThinning.ts). Same mechanics as the view hider (render/viewHider.ts): hides every
 * container of a thinned layer, gives a container back `layer.visible` when it stops being thinned
 * (so a layer the user hid stays hidden), and `release()` puts everything back for a region render
 * - exports, publishes and the minimap never thin.
 *
 * Cost per frame: one identity compare on a map whose label layers have no `minZoom`; otherwise the
 * thinned ids are recomputed only when the doc or the zoom changed, plus a few lookups per hidden
 * layer. */
import type { Container } from 'pixi.js';
import { findLayer } from '../core/document/createDocument';
import type { MapProjectDoc } from '../core/document/types';
import { docHasLabelThinning, labelLayersHiddenAtZoom } from '../core/view/labelThinning';

export class ZoomHider {
  private hidden = new Map<Container, string>();
  private cacheDoc: MapProjectDoc | null = null;
  private any = false;
  private cacheZoom = NaN;
  private ids: string[] = [];

  apply(doc: MapProjectDoc, zoom: number, containers: (layerId: string) => readonly (Container | null | undefined)[]): void {
    if (doc !== this.cacheDoc) {
      this.cacheDoc = doc;
      this.any = docHasLabelThinning(doc);
      this.cacheZoom = NaN;
    }
    if (!this.any) {
      this.ids = [];
    } else if (zoom !== this.cacheZoom) {
      this.cacheZoom = zoom;
      this.ids = labelLayersHiddenAtZoom(doc, zoom);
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

  /** Show everything the zoom hid, as the layers have it (a region render). */
  release(doc: MapProjectDoc): void {
    for (const [c, id] of this.hidden) if (!c.destroyed) c.visible = findLayer(doc, id)?.visible ?? false;
    this.hidden.clear();
  }

  get hiddenCount(): number {
    return this.hidden.size;
  }
}
