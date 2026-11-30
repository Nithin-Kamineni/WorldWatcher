/** Phase 1's tools: navigation plus the raster brush and eraser that every later raster tool
 * builds on (Plan/06 §2 hotkeys). The brush paints whichever raster layer is active - land on
 * an atlas, the floor or a colour layer elsewhere - which is Plan/06's "layer decides tools"
 * turned around: picking the brush selects a layer it can paint. */
import type { Editor } from '../Editor';
import { brushDabs, dabShape, strokeSamplerFor, type DabSampler } from '../globe/globeBrush';
import { FRESHWATER_TOOL_ORDER, registerFreshwaterTools } from './freshwaterTools';
import { RIVER_TOOL_ID, registerRiverTool } from './riverTool';
import { TERRAIN_TOOL_ORDER, registerTerrainTools } from './terrainTools';
import { TEXTURE_TOOL_ORDER, registerTextureTools } from './textureTools';
import { COLOUR_TOOL_ORDER, registerColourTools } from './colourTools';
import { SELECT_TOOL_ID, registerSelectTool } from './selectTool';
import { STAMP_TOOL_ID, stampTool } from './stampTool';
import { OBJECT_ERASER_ID, objectEraserTool } from './objectEraser';
import { AREA_FILL_TOOL_ID, SCATTER_TOOL_ID, registerScatterTool } from './scatterTool';
import { registerAreaFillTool } from './areaFillTool';
import { PATH_TOOL_ID, registerPathTool } from './pathTool';
import { PATH_EDIT_TOOL_ID, registerPathEditTool } from './pathEditTool';
import { SHAPE_TOOL_ID, shapeTool } from './shapeTool';
import { TERRITORY_TOOL_ID, territoryTool } from './territoryTool';
import { LABEL_TOOL_ID, labelTool } from './labelTool';
import { BOX_TOOL_ID, CARTO_TOOL_ID, boxTool, cartographyTool } from './overlayTools';
import { MEASURE_TOOL_ID, measureTool } from './measureTool';
import { TRACE_TOOL_ID, traceTool } from './traceTool';
import { PIN_TOOL_ID, pinTool } from './pinTool';
import { UNEXPLORED_TOOL_ORDER, registerUnexploredTools } from './unexploredTools';
import { WALL_TOOL_ORDER, registerWallTools } from './wallTool';
import { LIGHT_TOOL_ID, lightTool } from './lightTool';
import { FILTER_MASK_TOOL_ID, filterMaskTool } from './filterMaskTool';
import { ELEVATION_TOOL_ORDER, elevationTools } from './elevationTools';
import { brushPressure } from './pressure';
import type { PointerSample, Tool } from './types';

const RASTER_EDIT_KINDS = ['land', 'colourPaint', 'texturePaint'] as const;

