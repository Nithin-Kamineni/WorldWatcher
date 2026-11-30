/** UI state for the canvas size / crop dialog (Phase 9). One editor is open at a time, so a module
 * store is enough; the Map menu and the command palette open it. */
import { useSyncExternalStore } from 'react';

export interface CanvasUi {
  dialog: null | { kind: 'resize' } | { kind: 'crop'; rect: { x: number; y: number; width: number; height: number } };
  cropping: boolean;
  dragRect: { x: number; y: number; width: number; height: number } | null;
  /** Plan/10 GLB3: the "Make globe-ready" dialog is open. */
  globeReady?: boolean;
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

/** Map menu > "Make globe-ready…" (Plan/10 GLB3). */
export function openGlobeReady(): void {
  setCanvasUi({ globeReady: true, dialog: null, cropping: false, dragRect: null });
}

/** The Map menu's one-line hint for "Make globe-ready…". */
export function globeReadyHint(c: { width: number; height: number; projection?: 'flat' | 'equirect' }): string {
  if (c.projection === 'equirect') return 'This is a globe map (2:1, wraps left-right)';
  if (c.width === 2 * c.height) return 'Already 2:1 - becomes a globe map';
  const h = c.width > 2 * c.height ? Math.ceil(c.width / 2) : c.height;
  const fmt = (n: number) => n.toLocaleString('en-US');
  return `Pad to ${fmt(2 * h)} × ${fmt(h)} (2:1) with ocean`;
}
