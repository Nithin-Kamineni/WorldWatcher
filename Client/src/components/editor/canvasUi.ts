/** UI state for the canvas size / crop dialog (Phase 9). One editor is open at a time, so a module
 * store is enough; the Map menu and the command palette open it. */
import { useSyncExternalStore } from 'react';

export interface CanvasUi {
  dialog: null | { kind: 'resize' } | { kind: 'crop'; rect: { x: number; y: number; width: number; height: number } };
  cropping: boolean;
  dragRect: { x: number; y: number; width: number; height: number } | null;
}

let state: CanvasUi = { dialog: null, cropping: false, dragRect: null };
const listeners = new Set<() => void>();

export function setCanvasUi(patch: Partial<CanvasUi>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function useCanvasUi(): CanvasUi {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

/** Map menu > "Canvas size…". */
export function openCanvasSize(): void {
  setCanvasUi({ dialog: { kind: 'resize' }, cropping: false, dragRect: null });
}

/** Map menu > "Crop to a rectangle…": drag on the canvas, then confirm. */
export function startCanvasCrop(): void {
  setCanvasUi({ dialog: null, cropping: true, dragRect: null });
}