function rasterTool(id: 'brush' | 'eraser', mode: 'add' | 'erase'): Tool {
  let sampler: DabSampler | null = null;
  const dab = (editor: Editor, x: number, y: number, pressure: number) => {
    const o = editor.toolOptions(id);
    // Plan/10 GLB-S3: on the globe, the exact spherical cap plus a copy across the seam; flat,
    // the one round dab exactly as before.
    for (const g of brushDabs(editor, x, y, o.size / 2, 0)) editor.strokeDab({ x: g.x, y: g.y, radius: o.size / 2, hardness: o.hardness, mode, strength: o.strength * pressure, ...dabShape(g) });
  };
  return {
    id,
    label: mode === 'add' ? 'Brush' : 'Eraser',
    hotkey: mode === 'add' ? 'B' : 'E',
    group: 'land',
    hint: mode === 'add' ? 'Paint the active land or paint layer' : 'Erase from the active land or paint layer',
    cursor: 'brush',
    layerKinds: [...RASTER_EDIT_KINDS],
    globe: true, // Plan/10 GLB-S3: the legacy R8 brush paints on the globe too (sphere dabs, seam copies)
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
      sampler = strokeSamplerFor(editor, editor.toolOptions(id).size / 2, 0.25);
      for (const p of sampler.begin(s.x, s.y)) dab(editor, p.x, p.y, brushPressure(s));
    },
    onMove(editor, s) {
      if (!sampler || !editor.stroking) return;
      for (const p of sampler.move(s.x, s.y)) dab(editor, p.x, p.y, brushPressure(s));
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
    globe: true, // on the globe view a drag rotates it (CanvasInput's globe projector navigates)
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
  registerSelectTool(editor); // Phase 4: select/transform placed objects (V)
  editor.registerTool(panTool());
  editor.registerTool(zoomTool());
  // Phase 2: land brush/eraser, raise/lower coast, lasso (atlas maps show them).
  registerTerrainTools(editor);
  // Phase 3: multi-material texture brush / eraser (B / E on a texture-paint layer).
  registerTextureTools(editor);
  // Phase 3: freshwater brush/eraser (W / Shift+W), lake (K), river (Shift+K) - the freshwater mask.
  registerFreshwaterTools(editor);
  registerRiverTool(editor);
  // Phase 3: colour brush / eraser, bucket fill (G), eyedropper (I) - RGBA colour layers.
  registerColourTools(editor);
  // Phase 4: stamp (S) and object eraser (E on a stamps layer).
  editor.registerTool(stampTool());
  editor.registerTool(objectEraserTool());
  // Phase 4: scatter brush (T) and area / density fill (Shift+T).
  registerScatterTool(editor);
  registerAreaFillTool(editor);
  // Phase 5: path tool (P) and edit points (Shift+P).
  registerPathTool(editor);
  registerPathEditTool(editor);
  // Phase 5: shape tool (U) - polygon / rectangle / ellipse with a material fill.
  editor.registerTool(shapeTool());
  // Phase 5: territory tool (Y) - regions with coast snapping.
  editor.registerTool(territoryTool());
  // Phase 6: label tool (X) - place, edit in place, curve / fit to path.
  editor.registerTool(labelTool());
  // Phase 6: box / cartouche (Shift+X) and Cartography (compass, rhumb lines, scale bar, frame).
  editor.registerTool(boxTool());
  editor.registerTool(cartographyTool());
  // Phase 6: measure (M, view-only) and the trace image tool (opened from the Map menu).
  editor.registerTool(measureTool());
  editor.registerTool(traceTool());
  // Phase 8: pin tool (N, atlas) - place, link, drag, relink.
  editor.registerTool(pinTool());
  // Plan/10 GLB1: Unexplored reveal (F) / hide (Shift+F) - atlas maps' blackout.
  registerUnexploredTools(editor);
  // AU5: raise (Q) / lower (Shift+Q) terrain - the atlas elevation layer.
  for (const t of elevationTools()) editor.registerTool(t);
  // Phase 7: wall (W), edit walls (Shift+W), door (D) - battlemaps only.
  registerWallTools(editor);
  // Phase 7: light (O) and filter-mask brush (Shift+O) - battlemaps only.
  editor.registerTool(lightTool());
  editor.registerTool(filterMaskTool());
}

/** Phase 8 atlas tools on the rail (pins). */
export const ATLAS_TOOL_ORDER: string[] = [PIN_TOOL_ID, ...UNEXPLORED_TOOL_ORDER];

/** Phase 4 object tools on the rail (scatter / area fill join this group). */
export const OBJECT_TOOL_ORDER: string[] = [STAMP_TOOL_ID, SCATTER_TOOL_ID, AREA_FILL_TOOL_ID, OBJECT_ERASER_ID];

/** Phase 5 path tools on the rail (agents adding shape / territory tools may join this group). */
export const PATH_TOOL_ORDER: string[] = [PATH_TOOL_ID, PATH_EDIT_TOOL_ID, SHAPE_TOOL_ID];

/** Phase 5 territory tool on the rail (Regions). */
export const REGION_TOOL_ORDER: string[] = [TERRITORY_TOOL_ID];

/** Phase 6 text tools on the rail (the box / cartouche tool may join this group). */
export const TEXT_TOOL_ORDER: string[] = [LABEL_TOOL_ID, BOX_TOOL_ID];

/** Phase 6 cartography overlays on the rail (Plan/06 "Compass/Scale/Frame"). */
export const OVERLAY_TOOL_ORDER: string[] = [CARTO_TOOL_ID, MEASURE_TOOL_ID, TRACE_TOOL_ID];

/** Phase 7 battlemap tools on the rail (walls, doors; the light tools may join this group). */
export const BATTLE_TOOL_ORDER: string[] = [...WALL_TOOL_ORDER, LIGHT_TOOL_ID, FILTER_MASK_TOOL_ID];

/** The rail's groups, top to bottom. A tool whose `modes` exclude the map's mode is hidden. */
export const TOOL_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [[SELECT_TOOL_ID, 'pan', 'zoom'], TERRAIN_TOOL_ORDER, ELEVATION_TOOL_ORDER, [...FRESHWATER_TOOL_ORDER, RIVER_TOOL_ID], ['brush', 'eraser'], TEXTURE_TOOL_ORDER, COLOUR_TOOL_ORDER, OBJECT_TOOL_ORDER, PATH_TOOL_ORDER, REGION_TOOL_ORDER, TEXT_TOOL_ORDER, OVERLAY_TOOL_ORDER, ATLAS_TOOL_ORDER, BATTLE_TOOL_ORDER];
export const TOOL_ORDER = TOOL_GROUPS.flat();
