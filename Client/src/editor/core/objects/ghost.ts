/** The object ghost (Phase 4, U3): what a placement tool WOULD put down, drawn semi-transparent by
 * the ObjectRenderer at render order 14 (Plan/04 §3.4 "ghost stamp"). UI state only - never
 * journaled, never in the document, and never written to React (charter S1): tools mutate it on
 * hover and the renderer polls `version` once per frame. Keyed by editor (like the lake preview).
 *
 * Two ways to fill it:
 *  - `objects`: a fixed list (scatter / area-fill previews, select/transform's live preview);
 *  - `compute`: a function the renderer re-runs whenever the ghost, the active tool's options, the
 *    stamp palette or the asset catalogue changed - so a slider moved without the pointer moving
 *    still updates the ghost (the stamp tool uses this).
 * Pure; no React, no Pixi. */
import type { PlacedObject } from '../document/objects';

export interface ObjectGhost {
  /** Bumped on every change. */
  version: number;
  /** The layer whose recolour / blend rules apply, or null. */
  layerId: string | null;
  objects: readonly PlacedObject[];
  compute: (() => readonly PlacedObject[]) | null;
  /** 0..1, default 0.6. */
  alpha: number;
}

const ghosts = new WeakMap<object, ObjectGhost>();

export function getObjectGhost(editor: object): ObjectGhost {
  let g = ghosts.get(editor);
  if (!g) ghosts.set(editor, (g = { version: 0, layerId: null, objects: [], compute: null, alpha: 0.6 }));
  return g;
}

/** Show `objects` (or whatever `compute` returns) as the ghost. */
export function setObjectGhost(editor: object, layerId: string | null, objects: readonly PlacedObject[] | (() => readonly PlacedObject[]), alpha = 0.6): void {
  const g = getObjectGhost(editor);
  g.layerId = layerId;
  if (typeof objects === 'function') {
    g.compute = objects;
    g.objects = [];
  } else {
    g.compute = null;
    g.objects = objects;
  }
  g.alpha = alpha;
  g.version++;
}

export function clearObjectGhost(editor: object): void {
  const g = getObjectGhost(editor);
  if (!g.objects.length && !g.compute) return;
  g.objects = [];
  g.compute = null;
  g.layerId = null;
  g.version++;
}
