/** Asset browser ranking (Plan/05 §4.3, R2): per category, source priority first - community
 * Wonderdraft packs, then the user's own uploads, then the built-in Wonderdraft art, then
 * generated, then the asset bank's game-icons (`bank:*`, Phase 8) (see rankAssets) - and within a source, relevance blended with recorded usefulness, exactly like the Play page's
 * Items sub-windows (`rankByUsefulness` / `usageScore` in tableSearch.ts, reused, not copied).
 * Favourites count as pins there (+8), so a favourite rises without beating a direct name hit.
 *
 * Pure; no React, no Pixi, no fetch. Pinned by editorAssetPriority.test.ts. */
import { normalizeSearchText, queryTokens, rankByUsefulness, tokenMatchesFuzzy, type UsefulnessSignals } from '../../../components/dm/randomTables/tableSearch';
import { SOURCE_RANK, type AssetSourceKind, type EditorAssetInfo } from './types';
import type { MapMode } from '../document/types';
import { assetStyle, styleRank } from './styles';

export interface AssetFilters {
  /** Free text: every token must match name / set / category / pack / tags (fuzzy fallback). */
  query?: string;
  kind?: string | null;
  categories?: readonly string[];
  packs?: readonly string[];
  sets?: readonly string[];
  /** All of these tags (AND). */
  tags?: readonly string[];
  /** Source kinds ('community' | 'custom' | 'wonderdraft' | 'generated' | 'bank' | 'artpack' |
   * 'symbols') or raw sources. */
  sources?: readonly string[];
  /** Plan/09 ART1: any of these art style ids. */
  styles?: readonly string[];
  /** Show rows tagged `content:gore` (hidden unless asked for, or a tag filter names it). */
  includeHidden?: boolean;
  favoritesOnly?: boolean;
  /** Only these ids (the "Recent" view). */
  ids?: readonly string[];
}

export interface AssetRankSignals {
  usage?: UsefulnessSignals['usage'];
  now?: number;
  /** The open map's mode: a battlemap ranks generated art before the built-in (overland)
   * Wonderdraft set (`BATTLEMAP_SOURCE_RANK`). Default atlas. */
  mode?: MapMode;
  /** Plan/09 ART1: the map's art styles - per category, a style match ranks before source. */
  styles?: readonly string[];
}

/** Battlemap order (Plan/05 §4.3, decision Q2): community WD packs -> your own PNG packs ->
 * generated, falling through per category; the built-in Wonderdraft art is overland art, so it
 * comes after those, and the asset bank's icons last as always. */
export const BATTLEMAP_SOURCE_RANK: Record<AssetSourceKind, number> = { artpack: 0, community: 1, custom: 2, generated: 3, symbols: 4, wonderdraft: 5, bank: 6 };

/** Tags whose rows the browser hides unless asked (Plan/09 ART curation: FA's horror biome). */
export const HIDDEN_CONTENT_TAGS: readonly string[] = ['content:gore'];

export function sourceRankFor(mode: MapMode | undefined): Record<AssetSourceKind, number> {
  return mode === 'battlemap' ? BATTLEMAP_SOURCE_RANK : SOURCE_RANK;
}

export function assetSearchText(a: EditorAssetInfo): string {
  return normalizeSearchText([a.name, a.name.replace(/[_-]+/g, ' '), a.set ?? '', a.category ?? '', a.pack ?? '', a.tags.join(' '), a.sourceKind].join(' \u0000 '));
}

/** Rows passing every structural filter (not the text query). */
export function filterAssets(rows: readonly EditorAssetInfo[], f: AssetFilters): EditorAssetInfo[] {
  const ids = f.ids ? new Set(f.ids) : null;
  return rows.filter((a) => {
    if (f.kind && a.kind !== f.kind) return false;
    if (f.categories?.length && !f.categories.includes(a.category ?? '')) return false;
    if (f.packs?.length && !f.packs.includes(a.pack ?? '')) return false;
    if (f.sets?.length && !f.sets.includes(a.set ?? '')) return false;
    if (f.tags?.length && !f.tags.every((t) => a.tags.includes(t))) return false;
    if (f.sources?.length && !f.sources.includes(a.sourceKind) && !f.sources.includes(a.source)) return false;
    // An unstyled row (your uploads) is never hidden by a style filter - only another style is.
    if (f.styles?.length) {
      const st = assetStyle(a);
      if (st && !f.styles.includes(st)) return false;
    }
    if (!f.includeHidden && a.tags.some((t) => HIDDEN_CONTENT_TAGS.includes(t) && !f.tags?.includes(t))) return false;
    if (f.favoritesOnly && !a.isFavorite) return false;
    if (ids && !ids.has(a.id)) return false;
    return true;
  });
}

