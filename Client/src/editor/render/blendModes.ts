/** Document blend modes -> Pixi blend modes (Plan/03 §3 per-layer blend). normal / multiply /
 * screen are native GPU blend states (premultiplied); overlay and soft light are Pixi's advanced
 * blend modes - a filter that reads what is already drawn - registered by the side-effect import
 * below. On WebGL that read needs the back buffer, so EditorCanvas creates the app with
 * `useBackBuffer: true`; WebGPU copies the target itself. The CPU twin of these formulas is
 * editor/core/paint/colourBlend.ts. */
import 'pixi.js/advanced-blend-modes';
import type { BLEND_MODES as PixiBlendModes } from 'pixi.js';
import type { BlendMode } from '../core/document/types';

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
