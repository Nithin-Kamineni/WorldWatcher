/** Phase 2's terrain tools (Plan/03 §4, Plan/06 §2 "Land & water"):
 *
 *   Land brush B / Land eraser E - always the land layer, whatever layer is active, with a
 *     ragged-edge "roughness". They sit BESIDE the generic brush/eraser rather than replacing
 *     them: on an atlas, B / E pick the land tools while the land layer is active and the paint
 *     brush otherwise (Plan/06: "B picks the brush that fits the active layer").
 *   Raise coast R / Lower coast Shift+R - moves the existing coastline out or in (a noisy
 *     dilation / erosion under the dab, `regionOps.coastDab`); never paints new islands.
 *   Lasso L - freehand drag, or click points for a polygon (Enter / click the first point /
 *     double-click closes). Shift adds, Alt subtracts. Ctrl+C / X / V, Del erases,
 *     Shift+Backspace fills, Esc cancels or deselects. Paste places a ghost that follows the
 *     pointer; click or Enter puts it down.
 *
 * All noise is seeded and in world space, so the same samples give the same bytes. */
import { allLayers } from '../document/createDocument';
import type { Editor } from '../Editor';
import { terrainNoise } from '../raster/noise';
import { brushSpacing, customDab } from '../paint/customBrush';
import { coastDab } from '../raster/regionOps';
import { brushDabs, seamNoise, strokeSamplerFor, type DabSampler } from '../globe/globeBrush';
import type { SelectMode } from '../raster/polygon';
import { colourBrushForKey } from './colourTools';
import { beginPastePlacement, lassoClear, lassoCopy, lassoCut, lassoErase, lassoFill, lassoPaste, lassoSelect } from './lassoActions';
import { brushPressure } from './pressure';
import type { PointerSample, Tool } from './types';

const ROUGHNESS = { key: 'roughness', label: 'Roughness', min: 0, max: 1, step: 0.05 };

function landLayerId(editor: Editor): string | null {
  return allLayers(editor.doc).find((l) => l.kind === 'land')?.id ?? null;
}

const pressureOf = (s: PointerSample) => brushPressure(s);

/** Shared stroke plumbing: dab spacing, begin/end on the land layer. */
function landStrokeTool(spec: Omit<Tool, 'onDown' | 'onMove' | 'onUp' | 'onCancel' | 'layerKinds' | 'cursor' | 'group' | 'modes'>, label: string, dab: (editor: Editor, x: number, y: number, s: PointerSample) => void): Tool {
  let sampler: DabSampler | null = null;
  const end = (editor: Editor) => {
    if (!sampler) return;
    sampler = null;
    void editor.endStroke();
  };
  return {
    ...spec,
    group: 'land',
    cursor: 'brush',
    layerKinds: ['land'],
    modes: ['atlas'],
    globe: true, // Plan/10 §4.6: ellipse dabs by latitude, split across the seam (globe/globeBrush.ts)
    onDown(editor, s) {
      if (s.button !== 0) return;
      const id = landLayerId(editor);
      if (!id) {
        editor.notify('This map has no land layer.', 'warning');
        return;
      }
      if (editor.activeLayerId !== id) editor.setActiveLayer(id);
      if (!editor.beginStroke(id, label)) return;
      // Phase 9: a custom brush brings its own spacing (land brush / eraser only).
      sampler = strokeSamplerFor(editor, editor.toolOptions(spec.id).size / 2, spec.id === 'landBrush' || spec.id === 'landEraser' ? brushSpacing(editor, 0.25) : 0.25);
      for (const p of sampler.begin(s.x, s.y)) dab(editor, p.x, p.y, s);
    },
    onMove(editor, s) {
      if (!sampler || !editor.stroking) return;
      for (const p of sampler.move(s.x, s.y)) dab(editor, p.x, p.y, s);
    },
    onUp: end,
    onCancel: end,
  };
}

function landBrush(id: 'landBrush' | 'landEraser', mode: 'add' | 'erase'): Tool {
  const noise = terrainNoise();
  return landStrokeTool(
    {
      id,
      label: mode === 'add' ? 'Land brush' : 'Land eraser',
      hotkey: mode === 'add' ? 'B' : 'E',
      hint: mode === 'add' ? 'Paint land onto the sea (always the land layer)' : 'Turn land back into sea',
      options: { size: { min: 8, max: 2048, step: 8, default: 256 }, hardness: { default: 0.6 }, strength: { default: 1 }, extra: [{ ...ROUGHNESS, default: 0.3, hint: 'Ragged, noisy edge' }] },
    },
    mode === 'add' ? 'Paint land' : 'Erase land',
    (editor, x, y, s) => {
      const o = editor.toolOptions(id);
      const cd = customDab(editor, x, y, o.size / 2); // Phase 9 custom brush tip, else round
      // Flat: the one round dab. Globe: the latitude ellipse, plus a copy across the seam.
      for (const g of brushDabs(editor, cd?.x ?? x, cd?.y ?? y, o.size / 2)) {
        editor.strokeDab({ x: g.x, y: g.y, radius: o.size / 2, hardness: o.hardness, mode, strength: o.strength * pressureOf(s), roughness: o.roughness ?? 0, noise: seamNoise(noise, g.shift), ...(cd ? { tip: cd.tip, cos: cd.cos, sin: cd.sin } : {}), ...(g.stretch !== 1 ? { stretchX: g.stretch } : {}) });
      }
    },
  );
}

