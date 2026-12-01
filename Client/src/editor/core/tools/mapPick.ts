/** "Pick on the map…" (Plan/11 UI6, W16): while a pick is armed, the next left click on the canvas
 * is NOT a tool action - `render/CanvasInput.ts` hands it here before the tool sees the press, and
 * the palette's form turns the point into an item (`automation/palettePickers.ts` pickItemAt).
 * Panning and zooming still work, so the DM can find the item first. UI state per editor; no
 * React, no Pixi. */
import type { PointerSample } from './types';

export interface MapPick {
  /** What is being picked, for the hint ("Click a label"). */
  hint: string;
  /** A left press on the map (image px, plus screen px for a tolerance). Return true to end the
   * pick, false to keep waiting (nothing there - the hint says so). */
  onPick(sample: PointerSample): boolean;
}

const picks = new WeakMap<object, MapPick>();
const listeners = new WeakMap<object, Set<() => void>>();

function changed(editor: object): void {
  for (const fn of listeners.get(editor) ?? []) fn();
}

export function mapPick(editor: object): MapPick | null {
  return picks.get(editor) ?? null;
}

/** Arm (or with null, disarm) the pick. */
export function setMapPick(editor: object, pick: MapPick | null): void {
  if (pick) picks.set(editor, pick);
  else if (!picks.has(editor)) return;
  else picks.delete(editor);
  changed(editor);
}

export function subscribeMapPick(editor: object, fn: () => void): () => void {
  let set = listeners.get(editor);
  if (!set) listeners.set(editor, (set = new Set()));
  set.add(fn);
  return () => set!.delete(fn);
}

/** CanvasInput's half: a left press while a pick is armed. True = consumed (the tool never sees
 * it). */
export function mapPickPress(editor: object, sample: PointerSample): boolean {
  const p = picks.get(editor);
  if (!p) return false;
  if (p.onPick(sample)) setMapPick(editor, null);
  return true;
}
