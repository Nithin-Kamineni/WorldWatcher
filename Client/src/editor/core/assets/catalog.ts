/** The real stamp catalogue (Phase 4): an `AssetCatalog` over `/editor-assets`.
 *
 * - `ensure(ids)` batches every id asked for in the same tick into one `POST /editor-assets/batch`
 *   (chunks of 1000); an id the server doesn't know is remembered as missing and never re-asked
 *   (the renderer draws a placeholder).
 * - Plan/09 §5.6: the catalogue is too big to hold whole (~40k rows with the FA + ink imports), so
 *   the browser asks the server for one ranked, filtered PAGE at a time (`searchPage`: style /
 *   source / category / text, plus `facets` counts) and re-ranks inside each page by usefulness.
 *   Favourites and recently used stamps are pulled up front (`preload`); ids a document places
 *   still resolve on demand through `ensure`. `loadAll()` (everything) is kept for small callers
 *   and tests, but nothing on the editor's open path calls it.
 * - favourites / uploads / deletes / pack rescans go through here so every view sees the change
 *   (`subscribe`; `version` for useSyncExternalStore).
 *
 * No fetch in here: the HTTP side is injected (`EditorAssetsApi`, implemented by
 * api/resources/editorAssets.ts), so it runs in node tests with a fake. */
import type { AssetCatalog, EditorAssetInfo } from './types';
import { assetFacets, filterAssets, rankAssets, searchAssets, type AssetFilters, type AssetRankSignals, type FacetCount } from './priority';
import type { MapMode } from '../document/types';

export interface UploadOptions {
  name?: string;
  category?: string;
  /** Your PNG pack (Phase 7: a dropped folder's name); default 'custom'. */
  pack?: string;
  tags?: string[];
  anchorX?: number;
  anchorY?: number;
}

export interface PackRescanSummary {
  ok: boolean;
  root: string | null;
  inserted: number;
  updated: number;
  unchanged: number;
  pruned: number;
  problems: string[];
}

/** One server page query (Plan/09 §5.6): the browser's filters plus the ranking inputs. */
export interface AssetPageQuery extends AssetFilters {
  offset: number;
  limit: number;
  /** Source order (`mode=battlemap` puts art packs first). */
  mode?: MapMode;
  /** Ranking only: these styles first (the map's art style). */
  preferStyles?: readonly string[];
}

export interface AssetPage {
  items: EditorAssetInfo[];
  total: number;
}

/** Facet counts; each group is counted ignoring its own filter (faceted search). `sources` are
 * source KINDS. */
export interface AssetFacetSet {
  total: number;
  sources: FacetCount[];
  categories: FacetCount[];
  packs: FacetCount[];
  styles: FacetCount[];
  sets: FacetCount[];
  tags: FacetCount[];
}

export interface EditorAssetsApi {
  listAll(kind: string): Promise<EditorAssetInfo[]>;
  /** Plan/09 §5.6 server paging; without it the catalogue falls back to `listAll`. */
  page?(q: AssetPageQuery): Promise<AssetPage>;
  facets?(q: AssetFilters): Promise<AssetFacetSet>;
  byIds(ids: readonly string[]): Promise<EditorAssetInfo[]>;
  setFavorite(id: string, isFavorite: boolean): Promise<EditorAssetInfo>;
  upload(file: File, opts?: UploadOptions): Promise<EditorAssetInfo>;
  remove(id: string): Promise<void>;
  rescanPacks(): Promise<PackRescanSummary>;
}

/** What the browser and `asset.*` automation need beyond `AssetCatalog`. `StaticAssetCatalog`
 * satisfies the read half (`all`), which is how the automation tests run without HTTP. */