/** Text match: strict substring on every token first; only if nothing matches, a fuzzy pass. */
export function matchQuery(rows: readonly EditorAssetInfo[], query: string, text: (a: EditorAssetInfo) => string = assetSearchText): EditorAssetInfo[] {
  // The haystack holds the name raw and with _ / - as spaces, so "tree_cedar" and "tree cedar" both hit.
  const tokens = queryTokens(query);
  if (!tokens.length) return [...rows];
  const strict = rows.filter((a) => tokens.every((t) => text(a).includes(t)));
  if (strict.length) return strict;
  return rows.filter((a) => tokens.every((t) => tokenMatchesFuzzy(t, text(a))));
}

/** Per-category fallback (Plan/05 §4.3, the user's call 2026-11-28): relevance + usefulness
 * (favourites as pins) decides which CATEGORY comes first - the category of the best hit leads -
 * and inside each category the sources fall through in priority order (community, then custom,
 * then Wonderdraft, then generated), each source in relevance order. So a community stamp that
 * only matches on a tag no longer outranks an exact name hit in another category, but within
 * "trees" a community pack's trees still come before the built-in ones. */
export function rankAssets(rows: readonly EditorAssetInfo[], query: string, signals: AssetRankSignals = {}): EditorAssetInfo[] {
  // Phase 8: the asset bank's ~4,000 generic icons come after every other source - even after a
  // category of their own whose best hit is closer - unless the user made one a favourite.
  const tail = rows.filter((a) => a.sourceKind === 'bank' && !a.isFavorite);
  if (tail.length && tail.length < rows.length) {
    const head = rows.filter((a) => a.sourceKind !== 'bank' || a.isFavorite);
    return [...rankByCategory(head, query, signals), ...rankByCategory(tail, query, signals)];
  }
  return rankByCategory(rows, query, signals);
}

function rankByCategory(rows: readonly EditorAssetInfo[], query: string, signals: AssetRankSignals): EditorAssetInfo[] {
  const pinnedIds = rows.filter((a) => a.isFavorite).map((a) => a.id);
  const byRelevance = rankByUsefulness([...rows], query.replace(/[_-]+/g, ' '), { usage: signals.usage, pinnedIds, now: signals.now });
  const categories = new Map<string, EditorAssetInfo[]>();
  for (const a of byRelevance) {
    const key = a.category ?? '';
    const list = categories.get(key);
    if (list) list.push(a);
    else categories.set(key, [a]);
  }
  const out: EditorAssetInfo[] = [];
  const rank = sourceRankFor(signals.mode);
  for (const list of categories.values()) {
    // Stable sort: keeps relevance order within each source.
    // Plan/09 ART1: the map's style first, then source priority.
    out.push(
      ...list
        .map((a, i) => ({ a, i, st: styleRank(a, signals.styles) }))
        .sort((x, y) => x.st - y.st || (rank[x.a.sourceKind] ?? 9) - (rank[y.a.sourceKind] ?? 9) || x.i - y.i)
        .map((x) => x.a),
    );
  }
  return out;
}

/** Filter + match + rank: what the browser grid and `asset.search` show. */
export function searchAssets(rows: readonly EditorAssetInfo[], filters: AssetFilters, signals: AssetRankSignals = {}): EditorAssetInfo[] {
  const query = filters.query ?? '';
  return rankAssets(matchQuery(filterAssets(rows, filters), query), query, signals);
}

export interface FacetCount {
  value: string;
  count: number;
}

/** Counts for the filter chips, most common first (ties alphabetical). */
export function assetFacets(rows: readonly EditorAssetInfo[], key: 'category' | 'pack' | 'set' | 'sourceKind' | 'tags' | 'style'): FacetCount[] {
  const counts = new Map<string, number>();
  for (const a of rows) {
    const vals = key === 'tags' ? a.tags : key === 'style' ? [assetStyle(a)] : [a[key]];
    for (const v of vals) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}