function coastBrush(id: 'raiseCoast' | 'lowerCoast', mode: 'raise' | 'lower'): Tool {
  const noise = terrainNoise(0xc0a57, 64);
  return landStrokeTool(
    {
      id,
      label: mode === 'raise' ? 'Raise coast' : 'Lower coast',
      hotkey: mode === 'raise' ? 'R' : 'Shift+R',
      hint: mode === 'raise' ? 'Push the coastline out to sea, raggedly' : 'Pull the coastline back inland, raggedly',
      options: { size: { min: 16, max: 1024, step: 8, default: 192 }, hardness: { default: 0.3 }, strength: { default: 0.8 }, extra: [{ ...ROUGHNESS, default: 0.6, hint: 'How unevenly the coast moves' }] },
    },
    mode === 'raise' ? 'Raise coast' : 'Lower coast',
    (editor, x, y, s) => {
      const o = editor.toolOptions(id);
      for (const g of brushDabs(editor, x, y, o.size / 2, 0.1)) {
        editor.strokeEdit((store) => coastDab(store, { x: g.x, y: g.y, radius: o.size / 2, hardness: o.hardness, strength: o.strength * pressureOf(s), roughness: o.roughness ?? 0, mode, noise: seamNoise(noise, g.shift), ...(g.stretch !== 1 ? { stretchX: g.stretch } : {}) }));
      }
    },
  );
}

// ------------------------------------------------------------------------------ lasso

/** Screen px within which a click closes a polygon lasso on its first point. */
const CLOSE_PX = 8;
/** Below this much drag (screen px) a press is a click: start / extend a polygon. */
const CLICK_PX = 4;