export interface SearchableAssetCatalog extends AssetCatalog {
  all(): EditorAssetInfo[];
  loadAll?(): Promise<void>;
  setFavorite?(id: string, isFavorite: boolean): Promise<EditorAssetInfo | undefined>;
  /** The usefulness signals ranking blends in (EditorPage wires the usage store). */
  rankSignals?(): AssetRankSignals;
  /** Plan/09 §5.6: one ranked page (from the server; rows land in the catalogue). */
  searchPage?(filters: AssetFilters, signals: AssetRankSignals, offset: number, limit: number): Promise<AssetPage>;
  facets?(filters: AssetFilters): Promise<AssetFacetSet>;
}

export function isSearchable(c: AssetCatalog | null | undefined): c is SearchableAssetCatalog {
  return !!c && typeof (c as Partial<SearchableAssetCatalog>).all === 'function';
}

/** One ranked page from any searchable catalogue: the server's paging when it has one, else the
 * local filter + rank over `all()` (StaticAssetCatalog, tests, automation fallbacks). */
export async function searchCatalog(c: SearchableAssetCatalog, filters: AssetFilters, signals: AssetRankSignals, offset: number, limit: number): Promise<AssetPage> {
  if (c.searchPage) return c.searchPage(filters, signals, offset, limit);
  await c.loadAll?.();
  const ranked = searchAssets(c.all(), filters, signals);
  return { items: ranked.slice(offset, offset + limit), total: ranked.length };
}

/** Facet counts from any searchable catalogue (the server's, else counted locally with the same
 * "ignore your own group" rule). */
export async function catalogFacets(c: SearchableAssetCatalog, filters: AssetFilters): Promise<AssetFacetSet> {
  if (c.facets) return c.facets(filters);
  await c.loadAll?.();
  return localFacets(c.all(), filters);
}

export function localFacets(rows: readonly EditorAssetInfo[], f: AssetFilters): AssetFacetSet {
  const without = (patch: Partial<AssetFilters>) => filterAssets(rows, { ...f, ...patch, ids: undefined });
  return {
    total: filterAssets(rows, { ...f, ids: undefined }).length,
    sources: assetFacets(without({ sources: undefined }), 'sourceKind'),
    categories: assetFacets(without({ categories: undefined }), 'category'),
    packs: assetFacets(without({ packs: undefined }), 'pack'),
    styles: assetFacets(without({ styles: undefined }), 'style'),
    sets: assetFacets(without({ sets: undefined }), 'set').slice(0, 200),
    tags: assetFacets(without({ tags: undefined }), 'tags')
      .filter((t) => !t.value.startsWith('style:') && !t.value.startsWith('content:'))
      .slice(0, 80),
  };
}

const BATCH = 1000;
const PAGE_CACHE = 64;

export class ApiAssetCatalog implements SearchableAssetCatalog {
  private readonly byId = new Map<string, EditorAssetInfo>();
  private readonly missing = new Set<string>();
  private readonly subs = new Set<() => void>();
  private queue = new Set<string>();
  private flushing: Promise<void> | null = null;
  private loadPromise: Promise<void> | null = null;
  /** Recent server pages / facets by query key (cleared by any write). */
  private readonly pages = new Map<string, Promise<{ ids: string[]; total: number }>>();
  private readonly facetCache = new Map<string, Promise<AssetFacetSet>>();
  /** Bumped on every change. */
  version = 0;
  /** True once `loadAll` has the whole catalogue. */
  loaded = false;
  loadError: string | null = null;
  /** Usage signals for ranking; EditorPage points this at useEditorAssetUsageStore. */
  rankSignals: () => AssetRankSignals = () => ({});

  private readonly api: EditorAssetsApi;
  private readonly kind: string;

  constructor(api: EditorAssetsApi, kind = 'stamp') {
    this.api = api;
    this.kind = kind;
  }

  /** True when the server pages (the browser then never loads the whole catalogue). */
  get paged(): boolean {
    return !!this.api.page;
  }

  get(id: string): EditorAssetInfo | undefined {
    return this.byId.get(id);
  }

  /** The rows known so far (everything only after `loadAll`). */
  all(): EditorAssetInfo[] {
    return [...this.byId.values()];
  }

