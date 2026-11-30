/** Procedural props (ART5, Plan/09 §5.4) - the registry.
 *
 * Every generator is `(seed, params) -> PropImage` (straight RGBA8 + anchor), pure and
 * deterministic: integer-hash noise only, the polynomial trig in math.ts, no Math.random / sin /
 * cos / pow / atan2 / hypot - the same rules as procgen/landmass.ts and paint/materialGen.ts.
 * Golden hashes in props.test.ts pin each one: changing a generator changes every map that placed
 * its props, so do it on purpose, bump PROPS_VERSION and update the goldens.
 *
 *   painted (battlemap, "generated-painted"): battlemap/rocks.ts, vegetation.ts, ground.ts on the
 *     shared height-field lighting in painted.ts (top-left light, AO, self-shadow, painted rim).
 *   ink (atlas, "generated-ink"): atlas/terrain.ts on ink.ts (black ink + white sample_color body).
 *
 * Generated off the main thread by editor/workers/props.worker.ts; editor/workers/propsClient.ts
 * is the page-side wrapper (one lazy worker, memory cache, OPFS cache of the raw bytes).
 *
 * ============================================================================== WIRING (later)
 * Nothing outside props/ and the two worker files knows about these yet. To wire them in:
 *
 * 1. Catalogue rows. No DB rows: the client synthesises `EditorAssetInfo`s from PROP_DEFS x a
 *    fixed seed list (`def.seeds`, e.g. 8 variants each), merged into assets/catalog.ts after the
 *    server catalogue loads:
 *      id          `gen:${def.id}:${seed}` (stable; a placed object stores it - never reuse)
 *      source      'generated'  -> sourceKind 'generated' (types.ts SOURCE_RANK 3)
 *      kind        'stamp';  pack 'generated';  set def.id;  name `${def.name} ${i + 1}`
 *      category    def.category (the Plan/09 §4 names: rocks, nature, clutter, water / terrain)
 *      tags        ['style:' + def.style, ...def.sub.map((s) => 'sub:' + s), def.mode]
 *      width/height  PROP_SIZE; anchorX/anchorY from the generator (def.anchor is the same value,
 *                  usable before generating)
 *      defaultScale 1;  battlemap: raw pxPerSquare = def.pxPerSquare (ART2 footprint scaling:
 *                  defaultScale x project pxPerSquare / asset pxPerSquare)
 *      paintable / drawMode  painted: false / 'normal';  ink: true / 'sample_color' (the white
 *                  body takes the land colour, ink stays black and the recolour tints it - like
 *                  WD inked mountains)
 *      customColours 0;  mask null
 *      image       { kind: 'single', url: `gen:${id}` } - a pseudo URL objectTextures.ts must
 *                  route to propsClient.loadPropBitmap(def.id, seed) instead of fetch()
 *      thumbUrl    an object URL from a 128² downscale (or render the thumb from the bitmap)
 *    Ranking (priority.ts) needs nothing new: source 'generated' already ranks after community /
 *    custom / wonderdraft; ART1's style-first ranking picks up the `style:` tag.
 *    Palettes: a variant made with a theme palette is a different image, so its id must carry
 *    it (`gen:${def.id}:${seed}:${hash(palette)}`) - v1 should ship default palettes only and let
 *    the existing per-object tint / HSV recolour do the rest.
 * 2. Drop shadows. `def.shadow === false` (puddle, blood, cracks, leaf litter): the stamp tool
 *    should place these with `shadow: null` (document/objects.ts) on battlemaps, else the
 *    layer's DEFAULT_SHADOW silhouettes a puddle. Painted solids bake NO cast shadow on purpose
 *    (only self-shadow inside the prop), so the layer shadow (dx 6, dy 8 = bottom-right, matching
 *    the baked top-left light) is the only one - no double shadows.
 * 3. Textures. objectTextures.ts `loadObjectImage(url)`: if url starts with 'gen:', resolve via
 *    propsClient (ImageBitmap, premultiplyAlpha 'none' - same contract as fetched stamps) and
 *    let the existing LRU budget hold it. Context loss rebuilds from that bitmap like any stamp.
 *    Export (chunked render) uses the same ObjectRenderer, so nothing else changes.
 * 4. Cache. propsClient keeps a page-lifetime Map and an OPFS copy under
 *    `props/v${PROPS_VERSION}/<cacheKey>.rgba` (8-byte header w/h + raw RGBA). A version bump
 *    orphans the old folder (delete it on startup). Generation is ~5-60 ms per prop at 512² in
 *    the worker; first open of the browser tab generating 8 thumbnails per def is the main cost,
 *    so thumbnails should be generated lazily as the grid scrolls.
 * 5. Automation (editor/core/automation/): `prop.list` (PROP_DEFS meta) and
 *    `prop.place {id, seed, x, y}` = stamp.place with the synthesised asset id.
 * 6. Server: nothing. Exports already render stamps client-side; the library / send paths ship
 *    the rendered picture, so generated stamps need no backend files.
 */
