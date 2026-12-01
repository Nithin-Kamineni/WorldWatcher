/** The scatter brush's density cursor (Plan/11 UI4, W14; ED4a 8).
 *
 * The ring told you how big a dab was but not how much it would drop in it, so "density 0.4"
 * meant nothing until you painted. These are the anchors ONE dab would place right now, from the
 * scatter's own hash (`scatterDab`, the very call the stroke makes), so the dots are exactly
 * where the trees would go - not an estimate.
 *
 * Nothing here writes: the goldens in `placement.test.ts` are the same whether or not the cursor
 * ever ran. The cost is kept off the pointer by `scatterCursorKey`, which only changes when the
 * pointer crosses a candidate CELL or an option does, and by the dot cap. `scatterCursor.test.ts`. */
import type { Editor } from '../Editor';
import { SCATTER_TOOL_ID, dabLimit, scatterCapacity, scatterOptionsFrom } from '../tools/scatterTool';
import { scatterAssets, scatterDab, scatterLayerId, scatterSpacingPx } from './applyScatter';

/** Most dots drawn, however big the brush. */
export const SCATTER_CURSOR_DOTS = 200;

/** What the cursor depends on. Null = nothing to draw (no stamps chosen). Same key = same dots. */
export function scatterCursorKey(editor: Editor, x: number, y: number, radius: number): string | null {
  const v = editor.toolOptions(SCATTER_TOOL_ID);
  const o = scatterOptionsFrom(v);
  const assets = scatterAssets(editor);
  if (!assets.length) return null;
  const cell = Math.max(1, scatterSpacingPx(editor, assets, o) / 2);
  return [Math.round(x / cell), Math.round(y / cell), Math.round(radius), o.seed, o.spacing, o.density, o.scale, o.clip, o.avoid, v.rate ?? 1, assets.join(','), editor.vectorIndex.version].join('|');
}

/** The anchors of one dab at (x, y), flat image px, capped at `SCATTER_CURSOR_DOTS`. */
export function scatterCursorPoints(editor: Editor, x: number, y: number, radius: number): Float64Array {
  const v = editor.toolOptions(SCATTER_TOOL_ID);
  const o = scatterOptionsFrom(v);
  const assets = scatterAssets(editor);
  if (!assets.length) return new Float64Array(0);
  const limit = dabLimit(scatterCapacity(editor, radius, o, assets), Math.max(0.1, v.rate ?? 1));
  const placed = scatterDab(editor, scatterLayerId(editor) ?? '', x, y, radius, o, assets, limit);
  const n = Math.min(placed.length, SCATTER_CURSOR_DOTS);
  const out = new Float64Array(2 * n);
  for (let i = 0; i < n; i++) {
    out[2 * i] = placed[i].x;
    out[2 * i + 1] = placed[i].y;
  }
  return out;
}
