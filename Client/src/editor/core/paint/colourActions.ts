/** Colour-painter actions shared by the tools (tools/colourTools.ts), the tool-options chrome and
 * the automation commands (automation/colourPaintCommands.ts), so a UI action and its automation
 * command are the same code.
 *
 *   - brush colour: one colour for the brush, the fill and the eyedropper, kept as the
 *     `colour` option (0xRRGGBB) of the colour brush tool, so it is remembered like any tool
 *     option (useEditorUiStore) and never journaled;
 *   - `colourFill`: bucket fill, ONE undo step through `Editor.editRasterAsync`, big fills in the
 *     raster worker (`editor.regionOps.fill`);
 *   - `pickColour`: the composited colour under a point. The scene registers a GPU picker
 *     (`setScenePicker`; renders that one pixel through the real pipeline, grade included);
 *     without one (node, automation with no canvas) a CPU estimate composites the base colour
 *     and the colour layers with their blend modes. Pure apart from those registries. */
import { findLayer, allLayers } from '../document/createDocument';
import type { Layer } from '../document/types';
import type { Editor } from '../Editor';
import { effectiveThemeId, resolveLook, TEXTURE_FLAT } from '../theme';
import { compositePremul, parseHex, scalePremul, type Rgba } from './colourBlend';
import { colourTarget, isRgbaColourLayer, type ColourTarget } from './colourLayer';
import { runFillJob, type FillJobInput, type FillMode } from './colourFill';
import { pushRecentColour, themePalette } from './colourPalette';

export const COLOUR_BRUSH_ID = 'colourBrush';
export const COLOUR_ERASER_ID = 'colourEraser';
export const COLOUR_FILL_ID = 'colourFill';
export const EYEDROPPER_ID = 'eyedropper';
export const COLOUR_TOOL_IDS = [COLOUR_BRUSH_ID, COLOUR_ERASER_ID, COLOUR_FILL_ID, EYEDROPPER_ID] as const;

export function isColourTool(id: string): boolean {
  return (COLOUR_TOOL_IDS as readonly string[]).includes(id);
}

/** Fill mode as a number (tool options are numbers): FILL_MODE_ORDER[option]. */
export const FILL_MODE_ORDER: readonly FillMode[] = ['region', 'land', 'water', 'selection'];

/** Above this many colour mask px a fill runs in the raster worker (same rule as the lasso). */
export const FILL_SYNC_MAX_AREA = 128 * 1024;

// ------------------------------------------------------------------------------ brush colour

export function brushColour(editor: Editor): number {
  const c = editor.options[COLOUR_BRUSH_ID]?.colour;
  if (typeof c === 'number' && Number.isFinite(c)) return c;
  return parseHex(themePalette(editor.doc).ground[0]) ?? 0x7a9a52;
}

/** Set the shared brush colour (and remember it as recent). */
export function setBrushColour(editor: Editor, colour: number | string, remember = true): number | null {
  const n = typeof colour === 'number' ? colour : parseHex(colour);
  if (n === null) return null;
  editor.setToolOptions(COLOUR_BRUSH_ID, { colour: n });
  if (remember) pushRecentColour(n);
  return n;
}

/** The RGBA colour layer an action applies to: an explicit id, else the active layer when it is
 * one, else the first RGBA colour layer whose target matches `prefer`. */
export function colourLayerFor(editor: Editor, layerId?: string, prefer?: ColourTarget): Layer | null {
  if (layerId) {
    const l = findLayer(editor.doc, layerId);
    return l && isRgbaColourLayer(l) ? l : null;
  }
  const active = editor.activeLayer;
  if (active && isRgbaColourLayer(active)) return active;
  const all = allLayers(editor.doc).filter(isRgbaColourLayer);
  return (prefer ? all.find((l) => colourTarget(l, editor.doc) === prefer) : undefined) ?? all[0] ?? null;
}

// ------------------------------------------------------------------------------ fill

export interface ColourFillOptions {
  layerId?: string;
  mode: FillMode;
  /** World px (region mode: the seed). */
  x?: number;
  y?: number;
  colour?: number;
  opacity?: number;
  tolerance?: number;
  /** Remove paint over the area instead of adding it. */
  erase?: boolean;
}