function lassoTool(): Tool {
  /** 'free' while dragging a freehand lasso, 'poly' while clicking a polygon. */
  let state: 'idle' | 'free' | 'poly' = 'idle';
  let mode: SelectMode = 'replace';
  let down: { sx: number; sy: number } | null = null;
  let lastScreen: { sx: number; sy: number } | null = null;
  let firstScreen: { sx: number; sy: number } | null = null;

  const modeOf = (s: { shift: boolean; alt: boolean }): SelectMode => (s.shift ? 'add' : s.alt ? 'subtract' : 'replace');
  const reset = (editor: Editor) => {
    state = 'idle';
    down = null;
    lastScreen = null;
    firstScreen = null;
    editor.selection.draft = null;
    editor.selection.draftCursor = null;
    editor.selection.touch();
  };
  const commit = (editor: Editor) => {
    const pts = editor.selection.draft ?? [];
    const m = mode;
    reset(editor);
    if (pts.length >= 3) lassoSelect(editor, pts, m);
    else if (m === 'replace') lassoClear(editor); // a click on nothing deselects
  };
  const placeGhost = (editor: Editor) => {
    const g = editor.selection.ghost;
    if (g) void lassoPaste(editor, g.dx, g.dy);
  };

  return {
    id: 'lasso',
    label: 'Lasso',
    hotkey: 'L',
    group: 'land',
    hint: 'Drag a freehand selection, or click points for a polygon. Shift adds, Alt subtracts.',
    cursor: 'crosshair',
    layerKinds: ['land', 'colourPaint', 'texturePaint'],
    modes: ['atlas'],
    onDown(editor, s) {
      if (s.button !== 0) return;
      const sel = editor.selection;
      if (sel.ghost) {
        placeGhost(editor);
        return;
      }
      if (state === 'poly' && sel.draft) {
        const first = firstScreen!;
        const last = lastScreen!;
        if (sel.draft.length >= 3 && (Math.hypot(s.sx - first.sx, s.sy - first.sy) <= CLOSE_PX || Math.hypot(s.sx - last.sx, s.sy - last.sy) <= CLICK_PX)) {
          commit(editor); // clicked the first point, or double-clicked the last
          return;
        }
        sel.draft.push({ x: s.x, y: s.y });
        lastScreen = { sx: s.sx, sy: s.sy };
        sel.touch();
        return;
      }
      mode = modeOf(s);
      state = 'free';
      down = { sx: s.sx, sy: s.sy };
      lastScreen = down;
      firstScreen = down;
      sel.draft = [{ x: s.x, y: s.y }];
      sel.draftCursor = null;
      sel.touch();
    },
    onMove(editor, s) {
      if (state !== 'free' || !editor.selection.draft || !lastScreen) return;
      if (Math.hypot(s.sx - lastScreen.sx, s.sy - lastScreen.sy) < 2) return;
      editor.selection.draft.push({ x: s.x, y: s.y });
      lastScreen = { sx: s.sx, sy: s.sy };
      editor.selection.touch();
    },
    onUp(editor, s) {
      if (state !== 'free' || !down) return;
      if (Math.hypot(s.sx - down.sx, s.sy - down.sy) < CLICK_PX && (editor.selection.draft?.length ?? 0) <= 2) {
        // A click: the first corner of a polygon lasso.
        state = 'poly';
        editor.selection.draft = [{ x: s.x, y: s.y }];
        editor.selection.draftCursor = { x: s.x, y: s.y };
        lastScreen = { sx: s.sx, sy: s.sy };
        firstScreen = lastScreen;
        editor.selection.touch();
        return;
      }
      commit(editor);
    },
    onHover(editor, s) {
      const sel = editor.selection;
      if (sel.ghost) {
        const anchor = sel.ghost.anchor ?? { x: s.x - sel.ghost.dx, y: s.y - sel.ghost.dy };
        sel.ghost = { dx: s.x - anchor.x, dy: s.y - anchor.y, anchor };
        sel.touch();
      } else if (state === 'poly') {
        sel.draftCursor = { x: s.x, y: s.y };
        sel.touch();
      }
    },
    onKey(editor, e) {
      const sel = editor.selection;
      if (e.key === 'Escape') {
        if (sel.ghost) {
          sel.ghost = null;
          sel.touch();
        } else if (state !== 'idle') reset(editor);
        else lassoClear(editor);
        editor.emit();
        return true;
      }
      if (e.key === 'Enter') {
        if (sel.ghost) placeGhost(editor);
        else if (state === 'poly') commit(editor);
        else return false;
        return true;
      }
      if (e.key === 'Backspace' && state === 'poly' && sel.draft) {
        sel.draft.pop();
        if (!sel.draft.length) reset(editor);
        else sel.touch();
        return true;
      }
      if (state !== 'idle') return false;
      const k = e.key.toLowerCase();
      if (e.ctrl && k === 'c') void lassoCopy(editor);
      else if (e.ctrl && k === 'x') void lassoCut(editor);
      else if (e.ctrl && k === 'v') beginPastePlacement(editor);
      else if (!e.ctrl && e.shift && e.key === 'Backspace') void lassoFill(editor);
      else if (!e.ctrl && (e.key === 'Delete' || e.key === 'Backspace')) void lassoErase(editor);
      else return false;
      return true;
    },
    onCancel(editor) {
      if (state === 'free') commit(editor);
      else if (state === 'poly') reset(editor);
      if (editor.selection.ghost) {
        editor.selection.ghost = null;
        editor.selection.touch();
      }
    },
  };
}

export function registerTerrainTools(editor: Editor): void {
  editor.registerTool(landBrush('landBrush', 'add'));
  editor.registerTool(landBrush('landEraser', 'erase'));
  editor.registerTool(coastBrush('raiseCoast', 'raise'));
  editor.registerTool(coastBrush('lowerCoast', 'lower'));
  editor.registerTool(lassoTool());
}

export const TERRAIN_TOOL_ORDER = ['landBrush', 'landEraser', 'raiseCoast', 'lowerCoast', 'lasso'] as const;

/** Plan/06: B and E pick the brush that fits the active layer - the land tools on an atlas's
 * land layer (or with no layer picked), the paint brush/eraser on a paint layer. */
export function brushForKey(editor: Editor, key: 'b' | 'e'): string {
  const land = editor.doc.mode === 'atlas' && editor.tools.has('landBrush');
  const active = editor.activeLayer;
  // Phase 4: E on a stamps layer is the object eraser (Plan/06); B there stays the paint brush.
  if (key === 'e' && active?.kind === 'stamps' && editor.tools.has('objectEraser')) return 'objectEraser';
  if (land && (!active || active.kind === 'land')) return key === 'b' ? 'landBrush' : 'landEraser';
  // Phase 3: a texture-paint layer paints materials (tools/textureTools.ts).
  if (active?.kind === 'texturePaint' && editor.tools.has('textureBrush')) return key === 'b' ? 'textureBrush' : 'textureEraser';
  // Phase 3: an RGBA colour layer paints with the colour brush (tools/colourTools.ts).
  const colour = colourBrushForKey(editor, key);
  if (colour) return colour;
  return key === 'b' ? 'brush' : 'eraser';
}
