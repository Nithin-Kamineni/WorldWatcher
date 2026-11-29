/** What the territory tool shows on top of the territories (Phase 5, U3): the control points
 * being placed or edited (snapped ones marked), the selected territory's outline, and the
 * area readout the panel shows for the draft. UI state, one per editor (WeakMap), never
 * journaled. The RegionRenderer compares `version` once a frame. Pure. */

export interface TerritoryOverlayState {
  /** Control points to draw as handles, flat world px. */
  handles: number[];
  /** Per handle: 1 = coast-snapped. */
  snapped: number[];
  /** Index of the handle under the cursor / being dragged, or -1. */
  hot: number;
  /** Territory whose outline is highlighted (the selection), or null. */
  outlineId: string | null;
  /** The cursor's coast snap target (a ring), or null. */
  snapAt: { x: number; y: number } | null;
  /** Draft area, px² (0 when there is no draft). */
  draftArea: number;
  version: number;
}

const states = new WeakMap<object, TerritoryOverlayState>();

export function territoryOverlay(editor: object): TerritoryOverlayState {
  let s = states.get(editor);
  if (!s) {
    s = { handles: [], snapped: [], hot: -1, outlineId: null, snapAt: null, draftArea: 0, version: 0 };
    states.set(editor, s);
  }
  return s;
}

export function setTerritoryOverlay(editor: object, patch: Partial<Omit<TerritoryOverlayState, 'version'>>): void {
  const s = territoryOverlay(editor);
  Object.assign(s, patch);
  s.version++;
}