export interface ColourFillResult {
  changed: boolean;
  pixels: number;
  tiles: number;
  ms: number;
  worker: boolean;
}

/** Bucket fill: one undo step. Resolves with what changed (false when refused or a no-op). */
export async function colourFill(editor: Editor, o: ColourFillOptions): Promise<ColourFillResult> {
  const none: ColourFillResult = { changed: false, pixels: 0, tiles: 0, ms: 0, worker: false };
  const layer = colourLayerFor(editor, o.layerId);
  if (!layer) {
    editor.notify('Bucket fill works on a colour layer - add one in the Layers panel.', 'warning');
    return none;
  }
  if (o.mode === 'selection' && !editor.selection.active) {
    editor.notify('Nothing is selected - draw a lasso selection first.', 'warning');
    return none;
  }
  if (o.mode === 'region' && (o.x === undefined || o.y === undefined)) return none;
  const colour = o.colour ?? brushColour(editor);
  const opacity = o.opacity ?? 1;
  let result = none;
  const verb = o.erase ? 'Erase' : 'Fill';
  const label = o.mode === 'region' ? `${verb} area on ${layer.name}` : o.mode === 'selection' ? `${verb} selection on ${layer.name}` : `${verb} ${o.mode} on ${layer.name}`;
  const landStore = editor.doc.mode === 'atlas' ? editor.raster.get('land') : undefined;
  await editor.editRasterAsync(layer.id, label, async (store) => {
    // Everything read synchronously here, before the first await (the layer is busy meanwhile).
    let rect = { x: 0, y: 0, w: store.maskWidth, h: store.maskHeight };
    if (o.mode === 'selection') {
      const b = selectionMaskRect(editor, store.scale, store.maskWidth, store.maskHeight);
      if (!b) return null;
      rect = b;
    }
    const tiles: Array<[number, Uint8Array]> = [];
    for (const key of store.keysInRect(rect.x, rect.y, rect.w, rect.h)) {
      const t = store.getTileByKey(key);
      if (t) tiles.push([key, t.slice()]);
    }
    let land: FillJobInput['land'] = null;
    if (landStore && o.mode !== 'selection') {
      const ratio = Math.max(1, Math.round(landStore.scale / store.scale));
      land = { ratio, tileSize: landStore.tileSize, tiles: [...landStore.entries()].map(([k, t]) => [k, t.slice()] as [number, Uint8Array]) };
    }
    const input: FillJobInput = {
      mode: o.mode,
      colour,
      opacity,
      tolerance: o.tolerance ?? 0.1,
      erase: o.erase,
      geometry: { maskWidth: store.maskWidth, maskHeight: store.maskHeight, tileSize: store.tileSize, scale: store.scale },
      rect,
      tiles,
      land,
      selection: o.mode === 'selection' ? editor.selection.paths : null,
      seed: o.x !== undefined && o.y !== undefined ? { x: o.x * store.scale, y: o.y * store.scale } : null,
      // Plan/10 GLB-S3: on a globe map a region fill continues across the seam.
      ...(editor.doc.canvas.projection === 'equirect' ? { wrapX: true } : {}),
    };
    const big = rect.w * rect.h > FILL_SYNC_MAX_AREA && !!editor.regionOps.fill;
    const out = big ? await editor.regionOps.fill!(input) : runFillJob(input);
    result = { changed: false, pixels: out.pixels, tiles: out.tiles.length, ms: out.ms, worker: big };
    if (!out.tiles.length) return null;
    return (s) => {
      for (const [key, data] of out.tiles) s.replaceTile(key, data);
    };
  }).then((changed) => {
    result = { ...result, changed };
  });
  if (result.changed && !o.erase) pushRecentColour(colour);
  return result;
}

