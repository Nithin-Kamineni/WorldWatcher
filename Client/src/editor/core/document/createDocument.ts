/** New documents, from the New-map dialog's choices (Plan/06 §5). Pure. */
import {
  GROUP_ORDER,
  SCHEMA_VERSION,
  type GridSpec,
  type Layer,
  type LayerGroup,
  type LayerKind,
  type MapMode,
  type MapProjectDoc,
  type UnitName,
} from './types';
import { makeFreshwaterLayer } from './freshwater';
import { rgbaColourParams } from '../paint/colourLayer';
import { DEFAULT_FLOOR } from './battle';
import { newLayerMaterials } from '../paint/materials';

export interface NewMapOptions {
  mode: MapMode;
  width: number;
  height: number;
  units?: { name: UnitName; perPixel: number };
  /** Battlemap: image px per 5 ft square (VTT convention 140). */
  pxPerSquare?: number;
  feetPerSquare?: number;
  /** Plan/10 GLB3: 'equirect' = a 2:1 world (globe) map. Atlas only; omitted = flat. */
  projection?: 'flat' | 'equirect';
}

export const DEFAULT_ATLAS_SIZE = { width: 8192, height: 4096 };
/** 58 x 58 squares at 140 px = 8120 px - the largest whole-square battlemap inside 8K. */
export const DEFAULT_BATTLEMAP_SQUARES = 58;
export const DEFAULT_PX_PER_SQUARE = 140;
export const MAX_CANVAS = 16384;
export const MIN_CANVAS = 256;

let counter = 0;
/** Short unique ids for layers - unique within a document is all they need to be, but random
 * so two tabs adding a layer never collide on merge-by-copy. */
export function newId(prefix: string): string {
  counter = (counter + 1) % 1679616;
  const rand = Math.floor(Math.random() * 2 ** 32).toString(36);
  return `${prefix}_${rand}${counter.toString(36)}`;
}

export function makeLayer(kind: LayerKind, name: string, params: Record<string, unknown> = {}): Layer {
  return { id: kind === 'land' ? 'land' : newId(kind), kind, name, visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params };
}

export function defaultGrid(mode: MapMode, pxPerSquare = DEFAULT_PX_PER_SQUARE, feetPerSquare = 5): GridSpec {
  return mode === 'battlemap'
    ? { kind: 'square', pxPerSquare, feetPerSquare, visible: true, colour: '#000000', opacity: 0.25, hexOrientation: 'flat', lineWidth: 2, offsetX: 0, offsetY: 0, aboveObjects: false, exported: true }
    : { kind: 'none', pxPerSquare: 256, feetPerSquare: 5, visible: false, colour: '#000000', opacity: 0.2, hexOrientation: 'flat', lineWidth: 3, offsetX: 0, offsetY: 0, aboveObjects: true, exported: true };
}

export function clampCanvas(n: number): number {
  return Math.max(MIN_CANVAS, Math.min(MAX_CANVAS, Math.round(n) || MIN_CANVAS));
}

export function createDocument(opts: NewMapOptions): MapProjectDoc {
  const { mode } = opts;
  const groups: LayerGroup[] = GROUP_ORDER.map((id) => ({ id, layers: [], collapsed: false }));
  const terrain = groups.find((g) => g.id === 'terrain')!;
  if (mode === 'atlas') {
    terrain.layers.push(makeLayer('land', 'Land'));
    // Phase 3: per-pixel colour (RGBA at 1:4) tinting the land, like Wonderdraft's ground colour
    // painter (paint/colourLayer.ts).
    terrain.layers.push(makeLayer('colourPaint', 'Ground colour', rgbaColourParams('land', '#7a9a52')));
    groups.find((g) => g.id === 'water')!.layers.push(makeFreshwaterLayer());
  } else {
    // Phase 7: the texture brush starts on a floor material (flagstone), not cobble.
    terrain.layers.push(makeLayer('texturePaint', 'Floor', { colour: '#8a7f6e', materials: newLayerMaterials('battlemap') }));
    // Phase 7 (Plan/06 battlemap groups): walls/doors and lights are ready from the start.
    groups.find((g) => g.id === 'effects')!.layers.push(makeLayer('lights', 'Lights'));
    groups.find((g) => g.id === 'overlay')!.layers.push(makeLayer('walls', 'Walls'));
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    mode,
    canvas: {
      width: clampCanvas(opts.width),
      height: clampCanvas(opts.height),
      units: opts.units ?? (mode === 'atlas' ? { name: 'mi', perPixel: 0.5 } : { name: 'ft', perPixel: (opts.feetPerSquare ?? 5) / (opts.pxPerSquare ?? DEFAULT_PX_PER_SQUARE) }),
      grid: defaultGrid(mode, opts.pxPerSquare, opts.feetPerSquare),
      ...(mode === 'atlas' && opts.projection === 'equirect' ? { projection: 'equirect' as const } : {}),
    },
    // Atlas maps start as Adventure (editor/core/theme); battle themes are Phase 7.
    themeId: mode === 'atlas' ? 'adventure' : 'default',
    themeOverrides: {},
    background: { colour: mode === 'atlas' ? '#9ec2cc' : '#b8ab92' },
    groups,
    objects: {},
    paths: [],
    regions: [],
    labels: [],
    shapes: [],
    overlays: [],
    pins: [],
    ...(mode === 'battlemap' ? { floors: [{ ...DEFAULT_FLOOR }] } : {}),
    walls: [],
    doors: [],
    lights: [],
    raster: { tileSize: 512, scale: 0.5, tiles: [] },
  };
}

/** Every layer, bottom first. */
export function allLayers(doc: MapProjectDoc): Layer[] {
  return doc.groups.flatMap((g) => g.layers);
}

export function findLayer(doc: MapProjectDoc, id: string): Layer | undefined {
  for (const g of doc.groups) for (const l of g.layers) if (l.id === id) return l;
  return undefined;
}
