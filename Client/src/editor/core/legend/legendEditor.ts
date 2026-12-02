/** F9: the legend of an OPEN editor - what `buildLegend` needs, read off the editor: the camera's
 * view (scope 'screen'), the map view's hidden / shown layers, the battlemap floor, the live
 * faction colours and names, the stamp catalogue. Shared by the on-canvas card and the
 * `legend.get` automation command so both list the same thing. No React, no DOM. */
import type { Editor } from '../Editor';
import { territoryFaction, editorTerritoryColour } from '../atlas/territoryFaction';
import { offFloorLayerIds } from '../document/battle';
import { globeShown } from '../globe/globeState';
import { hiddenLayerIds, mapViewState, shownLayerIds } from '../view/mapView';
import { buildLegend, type LegendInput, type LegendModel, type LegendRect } from './legend';

export type LegendScope = 'screen' | 'map';

export interface EditorLegendOptions {
  scope: LegendScope;
  /** The canvas viewport in CSS px (scope 'screen'); null = the whole map. */
  viewSize?: { width: number; height: number } | null;
  player?: boolean;
  maxPerSection?: number;
}

/** The image-px rect the editor shows, clipped to the canvas; null = whole map (globe, no view). */
export function editorVisibleRect(editor: Editor, viewSize: { width: number; height: number } | null | undefined): LegendRect | null {
  if (!viewSize || !(viewSize.width > 0) || !(viewSize.height > 0)) return null;
  // On the globe the flat camera is only the tangent at the centre: list the whole map.
  if (globeShown(editor)) return null;
  const r = editor.camera.visibleWorldRect(viewSize.width, viewSize.height);
  const { width: W, height: H } = editor.doc.canvas;
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(W, r.x + r.width);
  const y1 = Math.min(H, r.y + r.height);
  if (x1 <= x0 || y1 <= y0) return { x: 0, y: 0, width: 0.001, height: 0.001 };
  if (x0 <= 0 && y0 <= 0 && x1 >= W && y1 >= H) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function editorLegendInput(editor: Editor, opts: EditorLegendOptions): LegendInput {
  const doc = editor.doc;
  const view = mapViewState(editor).view;
  const hidden = new Set(hiddenLayerIds(doc, view));
  if (doc.mode === 'battlemap' && doc.floors && doc.floors.length > 1) for (const id of offFloorLayerIds(doc, editor.activeFloorId)) hidden.add(id);
  const shown = shownLayerIds(doc, view);
  const rect = opts.scope === 'screen' ? editorVisibleRect(editor, opts.viewSize) : null;
  return {
    doc,
    rect,
    hiddenLayerIds: hidden,
    shownLayerIds: shown.length ? new Set(shown) : undefined,
    player: opts.player,
    regionColour: (r) => editorTerritoryColour(editor, r),
    regionName: (r) => territoryFaction(editor, r)?.name ?? undefined,
    assetInfo: (id) => {
      const a = editor.assets.get(id);
      return a ? { name: a.name, category: a.category ?? undefined } : undefined;
    },
    maxPerSection: opts.maxPerSection,
  };
}

export function editorLegend(editor: Editor, opts: EditorLegendOptions): LegendModel {
  return buildLegend(editorLegendInput(editor, opts));
}