function selectionMaskRect(editor: Editor, scale: number, mw: number, mh: number): { x: number; y: number; w: number; h: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of editor.selection.paths)
    for (const pt of p) {
      minX = Math.min(minX, pt.x);
      minY = Math.min(minY, pt.y);
      maxX = Math.max(maxX, pt.x);
      maxY = Math.max(maxY, pt.y);
    }
  if (!Number.isFinite(minX)) return null;
  const x0 = Math.max(0, Math.floor(minX * scale) - 1);
  const y0 = Math.max(0, Math.floor(minY * scale) - 1);
  const x1 = Math.min(mw, Math.ceil(maxX * scale) + 1);
  const y1 = Math.min(mh, Math.ceil(maxY * scale) + 1);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

// ------------------------------------------------------------------------------ eyedropper

/** Returns straight [r, g, b] 0..255 of the composited map at world (x, y), or null. */
export type ScenePicker = (x: number, y: number) => [number, number, number] | null;

const pickers = new WeakMap<Editor, ScenePicker>();

export function setScenePicker(editor: Editor, picker: ScenePicker | null): void {
  if (picker) pickers.set(editor, picker);
  else pickers.delete(editor);
}

export interface PickResult {
  colour: number;
  hex: string;
  source: 'scene' | 'cpu';
}

/** The colour under world (x, y): the scene's real composite when a scene is attached, else the
 * CPU estimate. */
export function pickColour(editor: Editor, x: number, y: number): PickResult {
  const picker = pickers.get(editor);
  if (picker) {
    try {
      const rgb = picker(x, y);
      if (rgb) {
        const colour = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
        return { colour, hex: hexOf(colour), source: 'scene' };
      }
    } catch {
      /* graphics restarting: fall through to the estimate */
    }
  }
  const c = estimateColour(editor, x, y);
  const colour = (Math.round(c[0] * 255) << 16) | (Math.round(c[1] * 255) << 8) | Math.round(c[2] * 255);
  return { colour, hex: hexOf(colour), source: 'cpu' };
}

const hexOf = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

/** CPU composite: base (ground colour on land, flat water colour at sea, the floor colour on a
 * battlemap), then every visible colour layer in draw order with its opacity, target clip and
 * blend mode. Ignores theme textures, coast FX and grading - an estimate. Straight 0..1. */
export function estimateColour(editor: Editor, x: number, y: number): [number, number, number] {
  const doc = editor.doc;
  const landStore = doc.mode === 'atlas' ? editor.raster.get('land') : undefined;
  const onLand = landStore ? landStore.sample(x, y) >= 128 : doc.mode !== 'atlas';
  let base: [number, number, number];
  if (doc.mode !== 'atlas') base = rgbOf(doc.background.colour);
  else {
    const look = resolveLook(effectiveThemeId(doc.themeId, doc.mode), doc.themeOverrides, doc.mode);
    base = onLand ? rgbOf(look.groundColour) : (TEXTURE_FLAT.water[look.waterTexture] ?? TEXTURE_FLAT.water.none);
  }
  let acc: Rgba = [base[0], base[1], base[2], 1];
  for (const layer of allLayers(doc)) {
    if (!layer.visible || layer.kind !== 'colourPaint') continue;
    const store = editor.raster.get(layer.id);
    if (!store) continue;
    let px: Rgba;
    if (isRgbaColourLayer(layer)) {
      const target = colourTarget(layer, doc);
      if ((target === 'land' && !onLand) || (target === 'water' && onLand)) continue;
      const mx = Math.floor(x * store.scale);
      const my = Math.floor(y * store.scale);
      const b = store.readRegion(mx, my, 1, 1);
      px = [b[0] / 255, b[1] / 255, b[2] / 255, b[3] / 255];
    } else {
      const m = store.sample(x, y) / 255;
      const [r, g, b] = rgbOf(layer.params.colour);
      px = [r * m, g * m, b * m, m];
    }
    if (px[3] <= 0) continue;
    acc = compositePremul(acc, scalePremul(px, layer.opacity), layer.blend);
  }
  return [acc[0], acc[1], acc[2]];
}

function rgbOf(hex: unknown): [number, number, number] {
  const n = parseHex(typeof hex === 'string' ? hex.slice(0, 7) : hex) ?? 0x808080;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
