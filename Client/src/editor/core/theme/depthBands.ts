/** Sea depth bands (AU5, Plan/11 §3.4 "Depth bands" and UI3).
 *
 * The sea is shaded in steps by how far it is from the coast, the way a hand-drawn atlas shows a
 * shelf dropping away. **v1 stores nothing new**: the distance is the same signed field the coast
 * FX already read (`engine/shaders/terrain.ts` `fieldDistance`, + = sea, world px), so a map that
 * never touches the controls costs exactly what it did before. Painted depth - a DM saying "this
 * bay is deep" - is a later data change (checklist AU5).
 *
 * This module is the **reference** for what the shader draws, the same way `paint/splat.ts` is
 * the reference for the splat shader: pure, unit-tested, and mirrored line for line in GLSL and
 * WGSL. Change one, change all three (`depthBands.test.ts` pins the numbers).
 *
 * The distance field saturates at 256 world px (`engine/distanceField.ts` FIELD_RANGE_WORLD), so
 * bands beyond that cannot be told apart - `depthSpacing` x `depthCount` should stay inside it. */
import type { DepthStyle, LookSettings } from './types';

/** What the shader is handed: `uDepth` = (strength, count, spacing, style index). */
export const DEPTH_STYLE_INDEX: Record<DepthStyle, number> = { steps: 0, lines: 1, both: 2 };

export interface DepthBandSample {
  /** 0..1 across the bands: 0 = the shallowest band, 1 = the deepest. */
  q: number;
  /** How much of the band colour to mix into the water. */
  tint: number;
  /** How much of the deep colour to draw as a contour line. */
  line: number;
}

/** One sea pixel's band, `sea` world px from the coast (0 at the shoreline, never negative).
 *
 * `aa` is the anti-aliasing width in BAND units (the shader passes `fwidth(sea / spacing)`); 0
 * gives the exact steps the tests pin. */
export function depthBandSample(sea: number, look: Pick<LookSettings, 'depthBands' | 'depthCount' | 'depthSpacing' | 'depthStyle'>, aa = 0): DepthBandSample {
  const strength = Math.max(0, Math.min(1, look.depthBands));
  if (strength <= 0) return { q: 0, tint: 0, line: 0 };
  const count = Math.max(1, Math.round(look.depthCount));
  const spacing = Math.max(1, look.depthSpacing);
  const u = Math.max(0, sea) / spacing;
  const w = Math.min(0.5, Math.max(0.001, aa * 1.5));
  const f = u - Math.floor(u);
  // The band index, ramped over the last `w` of each band so the edge is soft rather than stair-
  // stepped on screen; clamped to the deepest band, which is what the open ocean is.
  const idx = Math.min(Math.floor(u) + smoothstep(1 - w, 1, f), count - 1);
  const q = count > 1 ? idx / (count - 1) : 0;
  // A contour at each band edge, but not at the shoreline itself (the coast FX own that) and not
  // past the last band.
  const inside = u >= 0.5 && u < count - 0.5 ? 1 : 0;
  const line = (1 - smoothstep(0, Math.max(w, 0.02), Math.min(f, 1 - f))) * inside;
  const steps = look.depthStyle !== 'lines' ? 1 : 0;
  const lines = look.depthStyle !== 'steps' ? 1 : 0;
  return { q, tint: strength * steps, line: Math.min(1, strength * lines * line) };
}

/** The sea colour after the bands, given the water colour the shader already produced. All
 * channels 0..1. */
export function depthBandColour(water: readonly [number, number, number], sea: number, look: LookSettings, shallow: readonly [number, number, number], deep: readonly [number, number, number], aa = 0): [number, number, number] {
  const s = depthBandSample(sea, look, aa);
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const band = shallow[i] + (deep[i] - shallow[i]) * s.q;
    out[i] = water[i] + (band - water[i]) * s.tint;
    out[i] = out[i] + (deep[i] - out[i]) * s.line;
  }
  return out;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a || 1e-6)));
  return t * t * (3 - 2 * t);
}
