/** Phase 3 colour-painter tools (Plan/03 §5, Plan/06 §2 "Paint"):
 *
 *   Colour brush Shift+B (and B while an RGBA colour layer is active) / Colour eraser (E there):
 *     soft / hard / cloud tips, size, opacity, velocity (paint/colourBrush.ts). Alt+click picks
 *     the colour under the cursor instead of painting (the temporary eyedropper, Plan/03 §15).
 *   Bucket fill G: within land, water, a connected region, or the lasso selection
 *     (paint/colourFill.ts; big fills run in the raster worker). Alt+click picks too.
 *   Eyedropper I: sets the brush colour from the composited map under the cursor.
 *
 * All of them act on RGBA colour layers (`params.format === 'rgba'`). A pre-Phase-3 colour layer
 * (R8 mask x flat colour) keeps the generic Brush / Eraser, which is what B / E pick there.
 * Pointer handlers never notify React mid-stroke (charter S1); the stroke is one undo step. */
import type { Editor } from '../Editor';
import { COLOUR_BRUSH_ID, COLOUR_ERASER_ID, COLOUR_FILL_ID, EYEDROPPER_ID, FILL_MODE_ORDER, brushColour, colourFill, pickColour, setBrushColour } from '../paint/colourActions';
import { COLOUR_SPACING, COLOUR_TIPS, ColourStroke, REF_DWELL_MS, velocityFlow } from '../paint/colourBrush';
import { isRgbaColourLayer } from '../paint/colourLayer';
import { pushRecentColour } from '../paint/colourPalette';
import { activeCustomBrush, brushSpacing, customDab } from '../paint/customBrush';
import { brushPressure } from './pressure';
import { brushDabs, strokeSamplerFor, type DabSampler } from '../globe/globeBrush';
import type { PointerSample, Tool } from './types';

export const COLOUR_TOOL_ORDER = [COLOUR_BRUSH_ID, COLOUR_ERASER_ID, COLOUR_FILL_ID, EYEDROPPER_ID] as const;

/** Only a real pen's pressure lowers the opacity cap (tools/pressure.ts: a mouse is full). */
const pressureOf = (s: PointerSample) => brushPressure(s);

/** The active layer, when it is an RGBA colour layer; otherwise a notice and null. */
function paintableLayer(editor: Editor) {
  const layer = editor.activeLayer;
  if (layer && isRgbaColourLayer(layer)) return layer;
  if (layer?.kind === 'colourPaint') editor.notify(`"${layer.name}" is a flat-colour mask layer (made before per-pixel colour): paint it with the Brush (B), or add a new colour layer.`, 'warning');
  else editor.notify('Pick a colour layer to paint on (Layers panel, + > Colour paint layer).', 'warning');
  return null;
}

function eyedrop(editor: Editor, s: PointerSample): void {
  const p = pickColour(editor, s.x, s.y);
  setBrushColour(editor, p.colour);
}

function colourStrokeTool(id: typeof COLOUR_BRUSH_ID | typeof COLOUR_ERASER_ID, mode: 'paint' | 'erase'): Tool {
  let sampler: DabSampler | null = null;
  let stroke: ColourStroke | null = null;
  let lastTime = 0;
  const end = (editor: Editor) => {
    if (!sampler) return;
    sampler = null;
    stroke = null;
    void editor.endStroke();
    if (mode === 'paint') pushRecentColour(brushColour(editor));
  };
  const dabs = (editor: Editor, pts: Array<{ x: number; y: number }>, s: PointerSample, dwellMs: number) => {
    if (!pts.length) return;
    const o = editor.toolOptions(id);
    const flow = velocityFlow(o.velocity ?? 1, dwellMs);
    const pressure = pressureOf(s);
    editor.strokeEdit((store) => {
      if (store.channels !== 4) return;
      stroke ??= new ColourStroke(store, {
        mode,
        colour: brushColour(editor),
        opacity: o.strength,
        // The eraser shares the brush's tip.
        tip: COLOUR_TIPS[Math.round(editor.toolOptions(COLOUR_BRUSH_ID).tip ?? 0)] ?? 'soft',
        radius: o.size / 2,
        ...(activeCustomBrush(editor) ? { customTip: activeCustomBrush(editor)!.tip } : {}),
      });
      for (const p of pts) {
        const cd = customDab(editor, p.x, p.y, o.size / 2); // Phase 9 custom brush tip
        // Plan/10 §4.6: on the globe, the exact spherical cap (GLB-S3) plus a copy across the seam
        // (the copy samples the cloud noise at the original's position, so the cloud runs across).
        for (const g of brushDabs(editor, cd?.x ?? p.x, cd?.y ?? p.y, o.size / 2, 0)) {
          if (g.stretch === 1 && g.shift === 0 && !g.sphere) {
            if (cd) stroke.dab(cd.x, cd.y, flow, pressure, cd.cos, cd.sin);
            else stroke.dab(p.x, p.y, flow, pressure);
          } else stroke.dab(g.x, g.y, flow, pressure, cd?.cos ?? 1, cd?.sin ?? 0, g.stretch, g.shift, !!g.sphere);
        }
      }
    });
  };
  return {
    id,
    label: mode === 'paint' ? 'Colour brush' : 'Colour eraser',
    hotkey: mode === 'paint' ? 'Shift+B' : 'Shift+E',
    group: 'paint',
    hint: mode === 'paint' ? 'Tint the map with per-pixel colour (B on a colour layer). Alt+click picks a colour.' : 'Erase colour paint (E on a colour layer)',
    cursor: 'brush',
    layerKinds: ['colourPaint'],
    globe: true,
    options: {
      size: { min: 8, max: 2048, step: 8, default: 256 },
      strength: { default: mode === 'paint' ? 0.6 : 1, label: 'Opacity' },
      extra: [{ key: 'velocity', label: 'Velocity', min: 0.05, max: 1, step: 0.05, default: mode === 'paint' ? 0.5 : 1, hint: 'How fast paint builds up - slower strokes lay down more' }],
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      if (s.alt && mode === 'paint') return eyedrop(editor, s);
      const layer = paintableLayer(editor);
      if (!layer) return;
      if (!editor.beginStroke(layer.id, `${mode === 'paint' ? 'Paint colour on' : 'Erase colour on'} ${layer.name}`)) return;
      stroke = null;
      sampler = strokeSamplerFor(editor, editor.toolOptions(id).size / 2, brushSpacing(editor, COLOUR_SPACING));
      lastTime = s.time;
      dabs(editor, sampler.begin(s.x, s.y), s, REF_DWELL_MS);
    },
    onMove(editor, s) {
      if (!sampler || !editor.stroking) return;
      const pts = sampler.move(s.x, s.y);
      if (!pts.length) return;
      const dt = s.time - lastTime;
      lastTime = s.time;
      dabs(editor, pts, s, dt > 0 ? dt / pts.length : REF_DWELL_MS);
    },
    onUp: end,
    onCancel: end,
  };
}

