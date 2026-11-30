/** Area / density fill, Shift+T (Plan/03 §6 "fill a lasso or region with a set density").
 *
 *   drag   - draw a freehand lasso (the selection's rubber band) and fill it on release
 *   click  - fill the lasso selection when there is one; otherwise, by the "Click fills" option,
 *            the land or sea patch under the pointer (like the bucket fill's region), all land,
 *            all water or the whole map
 * ONE undo step ("Scatter 1,204 trees"). Placement is the scatter brush's (same seed = same
 * symbols); big fills compute in the scatter worker (GPU when available) and land in chunks. */
import type { Editor } from '../Editor';
import { globeBrushActive } from '../globe/globeBrush';
import { normalizeLasso, pathsBounds } from '../raster/polygon';
import { scatterFill, scatterProgress, type FillResult } from '../scatter/applyScatter';
import type { ScatterRegion } from '../scatter/job';
import { AREA_FILL_TOOL_ID, CLIP_NAMES, SCATTER_EXTRA, scatterOptionsFrom, seedScatterSwitches } from './scatterTool';
import type { PointerSample, Tool } from './types';

/** What a click fills with no selection: 0 the patch under the pointer, 1 land, 2 water, 3 everything. */
export const CLICK_FILL_NAMES = ['region', 'land', 'water', 'all'] as const;

const CLICK_PX = 4;

/** Plan/10 GLB-S3: on the globe the projector hands back x wrapped into [0, W), so a lasso dragged
 * across the seam jumps by ~W between two points. Unwrap each point to within W / 2 of the one
 * before it: the polygon then runs past the edge (the scatter job wraps it, job.ts). Flat: as is. */
export function unwrapLassoPoint(prev: { x: number; y: number } | undefined, p: { x: number; y: number }, width: number): { x: number; y: number } {
  if (!prev || !(width > 0)) return p;
  let x = p.x;
  while (x - prev.x > width / 2) x -= width;
  while (prev.x - x > width / 2) x += width;
  return x === p.x ? p : { x, y: p.y };
}

let running: Promise<FillResult> | null = null;

/** Fill a region with the area-fill tool's options (the tool and tests call this). */
export function runAreaFill(editor: Editor, region: ScatterRegion, clipOverride?: 'land' | 'water'): Promise<FillResult> | null {
  if (running || scatterProgress.active) {
    editor.notify('Still placing the last fill.', 'warning');
    return null;
  }
  const o = scatterOptionsFrom(editor.toolOptions(AREA_FILL_TOOL_ID));
  const p = scatterFill(editor, { region, clip: clipOverride ?? o.clip, options: o })
    .then((r) => {
      if (r.changed && r.ms > 300) editor.notify(`${r.label} (${Math.round(r.ms)} ms, ${r.backend.toUpperCase()}).`, 'info');
      else if (!r.changed && r.placed === 0 && !editor.notice) editor.notify('Nothing to place there (check the clip, spacing and existing objects).', 'info');
      return r;
    })
    .finally(() => {
      running = null;
    });
  running = p;
  return p;
}

export function areaFillTool(): Tool {
  let down: { sx: number; sy: number; x: number; y: number } | null = null;
  let dragging = false;

  const reset = (editor: Editor) => {
    down = null;
    dragging = false;
    if (editor.selection.draft) {
      editor.selection.draft = null;
      editor.selection.draftCursor = null;
      editor.selection.touch();
    }
  };

  return {
    id: AREA_FILL_TOOL_ID,
    label: 'Area fill',
    hotkey: 'Shift+T',
    group: 'objects',
    hint: 'Drag a lasso to fill it with the picked stamps; click to fill the selection, or the land or sea under the pointer.',
    cursor: 'crosshair',
    layerKinds: ['stamps'],
    globe: true, // Plan/10 GLB-S3: lasso / click fills on the globe (image px via the projector; regions wrap at the seam)
    options: { extra: SCATTER_EXTRA },
    onDown(_editor, s: PointerSample) {
      if (s.button !== 0) return;
      down = { sx: s.sx, sy: s.sy, x: s.x, y: s.y };
      dragging = false;
    },
    onMove(editor, s) {
      if (!down) return;
      if (!dragging && Math.hypot(s.sx - down.sx, s.sy - down.sy) > CLICK_PX) {
        dragging = true;
        editor.selection.draft = [{ x: down.x, y: down.y }];
        editor.selection.draftCursor = null;
      }
      if (dragging && editor.selection.draft) {
        const d = editor.selection.draft;
        editor.selection.draft.push(globeBrushActive(editor) ? unwrapLassoPoint(d[d.length - 1], { x: s.x, y: s.y }, editor.doc.canvas.width) : { x: s.x, y: s.y });
        editor.selection.touch(); // the scene redraws the rubber band; React is not notified
      }
    },
    onUp(editor, s) {
      if (!down) return;
      const wasDrag = dragging;
      const pts = editor.selection.draft ?? [];
      const at = { x: s.x, y: s.y };
      reset(editor);
      if (wasDrag) {
        const paths = normalizeLasso(pts);
        if (paths.length && pathsBounds(paths)) void runAreaFill(editor, { kind: 'paths', paths });
        return;
      }
      if (editor.selection.active) {
        void runAreaFill(editor, { kind: 'paths', paths: editor.selection.paths });
        return;
      }
      const v = editor.toolOptions(AREA_FILL_TOOL_ID);
      const mode = CLICK_FILL_NAMES[Math.round(v.clickFill ?? 0)] ?? 'region';
      const whole: ScatterRegion = { kind: 'rect', x: 0, y: 0, w: editor.doc.canvas.width, h: editor.doc.canvas.height };
      if (mode === 'region') void runAreaFill(editor, { kind: 'connected', x: at.x, y: at.y });
      else if (mode === 'land' || mode === 'water') void runAreaFill(editor, whole, mode);
      else void runAreaFill(editor, whole);
    },
    onKey(editor, e) {
      if (e.key === 'Escape' && down) {
        reset(editor);
        return true;
      }
      return false;
    },
    onCancel: reset,
  };
}

export function registerAreaFillTool(editor: Editor): void {
  editor.registerTool(areaFillTool());
  seedScatterSwitches(editor, AREA_FILL_TOOL_ID);
  if (editor.toolOptions(AREA_FILL_TOOL_ID).clickFill === undefined) editor.setToolOptions(AREA_FILL_TOOL_ID, { clickFill: 0 });
}

export { CLIP_NAMES };
