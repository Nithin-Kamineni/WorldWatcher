/** Small React-side UI state for the editor's atlas features (Phase 8): the territory faction
 * picker request (opened from the territory panel or its right-click menu) and helpers to place
 * popovers next to a map point. Per editor (WeakMap), with listeners for useSyncExternalStore. */
import { useSyncExternalStore } from 'react';
import type { Editor } from '../../editor/core/Editor';
import { imageToCanvas } from '../../editor/core/globe/globeState';
import { PIN_HEAD_ABOVE_PX, pinUi, subscribePinUi } from '../../editor/core/atlas/pinActions';

interface FactionPickerRequest {
  territoryId: string;
  /** Viewport px. */
  anchor: { x: number; y: number };
}

const requests = new WeakMap<object, FactionPickerRequest | null>();
const versions = new WeakMap<object, number>();
const listeners = new WeakMap<object, Set<() => void>>();

function bump(editor: object): void {
  versions.set(editor, (versions.get(editor) ?? 0) + 1);
  for (const fn of listeners.get(editor) ?? []) fn();
}

export function openFactionPicker(editor: object, territoryId: string, anchor: { x: number; y: number }): void {
  requests.set(editor, { territoryId, anchor });
  bump(editor);
}

export function closeFactionPicker(editor: object): void {
  if (!requests.get(editor)) return;
  requests.set(editor, null);
  bump(editor);
}

export function useFactionPickerRequest(editor: object): FactionPickerRequest | null {
  useSyncExternalStore(
    (cb) => {
      let set = listeners.get(editor);
      if (!set) listeners.set(editor, (set = new Set()));
      set.add(cb);
      return () => set.delete(cb);
    },
    () => versions.get(editor) ?? 0,
  );
  return requests.get(editor) ?? null;
}

/** Re-render on pin selection / hover / picker changes (never on ghost moves). */
export function usePinUiVersion(editor: object): number {
  return useSyncExternalStore(
    (cb) => subscribePinUi(editor, cb),
    () => pinUi(editor).version,
  );
}

export function editorCanvasRect(): DOMRect | null {
  const el = document.querySelector<HTMLCanvasElement>('canvas[data-testid="editor-canvas"]');
  return el?.getBoundingClientRect() ?? null;
}

/** Viewport px of a world point (null when the canvas isn't mounted, or the point is on the
 * globe's far side). Follows the globe's projection while it shows (GLB-S1). */
export function worldToViewport(editor: Editor, x: number, y: number): { x: number; y: number } | null {
  const r = editorCanvasRect();
  if (!r) return null;
  const s = imageToCanvas(editor, x, y);
  return s ? { x: r.left + s.x, y: r.top + s.y } : null;
}

/** Viewport px of a pin's marker head (where its popovers attach). */
export function pinHeadViewport(editor: Editor, pin: { x: number; y: number }): { x: number; y: number } | null {
  const p = worldToViewport(editor, pin.x, pin.y);
  return p ? { x: p.x, y: p.y - PIN_HEAD_ABOVE_PX } : null;
}
