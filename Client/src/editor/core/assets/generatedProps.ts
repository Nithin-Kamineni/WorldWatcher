/** The procedural props (core/props, ART5) as catalogue rows (Plan/09 §5.4 wiring). No DB rows:
 * every `PROP_DEFS` entry x its seeds becomes an `EditorAssetInfo` synthesised here, and
 * `ApiAssetCatalog` merges them into every search (`extras`).
 *
 *   id      `gen:<def>:<seed>` - stable; a placed object stores it, never reuse one.
 *   image   `{kind: 'single', url: 'gen:<def>:<seed>'}` - objectTextures.ts routes a `gen:` url to
 *           the props worker instead of fetch(), so the LRU, context-loss rebuild and export work
 *           unchanged. The thumbnail is the same pseudo url (the browser tile renders it).
 *   set     the def id, so the stamp tool's shuffle cycles the variants.
 *
 * Painted props carry `pxPerSquare` (battlemap grid scaling, objects/footprint.ts) and
 * `noShadow` for flat decals (puddle, blood, cracks, leaf litter); ink props are paintable
 * `sample_color` symbols sized for an atlas map, except the ones that sit on water.
 *
 * Pure; `generatedProps.test.ts`. */
import { PROP_DEFS, PROP_SIZE, type PropDef } from '../props';
import type { EditorAssetInfo } from './types';
import { propAssetId } from './generatedPropIds';

export { GEN_PREFIX, parsePropAssetId, propAssetId } from './generatedPropIds';

/** Long edge, image px at scale 1, an ink prop should cover on an atlas map (WD inked symbols are
 * ~60-120 px at a 1920-wide map). Anything unlisted: 96. */
const ATLAS_PX: Record<string, number> = {
  'ink-volcano': 110,
  'ink-mesa': 96,
  'ink-canyon': 150,
  'ink-glacier': 120,
  'ink-dunes': 96,
  'ink-swamp': 56,
  'ink-jungle': 72,
  'ink-standing-stones': 120,
  'ink-portal': 90,
  'ink-reef': 160,
  'ink-whirlpool': 150,
};

function isPaintable(def: PropDef): boolean {
  const own = (def as PropDef & { paintable?: boolean }).paintable;
  return typeof own === 'boolean' ? own : def.style === 'generated-ink';
}

export function propAsset(def: PropDef, seed: number, index: number): EditorAssetInfo {
  const id = propAssetId(def.id, seed);
  const ink = def.style === 'generated-ink';
  const paintable = isPaintable(def);
  return {
    id,
    source: 'generated',
    sourceKind: 'generated',
    kind: 'stamp',
    pack: 'generated',
    set: def.id,
    category: def.category,
    name: `${def.name} ${index + 1}`,
    tags: [`style:${def.style}`, ...def.sub.map((s) => `sub:${s}`), def.mode, 'generated'],
    width: PROP_SIZE,
    height: PROP_SIZE,
    anchorX: def.anchor[0],
    anchorY: def.anchor[1],
    defaultScale: ink ? Math.round(((ATLAS_PX[def.id] ?? 96) / PROP_SIZE) * 10000) / 10000 : 1,
    paintable,
    customColours: 0,
    drawMode: paintable ? 'sample_color' : 'normal',
    image: { kind: 'single', url: id },
    mask: null,
    isFavorite: false,
    thumbUrl: id,
    credit: null,
    style: def.style,
    pxPerSquare: def.mode === 'battlemap' ? (def.pxPerSquare ?? null) : null,
    footprint: null,
    noShadow: !def.shadow,
  };
}

let cached: EditorAssetInfo[] | null = null;

/** Every generated prop variant (computed once). */
export function generatedPropAssets(): EditorAssetInfo[] {
  if (!cached) cached = PROP_DEFS.flatMap((def) => def.seeds.map((seed, i) => propAsset(def, seed, i)));
  return cached;
}
