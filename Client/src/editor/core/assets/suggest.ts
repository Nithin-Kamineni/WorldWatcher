/** "Suggested for this map" (Plan/09 §5.5, ART7): what a map IS (`doc.mapTags`, the map-library
 * tag vocabulary - `site:dungeon`, `env:forest`, ...) -> the things a DM reaches for when dressing
 * one, as weighted search terms. The asset browser shows the top terms as a chip strip; clicking
 * one searches for it (a text search works across every source and style, unlike a `sub:` tag).
 *
 * Also the saved filter sets ("palettes") the browser keeps per mode.
 *
 * Pure; `suggest.test.ts`. */
import type { MapMode } from '../document/types';

export interface MapKind {
  /** A map-library tag (utils/mapTags.ts vocabulary). */
  tag: string;
  label: string;
  mode: MapMode;
  /** Search terms, most useful first, with weights. */
  terms: Array<[term: string, weight: number]>;
}

export const MAP_KINDS: readonly MapKind[] = [
  // battlemap
  { tag: 'site:dungeon', label: 'Dungeon', mode: 'battlemap', terms: [['door', 5], ['torch', 5], ['rubble', 4], ['bones', 4], ['chest', 4], ['pillar', 3], ['statue', 3], ['brazier', 3], ['web', 3], ['skull', 2], ['chain', 2], ['barrel', 2], ['crate', 2], ['trapdoor', 2], ['altar', 2], ['puddle', 2]] },
  { tag: 'site:tavern', label: 'Tavern', mode: 'battlemap', terms: [['table', 6], ['chair', 6], ['stool', 5], ['bench', 4], ['barrel', 5], ['keg', 4], ['mug', 4], ['bottle', 3], ['counter', 4], ['fireplace', 4], ['candle', 3], ['plate', 3], ['bed', 2], ['rug', 3], ['chandelier', 2], ['crate', 2]] },
  { tag: 'env:forest', label: 'Forest', mode: 'battlemap', terms: [['tree', 6], ['bush', 5], ['log', 4], ['stump', 4], ['rock', 4], ['fern', 3], ['flower', 3], ['mushroom', 3], ['leaves', 3], ['grass', 3], ['boulder', 2], ['campfire', 2], ['tent', 2]] },
  { tag: 'site:ship', label: 'Ship deck', mode: 'battlemap', terms: [['mast', 6], ['cannon', 5], ['rope', 5], ['crate', 4], ['barrel', 4], ['anchor', 4], ['sail', 3], ['wheel', 3], ['net', 3], ['hammock', 2], ['lantern', 2], ['plank', 2]] },
  { tag: 'env:cave', label: 'Cave', mode: 'battlemap', terms: [['stalagmite', 6], ['rock', 5], ['crystal', 4], ['rubble', 4], ['mushroom', 4], ['puddle', 3], ['bones', 3], ['boulder', 3], ['web', 2], ['campfire', 2]] },
  { tag: 'site:town', label: 'Town / market', mode: 'battlemap', terms: [['stall', 6], ['cart', 5], ['crate', 4], ['barrel', 4], ['sign', 4], ['fence', 3], ['hay', 3], ['well', 3], ['trough', 2], ['wagon', 2], ['lamp', 2], ['basket', 2]] },
  { tag: 'site:temple', label: 'Temple', mode: 'battlemap', terms: [['altar', 6], ['statue', 5], ['candle', 5], ['pillar', 4], ['pew', 4], ['brazier', 3], ['banner', 3], ['rug', 2], ['font', 2], ['book', 2]] },
  { tag: 'site:camp', label: 'Camp', mode: 'battlemap', terms: [['tent', 6], ['campfire', 6], ['bedroll', 4], ['log', 4], ['crate', 3], ['barrel', 3], ['pot', 3], ['rack', 2], ['cart', 2]] },
  { tag: 'env:swamp', label: 'Swamp', mode: 'battlemap', terms: [['reed', 5], ['puddle', 5], ['lily', 4], ['log', 4], ['tree', 3], ['mushroom', 3], ['vine', 3], ['bones', 2]] },
  { tag: 'site:dock', label: 'Docks / coast', mode: 'battlemap', terms: [['dock', 6], ['rowboat', 5], ['crate', 4], ['barrel', 4], ['rope', 4], ['net', 3], ['anchor', 3], ['rock', 2], ['shell', 2]] },
  { tag: 'site:crypt', label: 'Crypt', mode: 'battlemap', terms: [['coffin', 6], ['sarcophagus', 5], ['bones', 5], ['skull', 4], ['candle', 4], ['urn', 3], ['statue', 3], ['web', 3], ['rubble', 2]] },
  { tag: 'site:library', label: 'Library / study', mode: 'battlemap', terms: [['bookcase', 6], ['book', 5], ['desk', 5], ['scroll', 4], ['candle', 4], ['chair', 3], ['globe', 2], ['rug', 2]] },
  { tag: 'site:lab', label: 'Alchemy lab', mode: 'battlemap', terms: [['cauldron', 6], ['potion', 5], ['bottle', 4], ['workbench', 4], ['book', 3], ['candle', 3], ['shelf', 3], ['circle', 2]] },
  // atlas
  { tag: 'env:kingdom', label: 'Kingdom / heartland', mode: 'atlas', terms: [['city', 6], ['town', 6], ['village', 5], ['castle', 5], ['hill', 4], ['forest', 4], ['tree', 4], ['mountain', 3], ['bridge', 3], ['mill', 2], ['monastery', 2], ['ruins', 2]] },
  { tag: 'env:coast', label: 'Coast / islands', mode: 'atlas', terms: [['port', 6], ['ship', 5], ['lighthouse', 5], ['reef', 4], ['whirlpool', 3], ['town', 3], ['sea monster', 3], ['rock', 2]] },
  { tag: 'env:mountain', label: 'Mountains', mode: 'atlas', terms: [['mountain', 6], ['hill', 5], ['volcano', 4], ['glacier', 3], ['mine', 4], ['castle', 3], ['pass', 2], ['cave', 2]] },
  { tag: 'env:desert', label: 'Desert', mode: 'atlas', terms: [['dunes', 6], ['mesa', 5], ['canyon', 4], ['oasis', 4], ['palm', 3], ['ruins', 3], ['town', 2]] },
  { tag: 'env:arctic', label: 'Arctic', mode: 'atlas', terms: [['glacier', 6], ['mountain', 5], ['pine', 4], ['hill', 3], ['camp', 2]] },
  { tag: 'env:jungle', label: 'Jungle', mode: 'atlas', terms: [['jungle', 6], ['palm', 5], ['swamp', 4], ['temple', 4], ['ruins', 3], ['river', 2]] },
  { tag: 'env:wilderness', label: 'Wilderness', mode: 'atlas', terms: [['forest', 6], ['tree', 5], ['hill', 5], ['mountain', 4], ['swamp', 3], ['standing stones', 3], ['ruins', 3], ['camp', 2], ['cave', 2], ['battle', 2]] },
];