function fillTool(): Tool {
  return {
    id: COLOUR_FILL_ID,
    label: 'Bucket fill',
    hotkey: 'G',
    group: 'paint',
    hint: 'Fill an area, the land, the water or the selection with the brush colour. Alt+click picks a colour.',
    cursor: 'crosshair',
    layerKinds: ['colourPaint'],
    globe: true, // Plan/10 GLB-S3: a click is one point (the projector's image px); regions flood across the seam
    options: {
      strength: { default: 1, label: 'Opacity' },
      extra: [{ key: 'tolerance', label: 'Tolerance', min: 0, max: 1, step: 0.02, default: 0.1, hint: 'Area fill: how different a colour may be and still fill' }],
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      if (s.alt) return eyedrop(editor, s);
      if (!paintableLayer(editor)) return;
      const o = editor.toolOptions(COLOUR_FILL_ID);
      const mode = FILL_MODE_ORDER[Math.round(o.mode ?? 0)] ?? 'region';
      void colourFill(editor, { mode, x: s.x, y: s.y, opacity: o.strength, tolerance: o.tolerance ?? 0.1 });
    },
  };
}

function eyedropperTool(): Tool {
  return {
    id: EYEDROPPER_ID,
    label: 'Eyedropper',
    hotkey: 'I',
    group: 'paint',
    hint: 'Click to take the colour under the cursor for the colour brush and fill (or hold Alt with them)',
    cursor: 'crosshair',
    globe: true, // a single point read: the globe's projector gives the image px
    onDown(editor, s) {
      if (s.button !== 0) return;
      eyedrop(editor, s);
    },
  };
}

export function registerColourTools(editor: Editor): void {
  editor.registerTool(colourStrokeTool(COLOUR_BRUSH_ID, 'paint'));
  editor.registerTool(colourStrokeTool(COLOUR_ERASER_ID, 'erase'));
  editor.registerTool(fillTool());
  editor.registerTool(eyedropperTool());
  // Hidden numeric options (shown by components/editor/ColourPaintOptions): colour, tip, fill mode.
  const brush = editor.options[COLOUR_BRUSH_ID];
  if (brush && brush.colour === undefined) editor.options[COLOUR_BRUSH_ID] = { ...brush, colour: brushColour(editor), tip: 0 };
  const fill = editor.options[COLOUR_FILL_ID];
  if (fill && fill.mode === undefined) editor.options[COLOUR_FILL_ID] = { ...fill, mode: 0 };
}

/** B / E on an RGBA colour layer pick the colour brush / eraser (Plan/06: "B picks the brush
 * that fits the active layer"); null = not a colour layer, let the caller decide. */
export function colourBrushForKey(editor: Editor, key: 'b' | 'e'): string | null {
  if (!isRgbaColourLayer(editor.activeLayer) || !editor.tools.has(COLOUR_BRUSH_ID)) return null;
  return key === 'b' ? COLOUR_BRUSH_ID : COLOUR_ERASER_ID;
}
