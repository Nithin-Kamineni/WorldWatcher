/** What the territory tool shows on top of the territories (Phase 5, U3): the control points
 * being placed or edited (snapped ones marked), the midpoint "+" handles of the selected
 * territory, its outline, and the area readout the panel shows for the draft. UI state, one per
 * editor (WeakMap), never journaled. The RegionRenderer compares `version` once a frame. Pure.
 *
 * Plan/11 UI4 (W12): `mids` / `hotMid` are the insert handles, and the panel's live area
 * subscribes with `onTerritoryOverlay` so it can follow a drag at one re-render a frame. */

export interface TerritoryOverlayState {
  /** Control points to draw as handles, flat world px. */
  handles: number[];
  /** Per handle: 1 = coast-snapped. */
  snapped: number[];
  /** Index of the handle under the cursor / being dragged, or -1. */
  hot: number;
  /** Midpoints of the selected territory's edges, flat world px ("+" handles: drag inserts). */
  mids: number[];
  /** Index of the midpoint handle under the cursor, or -1. */
  hotMid: number;
  /** Territory whose outline is highlighted (the selection), or null. */
  outlineId: string | null;
  /** The cursor's coast snap target (a ring), or null. */
  snapAt: { x: number; y: number } | null;
  /** Draft area, px² (0 when there is no draft). */
  draftArea: number;
  version: number;
}

const states = new WeakMap<object, TerritoryOverlayState>();
const listeners = new WeakMap<object, Set<() => void>>();

export function territoryOverlay(editor: object): TerritoryOverlayState {
  let s = states.get(editor);
  if (!s) {
    s = { handles: [], snapped: [], hot: -1, mids: [], hotMid: -1, outlineId: null, snapAt: null, draftArea: 0, version: 0 };
    states.set(editor, s);
  }
  return s;
}

export function setTerritoryOverlay(editor: object, patch: Partial<Omit<TerritoryOverlayState, 'version'>>): void {
  const s = territoryOverlay(editor);
  Object.assign(s, patch);
  s.version++;
  const subs = listeners.get(editor);
  if (subs) for (const fn of subs) fn();
}

/** Fires on every overlay write (so: every pointer move while the tool is live). React callers
 * MUST coalesce to a frame - see `TerritoryToolOptions`. */
export function onTerritoryOverlay(editor: object, fn: () => void): () => void {
  let subs = listeners.get(editor);
  if (!subs) {
    subs = new Set();
    listeners.set(editor, subs);
  }
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}