  isMissing(id: string): boolean {
    return this.missing.has(id);
  }

  ensure(ids: readonly string[]): Promise<void> {
    for (const id of ids) if (id && !this.byId.has(id) && !this.missing.has(id)) this.queue.add(id);
    if (!this.queue.size) return this.flushing ?? Promise.resolve();
    if (!this.flushing) {
      // One microtask so every ensure() of this tick lands in the same request.
      this.flushing = Promise.resolve().then(() => this.flush());
    }
    return this.flushing;
  }

  private async flush(): Promise<void> {
    try {
      while (this.queue.size) {
        const ids = [...this.queue];
        this.queue = new Set();
        for (let i = 0; i < ids.length; i += BATCH) {
          const chunk = ids.slice(i, i + BATCH);
          let rows: EditorAssetInfo[] = [];
          try {
            rows = await this.api.byIds(chunk);
          } catch (e) {
            // Offline / server down: leave them unknown (not missing) so a later ensure retries.
            console.error('Failed to load editor assets', e);
            continue;
          }
          const got = new Set(rows.map((r) => r.id));
          for (const id of chunk) if (!got.has(id)) this.missing.add(id);
          this.put(rows);
        }
      }
    } finally {
      this.flushing = null;
    }
  }

  loadAll(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.api.listAll(this.kind).then(
        (rows) => {
          this.loaded = true;
          this.loadError = null;
          this.put(rows, true);
        },
        (e: unknown) => {
          this.loadPromise = null;
          this.loadError = e instanceof Error ? e.message : String(e);
          this.changed();
        },
      );
    }
    return this.loadPromise;
  }

  /** Plan/09 §5.6: one ranked page. Server order (style, source for the mode, relevance,
   * favourites), re-ranked inside the page by usefulness; rows join the catalogue so `get` works. */
  async searchPage(filters: AssetFilters, signals: AssetRankSignals, offset: number, limit: number): Promise<AssetPage> {
    // Recent / an id list: resolve those ids and rank locally (server pages don't take ids).
    if (filters.ids) {
      await this.ensure(filters.ids);
      const rows = filters.ids.map((id) => this.byId.get(id)).filter((a): a is EditorAssetInfo => !!a);
      const ranked = searchAssets(rows, { ...filters, ids: undefined }, signals);
      return { items: ranked.slice(offset, offset + limit), total: ranked.length };
    }
    if (!this.api.page) {
      await this.loadAll();
      const ranked = searchAssets(this.all(), filters, signals);
      return { items: ranked.slice(offset, offset + limit), total: ranked.length };
    }
    const q: AssetPageQuery = { ...filters, kind: filters.kind ?? this.kind, offset, limit, mode: signals.mode, preferStyles: signals.styles };
    const key = JSON.stringify(q);
    let hit = this.pages.get(key);
    if (!hit) {
      hit = this.api.page(q).then(
        (res) => {
          this.loadError = null;
          this.put(res.items);
          return { ids: res.items.map((r) => r.id), total: res.total };
        },
        (e: unknown) => {
          this.pages.delete(key);
          this.loadError = e instanceof Error ? e.message : String(e);
          throw e;
        },
      );
      this.remember(this.pages, key, hit);
    }
    const { ids, total } = await hit;
    const rows = ids.map((id) => this.byId.get(id)).filter((a): a is EditorAssetInfo => !!a);
    return { items: rankAssets(rows, filters.query ?? '', signals), total };
  }

  async facets(filters: AssetFilters): Promise<AssetFacetSet> {
    if (!this.api.facets) {
      await this.loadAll();
      return localFacets(this.all(), filters);
    }
    const q: AssetFilters = { ...filters, kind: filters.kind ?? this.kind, ids: undefined };
    const key = JSON.stringify(q);
    let hit = this.facetCache.get(key);
    if (!hit) {
      hit = this.api.facets(q);
      hit.catch(() => this.facetCache.delete(key));
      this.remember(this.facetCache, key, hit);
    }
    return hit;
  }

  /** Favourites and the recently used ids, so the Favourites / Recent views and the palette open
   * instantly (Plan/09 §5.6). Idle work: failures are ignored. */
  async preload(recent: readonly string[]): Promise<void> {
    try {
      await Promise.all([this.ensure(recent), this.searchPage({ favoritesOnly: true }, {}, 0, 500)]);
    } catch {
      /* offline: the browser shows its own error when opened */
    }
  }

  /** Ranked rows: the first `limit` of a search (the whole catalogue when it isn't paged). */
  async search(filters: AssetFilters, signals?: AssetRankSignals, limit = 5000): Promise<EditorAssetInfo[]> {
    return (await this.searchPage(filters, signals ?? this.rankSignals(), 0, limit)).items;
  }

  async setFavorite(id: string, isFavorite: boolean): Promise<EditorAssetInfo | undefined> {
    const before = this.byId.get(id);
    this.invalidatePages();
    if (before) this.put([{ ...before, isFavorite }]); // optimistic
    try {
      const row = await this.api.setFavorite(id, isFavorite);
      this.put([row]);
      return row;
    } catch (e) {
      if (before) this.put([before]);
      throw e;
    }
  }

  async upload(file: File, opts?: UploadOptions): Promise<EditorAssetInfo> {
    const row = await this.api.upload(file, opts);
    this.invalidatePages();
    this.missing.delete(row.id);
    this.put([row]);
    return row;
  }

  async remove(id: string): Promise<void> {
    await this.api.remove(id);
    this.invalidatePages();
    this.byId.delete(id);
    this.missing.add(id);
    this.changed();
  }

  /** Re-import community packs, then reload (the whole catalogue only when it isn't paged). */
  async rescanPacks(): Promise<PackRescanSummary> {
    const res = await this.api.rescanPacks();
    this.invalidatePages();
    this.loadPromise = null;
    this.loaded = false;
    this.missing.clear();
    if (this.api.page) this.changed();
    else await this.loadAll();
    return res;
  }

  subscribe(cb: () => void): () => void {
    this.subs.add(cb);
    return () => this.subs.delete(cb);
  }

  private remember<V>(m: Map<string, V>, key: string, v: V): void {
    m.set(key, v);
    if (m.size > PAGE_CACHE) m.delete(m.keys().next().value as string);
  }

  /** Any write (favourite, upload, delete, rescan) can change every cached page. */
  private invalidatePages(): void {
    this.pages.clear();
    this.facetCache.clear();
  }

  private put(rows: readonly EditorAssetInfo[], replaceKind = false): void {
    if (replaceKind) {
      // A full reload: drop rows of this kind that are gone (a pruned pack, a deleted upload).
      const keep = new Set(rows.map((r) => r.id));
      for (const [id, r] of this.byId) if (r.kind === this.kind && !keep.has(id)) this.byId.delete(id);
    }
    for (const r of rows) this.byId.set(r.id, r);
    this.changed();
  }

  private changed(): void {
    this.version++;
    for (const s of this.subs) s();
  }
}

/** Every asset id a document places (to `ensure` on open). */
export function docAssetIds(doc: { objects?: Record<string, ReadonlyArray<{ asset: string }>> }): string[] {
  const ids = new Set<string>();
  for (const list of Object.values(doc.objects ?? {})) for (const o of list) if (o.asset) ids.add(o.asset);
  return [...ids];
}

/** The compass-rose stamps (cartography tool, `overlay.styles`): a server search, so it works on
 * a paged catalogue without loading everything. */
export async function compassAssets(c: SearchableAssetCatalog): Promise<EditorAssetInfo[]> {
  const page = await searchCatalog(c, { kind: 'stamp', query: 'compass' }, {}, 0, 500);
  return page.items.filter((a) => /compass/i.test(a.set ?? '') || /compass/i.test(a.name)).sort((a, b) => a.name.localeCompare(b.name));
}
