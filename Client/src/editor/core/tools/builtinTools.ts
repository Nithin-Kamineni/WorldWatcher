/** Phase 1's tools: navigation plus the raster brush and eraser that every later raster tool
 * builds on (Plan/06 §2 hotkeys). The brush paints whichever raster layer is active - land on
 * an atlas, the floor or a colour layer elsewhere - which is Plan/06's "layer decides tools"
 * turned around: picking the brush selects a layer it can paint. */
import { StrokeSampler } from '../../../engine/maskTiles';
import type { Editor } from '../Editor';
import { TERRAIN_TOOL_ORDER, registerTerrainTools } from './terrainTools';
import type { PointerSample, Tool } from './types';

const RASTER_EDIT_KINDS = ['land', 'colourPaint', 'texturePaint'] as const;

function rasterTool(id: 'brush' | 'eraser', mode: 'add' | 'erase'): Tool {
  let sampler: StrokeSampler | null = null;
  const dab = (editor: Editor, x: number, y: number, pressure: number) => {
    const o = editor.toolOptions(id);
    editor.strokeDab({ x, y, radius: o.size / 2, hardness: o.hardness, mode, strength: o.strength * (pressure > 0 ? Math.min(1, pressure * 1.25) : 1) });
  };
  return {
    id,
    label: mode === 'add' ? 'Brush' : 'Eraser',
    hotkey: mode === 'add' ? 'B' : 'E',
    group: 'land',
    hint: mode === 'add' ? 'Paint the active land or paint layer' : 'Erase from the active land or paint layer',
    cursor: 'brush',
    layerKinds: [...RASTER_EDIT_KINDS],
    options: { size: { min: 8, max: 2048, step: 8, default: 256 }, hardness: { default: 0.5 }, strength: { default: 1 } },
    onDown(editor, s) {
      if (s.button !== 0) return;
      const layer = editor.activeLayer;
      if (!layer) {
        editor.notify('Pick a layer to paint on.', 'warning');
        return;
      }
      const verb = mode === 'add' ? 'Paint' : 'Erase';
      if (!editor.beginStroke(layer.id, `${verb} ${layer.name}`)) return;
      sampler = new StrokeSampler(editor.toolOptions(id).size / 2, 0.25);
      for (const p of sampler.begin(s.x, s.y)) dab(editor, p.x, p.y, s.pressure);
    },
    onMove(editor, s) {
      if (!sampler || !editor.stroking) return;
      for (const p of sampler.move(s.x, s.y)) dab(editor, p.x, p.y, s.pressure);
    },
    onUp(editor) {
      if (!sampler) return;
      sampler = null;
      void editor.endStroke();
    },
    onCancel(editor) {
      if (!sampler) return;
      sampler = null;
      void editor.endStroke();
    },
  };
}

function panTool(): Tool {
  let last: { x: number; y: number } | null = null;
  return {
    id: 'pan',
    label: 'Pan',
    hotkey: 'H',
    group: 'navigate',
    hint: 'Drag to move around (or hold Space, or drag with the middle button)',
    cursor: 'grab',
    onDown(_e, s) {
      last = { x: s.sx, y: s.sy };
    },
    onMove(editor, s) {
      if (!last) return;
      editor.camera.panBy(s.sx - last.x, s.sy - last.y);
      last = { x: s.sx, y: s.sy };
    },
    onUp() {
      last = null;
    },
    onCancel() {
      last = null;
    },
  };
}

function zoomTool(): Tool {
  return {
    id: 'zoom',
    label: 'Zoom',
    hotkey: 'Z',
    group: 'navigate',
    hint: 'Click to zoom in, Alt+click to zoom out',
    cursor: 'zoom',
    onDown(editor, s: PointerSample) {
      editor.camera.zoomAt({ x: s.sx, y: s.sy }, s.alt ? 1 / 1.6 : 1.6);
    },
  };
}

export function registerBuiltinTools(editor: Editor): void {
  editor.registerTool(rasterTool('brush', 'add'));
  editor.registerTool(rasterTool('eraser', 'erase'));
  editor.registerTool(panTool());
  editor.registerTool(zoomTool());
  // Phase 2: land brush/eraser, raise/lower coast, lasso (atlas maps show them).
  registerTerrainTools(editor);
}

/** The rail's groups, top to bottom. A tool whose `modes` exclude the map's mode is hidden. */
export const TOOL_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [['pan', 'zoom'], TERRAIN_TOOL_ORDER, ['brush', 'eraser']];
export const TOOL_ORDER = TOOL_GROUPS.flat();
