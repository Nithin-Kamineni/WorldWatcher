/** The material library for texture-paint layers (Plan/03 §5, Plan/05 §4.3 source 3).
 *
 * v1 (the user's call, 2026-11-28): 12 GENERATED procedural floor materials (materialGen.ts, made
 * in a worker at 1024², seamless) plus the 6 Wonderdraft parchment ground textures served by
 * `GET /editor-textures/ground/{name}` (never bundled). Until a texture is on the GPU the splat
 * shader draws its flat mean colour.
 *
 * A texture-paint layer lists its materials in `layer.params.materials` (up to 16 ids). Each list
 * index is a SLOT with its own R8 weight store (rasterIds.ts): slot 0 = the layer id, slot i =
 * `${layerId}~m${i}`. Stores are created lazily, so a layer that only ever paints 4 materials
 * costs what a 4-material layer costs. Pure. */
import type { Layer, MapMode } from '../document/types';
import { RASTER_SUB_SEPARATOR } from '../document/rasterIds';
import { BANK_MATERIALS, BANK_MATERIAL_PREFIX } from './bankMaterials';

export const MAX_MATERIALS = 16;

/** 'bank' (Phase 8): the asset bank's CC0 textures (bankMaterials.ts), `GET /editor-textures/bank/{name}`. */
export type MaterialSource = 'generated' | 'wonderdraft' | 'bank';

export interface MaterialDef {
  id: string;
  name: string;
  source: MaterialSource;
  /** Mean colour, drawn until the texture is on the GPU. */
  flat: string;
  /** World px covered by one repeat of the texture (before the per-cell random scale). */
  repeatPx: number;
  /** Wonderdraft ground texture name (source 'wonderdraft') or bank texture name (source 'bank'). */
  textureName?: string;
  /** Library grouping for the picker. */
  group: 'Ground' | 'Stone' | 'Cold' | 'Wet' | 'Hot' | 'Floors' | 'Parchment';
}

/** Phase 7 APPENDED the battlemap floors (flagstone, planks, water); never reorder. */
export const GENERATED_MATERIAL_IDS = ['grass', 'dry-grass', 'dirt', 'mud', 'sand', 'rock', 'cobble', 'snow', 'ice', 'forest-floor', 'swamp', 'lava', 'flagstone', 'planks', 'water'] as const;
export type GeneratedMaterialId = (typeof GENERATED_MATERIAL_IDS)[number];

const gen = (id: GeneratedMaterialId, name: string, flat: string, group: MaterialDef['group'], repeatPx = 1024): MaterialDef => ({ id, name, source: 'generated', flat, repeatPx, group });
const wd = (name: string, flat: string): MaterialDef => ({ id: `wd:${name}`, name: `${name} parchment`, source: 'wonderdraft', flat, repeatPx: 2048, textureName: name, group: 'Parchment' });

/** Every material, in picker order. Flat colours are the measured means of the textures (the
 * Wonderdraft ones from the extracted art; the generated ones from materialGen at 1024²). */
export const MATERIALS: readonly MaterialDef[] = [
  gen('grass', 'Grass', '#55752d', 'Ground'),
  gen('dry-grass', 'Dry grass', '#a29255', 'Ground'),
  gen('dirt', 'Dirt', '#7c6244', 'Ground'),
  gen('forest-floor', 'Forest floor', '#4c3a24', 'Ground'),
  gen('sand', 'Sand', '#cdb887', 'Ground'),
  gen('rock', 'Rock', '#76736e', 'Stone'),
  gen('cobble', 'Cobblestone', '#6b6760', 'Stone', 768),
  gen('snow', 'Snow', '#dce3ec', 'Cold'),
  gen('ice', 'Ice', '#a0c6d8', 'Cold'),
  gen('mud', 'Mud', '#3e3124', 'Wet'),
  gen('swamp', 'Swamp', '#344027', 'Wet'),
  gen('lava', 'Lava', '#57331b', 'Hot'),
  wd('Paper', '#e4d2b4'),
  wd('Feudal', '#f5deb7'),
  wd('Vintage', '#f9e2c4'),
  wd('Worn', '#d2c9a6'),
  wd('Equirectangular', '#cdb899'),
  wd('Black & White', '#ffffff'),
  // Phase 8: the asset bank. APPENDED, never interleaved - shapes store a material as its index here.
  ...BANK_MATERIALS.map((b): MaterialDef => ({ id: `${BANK_MATERIAL_PREFIX}${b.name}`, name: b.title, source: 'bank', flat: b.flat, repeatPx: b.repeatPx, textureName: b.name, group: b.group })),
  // Phase 7: generated battlemap floors (Plan/05 §4.3 step 3) - also APPENDED, for the same reason.
  gen('flagstone', 'Flagstones', '#67625a', 'Floors', 1024),
  gen('planks', 'Wood planks', '#6c4829', 'Floors', 1024),
  gen('water', 'Water', '#235269', 'Wet'),
];

const BY_ID = new Map(MATERIALS.map((m) => [m.id, m]));

export function getMaterial(id: string): MaterialDef | undefined {
  return BY_ID.get(id);
}

export function isMaterialId(id: unknown): id is string {
  return typeof id === 'string' && BY_ID.has(id);
}

/** What a texture-paint layer starts with when its params name no materials (new layers, and
 * Phase 1 layers - whose painted tiles become slot 0). */
export function defaultMaterials(mode: MapMode): string[] {
  return mode === 'battlemap' ? ['cobble', 'dirt', 'grass', 'rock'] : ['grass', 'dirt', 'sand', 'rock'];
}

/** What a NEW texture layer starts with (Phase 7: a battlemap's brush defaults to a floor - B paints
 * flagstones). Written into the layer's params, so it never changes a layer made before this;
 * `defaultMaterials` stays what an older layer without a list falls back to. */
export function newLayerMaterials(mode: MapMode): string[] {
  return mode === 'battlemap' ? ['flagstone', 'planks', 'dirt', 'grass', 'cobble', 'water'] : defaultMaterials(mode);
}

/** The layer's material slots: `params.materials` if valid, else the default for the mode.
 * Unknown ids (a later library dropped one) are kept as slots so their weights survive, and
 * render as a neutral grey. */
export function layerMaterials(layer: Pick<Layer, 'params'>, mode: MapMode): string[] {
  const raw = layer.params.materials;
  if (Array.isArray(raw) && raw.length > 0 && raw.every((x) => typeof x === 'string')) return (raw as string[]).slice(0, MAX_MATERIALS);
  return defaultMaterials(mode);
}

/** The raster id of slot `slot` of texture layer `layerId`. */
export function splatRasterId(layerId: string, slot: number): string {
  return slot === 0 ? layerId : `${layerId}${RASTER_SUB_SEPARATOR}m${slot}`;
}

/** The slot a raster id stands for (0 for the layer's own id), or -1 if it isn't a splat id. */
export function splatSlotOf(rasterId: string): number {
  const i = rasterId.indexOf(`${RASTER_SUB_SEPARATOR}m`);
  if (i < 0) return 0;
  const n = Number(rasterId.slice(i + 2));
  return Number.isInteger(n) && n > 0 && n < MAX_MATERIALS ? n : -1;
}

/** "#rrggbb" -> [r, g, b] 0..255; grey when unparseable. */
export function flatRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [128, 128, 128];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