import { generateBlood, generateBones, generateCracks, generateLeafLitter, generateMushrooms, generatePuddle } from './battlemap/ground';
import { generateRockCluster, generateRubble } from './battlemap/rocks';
import { generateAnchor, generateBarCounter, generateMarketStall, generateShipWheel } from './battlemap/furniture';
import { generateFern, generateShrub } from './battlemap/plants';
import { generateBush, generateTreeBroadleaf, generateTreeConifer, generateTreeDead, generateTreePalm } from './battlemap/vegetation';
import {
  generateInkCanyon,
  generateInkDunes,
  generateInkGlacier,
  generateInkJungle,
  generateInkMesa,
  generateInkSwamp,
  generateInkVolcano,
  INK_BASE,
} from './atlas/terrain';
import { generateInkPortal, generateInkStandingStones } from './atlas/landmarks';
import { generateInkReef, generateInkWhirlpool } from './atlas/sea';
import type { PropGenerator, PropImage, PropParams } from './types';

export type { PropImage, PropParams, PropPalette, PropGenerator } from './types';

/** Bump when any generator's output changes (cache keys + goldens). */
export const PROPS_VERSION = 3;
export const PROP_SIZE = 512;

export type PropStyle = 'generated-painted' | 'generated-ink';

export interface PropDef {
  id: string;
  name: string;
  mode: 'battlemap' | 'atlas';
  style: PropStyle;
  /** Plan/09 §4 category. */
  category: string;
  /** `sub:` facet tags (ART7). */
  sub: string[];
  generate: PropGenerator;
  /** The generator's anchor (fraction), known before generating. */
  anchor: [number, number];
  /** false = place without the battlemap drop shadow (flat decals). */
  shadow: boolean;
  /** Battlemap: image px per grid square at PROP_SIZE (ART2 footprint scaling). */
  pxPerSquare?: number;
  /** Variant seeds the catalogue offers. */
  seeds: number[];
  /** Wiring: catalogue `paintable` / drawMode. Omitted = the mode default (ink: true, drawn
   * 'sample_color' - the white body takes the land colour; painted: false). false on ink props
   * that sit on WATER (reef, whirlpool): they have no white body, only ink and a translucent
   * greyscale tint, and must be placed with drawMode 'normal'. */
  paintable?: boolean;
}

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const C: [number, number] = [0.5, 0.5];
const INK: [number, number] = [0.5, INK_BASE];