const BY_TAG = new Map(MAP_KINDS.map((k) => [k.tag, k]));

export function mapKinds(mode: MapMode): MapKind[] {
  return MAP_KINDS.filter((k) => k.mode === mode);
}

/** The map's kinds: its own `mapTags` that we know, for its mode. */
export function mapKindsOf(doc: { mode: MapMode; mapTags?: readonly string[] | null }): MapKind[] {
  return (doc.mapTags ?? []).map((t) => BY_TAG.get(t)).filter((k): k is MapKind => !!k && k.mode === doc.mode);
}

/** Search terms for the map, summed over its kinds, highest weight first (ties in first-seen
 * order), at most `limit`. An untagged atlas map suggests the heartland set. */
export function suggestedTerms(doc: { mode: MapMode; mapTags?: readonly string[] | null }, limit = 10): string[] {
  let kinds = mapKindsOf(doc);
  if (!kinds.length && doc.mode === 'atlas') kinds = [BY_TAG.get('env:kingdom')!];
  const score = new Map<string, number>();
  for (const k of kinds) for (const [term, w] of k.terms) score.set(term, (score.get(term) ?? 0) + w);
  return [...score]
    .map(([term, s], i) => ({ term, s, i }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.term);
}

// ------------------------------------------------------------------------------ saved filter sets

/** A named browser filter (styles + facet filters + query), saved per mode. */
export interface SavedAssetFilter {
  id: string;
  name: string;
  mode: MapMode;
  /** null = the map's own style when applied. */
  styles: string[] | null;
  filters: { source: string[]; category: string[]; pack: string[]; set: string[]; tag: string[] };
  query: string;
}

const FILTER_KEYS = ['source', 'category', 'pack', 'set', 'tag'] as const;

/** A persisted record back into a SavedAssetFilter (bad entries -> null; stores tolerate old data). */
export function normalizeSavedFilter(raw: unknown): SavedAssetFilter | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.name !== 'string' || !r.name.trim()) return null;
  if (r.mode !== 'atlas' && r.mode !== 'battlemap') return null;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []);
  const f = (r.filters && typeof r.filters === 'object' ? r.filters : {}) as Record<string, unknown>;
  return {
    id: r.id,
    name: r.name.trim().slice(0, 60),
    mode: r.mode,
    styles: r.styles === null || r.styles === undefined ? null : strs(r.styles),
    filters: Object.fromEntries(FILTER_KEYS.map((k) => [k, strs(f[k])])) as SavedAssetFilter['filters'],
    query: typeof r.query === 'string' ? r.query.slice(0, 200) : '',
  };
}
