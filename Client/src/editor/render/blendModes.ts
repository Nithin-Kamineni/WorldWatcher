/** Document blend modes -> Pixi blend modes (Plan/03 §3 per-layer blend). normal / multiply /
 * screen are native GPU blend states (premultiplied); overlay and soft light are Pixi's advanced
 * blend modes - a filter that reads what is already drawn - registered by the side-effect import
 * below. On WebGL that read needs the back buffer, so EditorCanvas creates the app with
 * `useBackBuffer: true`, and `syncBackBuffer` turns it off whenever no layer needs it (it costs a
 * full-screen blit per frame, ED3a 6); WebGPU copies the target itself. The CPU twin of these formulas is
 * editor/core/paint/colourBlend.ts. */
import 'pixi.js/advanced-blend-modes';
import type { BLEND_MODES as PixiBlendModes } from 'pixi.js';
import type { BlendMode, MapProjectDoc } from '../core/document/types';

const MAP: Record<BlendMode, PixiBlendModes> = {
  normal: 'normal',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  softLight: 'soft-light',
};

export function pixiBlendMode(mode: BlendMode | undefined): PixiBlendModes {
  return (mode && MAP[mode]) ?? 'normal';
}

/** Advanced (filter) blend modes: on WebGL they read the back buffer. */
const ADVANCED: ReadonlySet<string> = new Set(['overlay', 'softLight']);

/** Does anything in the document draw with an overlay / soft-light blend? Layers (land always
 * draws normal) and trace images. Hidden ones count too: showing a layer must not wait a frame. */
export function needsBackBuffer(doc: Pick<MapProjectDoc, 'groups' | 'overlays'>): boolean {
  for (const g of doc.groups) for (const l of g.layers) if (l.kind !== 'land' && l.blend && ADVANCED.has(l.blend)) return true;
  for (const o of doc.overlays ?? []) if (o.kind === 'trace' && o.blend && ADVANCED.has(o.blend)) return true;
  return false;
}

/** Point the WebGL renderer's back-buffer system at what the document needs (no-op on WebGPU,
 * which has no such system). The app is created with `useBackBuffer: true` so the system is set
 * up; this only flips its per-render flag. */
export function syncBackBuffer(renderer: unknown, doc: Pick<MapProjectDoc, 'groups' | 'overlays'>): void {
  const bb = (renderer as { backBuffer?: { useBackBuffer: boolean } } | null | undefined)?.backBuffer;
  if (!bb) return;
  const want = needsBackBuffer(doc);
  if (bb.useBackBuffer !== want) bb.useBackBuffer = want;
}