export const PROP_DEFS: readonly PropDef[] = [
  // battlemap, painted
  { id: 'rock-cluster', name: 'Boulders', mode: 'battlemap', style: 'generated-painted', category: 'rocks', sub: ['boulder', 'rock-cluster'], generate: generateRockCluster, anchor: C, shadow: true, pxPerSquare: 200, seeds: SEEDS },
  { id: 'rubble', name: 'Rubble pile', mode: 'battlemap', style: 'generated-painted', category: 'rocks', sub: ['rubble'], generate: generateRubble, anchor: C, shadow: true, pxPerSquare: 170, seeds: SEEDS },
  { id: 'cracks', name: 'Floor cracks', mode: 'battlemap', style: 'generated-painted', category: 'clutter', sub: ['debris', 'cracks'], generate: generateCracks, anchor: C, shadow: false, pxPerSquare: 170, seeds: SEEDS },
  { id: 'puddle', name: 'Puddle', mode: 'battlemap', style: 'generated-painted', category: 'water', sub: ['puddle'], generate: generatePuddle, anchor: C, shadow: false, pxPerSquare: 200, seeds: SEEDS },
  { id: 'blood', name: 'Blood', mode: 'battlemap', style: 'generated-painted', category: 'clutter', sub: ['blood'], generate: generateBlood, anchor: C, shadow: false, pxPerSquare: 256, seeds: SEEDS },
  { id: 'tree-broadleaf', name: 'Broadleaf tree', mode: 'battlemap', style: 'generated-painted', category: 'nature', sub: ['tree', 'canopy', 'broadleaf'], generate: generateTreeBroadleaf, anchor: C, shadow: true, pxPerSquare: 128, seeds: SEEDS },
  { id: 'tree-conifer', name: 'Conifer', mode: 'battlemap', style: 'generated-painted', category: 'nature', sub: ['tree', 'canopy', 'conifer', 'pine'], generate: generateTreeConifer, anchor: C, shadow: true, pxPerSquare: 128, seeds: SEEDS },
  { id: 'tree-dead', name: 'Dead tree', mode: 'battlemap', style: 'generated-painted', category: 'nature', sub: ['tree', 'dead'], generate: generateTreeDead, anchor: C, shadow: true, pxPerSquare: 128, seeds: SEEDS },
  { id: 'tree-palm', name: 'Palm tree', mode: 'battlemap', style: 'generated-painted', category: 'nature', sub: ['tree', 'canopy', 'palm'], generate: generateTreePalm, anchor: C, shadow: true, pxPerSquare: 128, seeds: SEEDS },
  { id: 'bush', name: 'Bush', mode: 'battlemap', style: 'generated-painted', category: 'nature', sub: ['bush'], generate: generateBush, anchor: C, shadow: true, pxPerSquare: 256, seeds: SEEDS },
  { id: 'leaf-litter', name: 'Leaf litter', mode: 'battlemap', style: 'generated-painted', category: 'nature', sub: ['leaves', 'litter'], generate: generateLeafLitter, anchor: C, shadow: false, pxPerSquare: 200, seeds: SEEDS },
  { id: 'mushrooms', name: 'Mushrooms', mode: 'battlemap', style: 'generated-painted', category: 'nature', sub: ['mushroom', 'fungus'], generate: generateMushrooms, anchor: C, shadow: true, pxPerSquare: 400, seeds: SEEDS },
  { id: 'bones', name: 'Bones', mode: 'battlemap', style: 'generated-painted', category: 'clutter', sub: ['bones', 'skull'], generate: generateBones, anchor: C, shadow: true, pxPerSquare: 256, seeds: SEEDS },
  { id: 'shrub', name: 'Leafy shrub', mode: 'battlemap', style: 'generated-painted', category: 'nature', sub: ['bush', 'shrub', 'leaves'], generate: generateShrub, anchor: C, shadow: true, pxPerSquare: 230, seeds: SEEDS },
  { id: 'fern', name: 'Fern', mode: 'battlemap', style: 'generated-painted', category: 'nature', sub: ['fern', 'bush', 'undergrowth'], generate: generateFern, anchor: C, shadow: true, pxPerSquare: 270, seeds: SEEDS },
  { id: 'ship-wheel', name: "Ship's wheel", mode: 'battlemap', style: 'generated-painted', category: 'props', sub: ['ship', 'wheel', 'helm'], generate: generateShipWheel, anchor: C, shadow: true, pxPerSquare: 390, seeds: SEEDS },
  { id: 'anchor', name: 'Anchor', mode: 'battlemap', style: 'generated-painted', category: 'props', sub: ['ship', 'anchor'], generate: generateAnchor, anchor: C, shadow: true, pxPerSquare: 180, seeds: SEEDS },
  { id: 'bar-counter', name: 'Bar counter', mode: 'battlemap', style: 'generated-painted', category: 'furniture', sub: ['counter', 'bar', 'tavern'], generate: generateBarCounter, anchor: C, shadow: true, pxPerSquare: 115, seeds: SEEDS },
  { id: 'market-stall', name: 'Market stall', mode: 'battlemap', style: 'generated-painted', category: 'structures', sub: ['stall', 'market', 'awning'], generate: generateMarketStall, anchor: C, shadow: true, pxPerSquare: 210, seeds: SEEDS },
  // atlas, ink
  { id: 'ink-volcano', name: 'Volcano', mode: 'atlas', style: 'generated-ink', category: 'terrain', sub: ['volcano', 'mountain'], generate: generateInkVolcano, anchor: INK, shadow: false, seeds: SEEDS },
  { id: 'ink-mesa', name: 'Mesa', mode: 'atlas', style: 'generated-ink', category: 'terrain', sub: ['mesa', 'butte', 'badlands'], generate: generateInkMesa, anchor: INK, shadow: false, seeds: SEEDS },
  { id: 'ink-canyon', name: 'Canyon segment', mode: 'atlas', style: 'generated-ink', category: 'terrain', sub: ['canyon', 'badlands'], generate: generateInkCanyon, anchor: [0.5, 0.5], shadow: false, seeds: SEEDS },
  { id: 'ink-glacier', name: 'Glacier', mode: 'atlas', style: 'generated-ink', category: 'terrain', sub: ['glacier', 'ice'], generate: generateInkGlacier, anchor: INK, shadow: false, seeds: SEEDS },
  { id: 'ink-dunes', name: 'Dunes', mode: 'atlas', style: 'generated-ink', category: 'terrain', sub: ['dunes', 'desert'], generate: generateInkDunes, anchor: INK, shadow: false, seeds: SEEDS },
  { id: 'ink-swamp', name: 'Swamp tufts', mode: 'atlas', style: 'generated-ink', category: 'terrain', sub: ['swamp', 'marsh'], generate: generateInkSwamp, anchor: [0.5, 0.78], shadow: false, seeds: SEEDS },
  { id: 'ink-jungle', name: 'Jungle canopy', mode: 'atlas', style: 'generated-ink', category: 'terrain', sub: ['jungle', 'forest'], generate: generateInkJungle, anchor: [0.5, 0.8], shadow: false, seeds: SEEDS },
  { id: 'ink-standing-stones', name: 'Standing stones', mode: 'atlas', style: 'generated-ink', category: 'symbols', sub: ['standing-stones', 'landmark'], generate: generateInkStandingStones, anchor: INK, shadow: false, seeds: SEEDS },
  { id: 'ink-portal', name: 'Portal arch', mode: 'atlas', style: 'generated-ink', category: 'symbols', sub: ['portal', 'landmark'], generate: generateInkPortal, anchor: INK, shadow: false, seeds: SEEDS },
  { id: 'ink-reef', name: 'Reef', mode: 'atlas', style: 'generated-ink', category: 'symbols', sub: ['reef', 'sea'], generate: generateInkReef, anchor: C, shadow: false, paintable: false, seeds: SEEDS },
  { id: 'ink-whirlpool', name: 'Whirlpool', mode: 'atlas', style: 'generated-ink', category: 'symbols', sub: ['whirlpool', 'sea'], generate: generateInkWhirlpool, anchor: C, shadow: false, paintable: false, seeds: SEEDS },
];

const BY_ID = new Map(PROP_DEFS.map((d) => [d.id, d]));

export function getPropDef(id: string): PropDef | undefined {
  return BY_ID.get(id);
}

export function generateProp(id: string, seed: number, params?: PropParams): PropImage {
  const def = BY_ID.get(id);
  if (!def) throw new Error(`No procedural prop "${id}"`);
  return def.generate(seed | 0, params);
}

/** Stable JSON (sorted keys) of the params, for cache keys. */
function stable(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .filter((k) => o[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
    .join(',')}}`;
}

/** Cache key for one (generator, seed, params) at the current PROPS_VERSION. */
export function propCacheKey(id: string, seed: number, params?: PropParams): string {
  const p = params && Object.keys(params).length > 0 ? stable(params) : '';
  let h = 2166136261;
  for (let i = 0; i < p.length; i++) h = Math.imul(h ^ p.charCodeAt(i), 16777619);
  return `${id}.${seed | 0}${p ? '.' + (h >>> 0).toString(16) : ''}`;
}
