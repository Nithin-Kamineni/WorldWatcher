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
 * - Client-side rows (`extras`: the procedural props, generatedProps.ts) have no DB row: they are
 *   known from the start, and every page lists the ones matching its filters FIRST (they are few,
 *   and they fill the gaps the imported art leaves), the server's rows after them.
 * - favourites / uploads / deletes / pack rescans go through here so every view sees the change
 *   (`subscribe`; `version` for useSyncExternalStore).
 *
 * No fetch in here: the HTTP side is injected (`EditorAssetsApi`, implemented by
 * api/resources/editorAssets.ts), so it runs in node tests with a fake. */
import type { AssetCatalog, EditorAssetInfo } from './types';
import { assetFacets, filterAssets, rankAssets, searchAssets, type AssetFilters, type AssetRankSignals, type FacetCount } from './priority';
import type { MapMode } from '../document/types';
import { styleRank } from './styles';

export interface UploadOptions {
  name?: string;
  category?: string;
  /** Your PNG pack (Phase 7: a dropped folder's name); default 'custom'. */
  pack?: string;
  tags?: string[];
  anchorX?: number;
  anchorY?: number;
}

/** Plan/11 UI5: what the Mine tab may change on one of your uploads. */
export interface AssetUpdate {
  name?: string;
  category?: string;
  anchorX?: number;
  anchorY?: number;
  tags?: string[];
}

/** DELETE answer: 'soft' = a map, snapshot or template still uses it, so the row is kept (maps keep
 * drawing it) but it is gone from the browser; 'hard' = row, image and file are gone. */
export interface AssetRemoveResult {
  id: string;
  mode: 'hard' | 'soft';
  usedBy: number;
}

/** A .zip pack unpacked server-side (same category guess as a folder upload, packUpload.ts). */
export interface PackUploadSummary {
  pack: string;
  items: EditorAssetInfo[];
  skipped: string[];
  failed: Array<{ path: string; detail: string }>;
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
  /** Resolves to the server's answer (older fakes resolve to nothing = hard). */
  remove(id: string): Promise<AssetRemoveResult | void>;
  rescanPacks(): Promise<PackRescanSummary>;
  /** Plan/11 UI5: rename / re-anchor / re-categorise one of your uploads. */
  update?(id: string, patch: AssetUpdate): Promise<EditorAssetInfo>;
  /** Plan/11 UI5: upload a .zip pack. */
  uploadPack?(file: File, opts?: { pack?: string }): Promise<PackUploadSummary>;
}

/** What the browser and `asset.*` automation need beyond `AssetCatalog`. `StaticAssetCatalog`
 * satisfies the read half (`all`), which is how the automation tests run without HTTP. */
export interface SearchableAssetCatalog extends AssetCatalog {
  all(): EditorAssetInfo[];
  loadAll?(): Promise<void>;
  setFavorite?(id: string, isFavorite: boolean): Promise<EditorAssetInfo | undefined>;
  /** Plan/11 UI5: edits to your own uploads (the Mine tab, `asset.rename` & co). */
  update?(id: string, patch: AssetUpdate): Promise<EditorAssetInfo>;
  remove?(id: string): Promise<AssetRemoveResult>;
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

/** Sum two facet sets (server + client-side rows), re-sorted by count. */
export function mergeFacets(a: AssetFacetSet, b: AssetFacetSet): AssetFacetSet {
  const merge = (x: FacetCount[], y: FacetCount[], cap?: number) => {
    const m = new Map<string, number>();
    for (const f of [...x, ...y]) m.set(f.value, (m.get(f.value) ?? 0) + f.count);
    const out = [...m].map(([value, count]) => ({ value, count })).sort((p, q) => q.count - p.count || p.value.localeCompare(q.value));
    return cap ? out.slice(0, cap) : out;
  };
  return {
    total: a.total + b.total,
    sources: merge(a.sources, b.sources),
    categories: merge(a.categories, b.categories),
    packs: merge(a.packs, b.packs),
    styles: merge(a.styles, b.styles),
    sets: merge(a.sets, b.sets, 200),
    tags: merge(a.tags, b.tags, 80),
  };
}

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

  /** Client-side rows merged into every search (the procedural props). */
  private readonly extras: EditorAssetInfo[];

  constructor(api: EditorAssetsApi, kind = 'stamp', extras: readonly EditorAssetInfo[] = []) {
    this.api = api;
    this.kind = kind;
    this.extras = extras.filter((r) => r.kind === kind);
    for (const r of this.extras) this.byId.set(r.id, r);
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
    for (const id of ids) {
      if (!id || this.byId.has(id) || this.missing.has(id)) continue;
      // A client-side id we don't have (a prop removed from PROP_DEFS): never ask the server.
      if (id.startsWith('gen:')) this.missing.add(id);
      else this.queue.add(id);
    }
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
    // The client-side rows matching this search come first, then the server's (offsets shift).
    let local = this.extras.length && (!filters.kind || filters.kind === this.kind) ? searchAssets(this.extras, filters, signals) : [];
    // They lead the page, so they must really be what was asked for (ART8 dress-test: a fuzzy
    // "counter" -> Blood, painted trees ahead of every ink tree on an atlas): with no explicit style
    // filter only the map's styles, and with a query only whole-word hits on the name or a sub: tag.
    if (!filters.styles?.length && signals.styles?.length) local = local.filter((a) => styleRank(a, signals.styles) === 0);
    if (filters.query?.trim()) local = local.filter((a) => wholeWordHit(a, filters.query!));
    // Plain browsing (no search, no category / set / tag): one variant per prop, so ~100 generated
    // variants don't push the imported art off the first screen.
    if (!filters.query?.trim() && !filters.categories?.length && !filters.sets?.length && !filters.tags?.length) {
      const seen = new Set<string>();
      local = local.filter((a) => !seen.has(a.set ?? a.id) && !!seen.add(a.set ?? a.id));
    }
    const head = local.slice(offset, offset + limit);
    const sOffset = Math.max(0, offset - local.length);
    const sLimit = Math.max(1, limit - head.length); // >= 1: the page still reports the server total
    const server = await this.serverPage(filters, signals, sOffset, sLimit);
    return { items: [...head, ...(head.length < limit ? server.items : [])].slice(0, limit), total: local.length + server.total };
  }

  private async serverPage(filters: AssetFilters, signals: AssetRankSignals, offset: number, limit: number): Promise<AssetPage> {
    if (!this.api.page) return { items: [], total: 0 };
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
      const extras = this.extras.length && q.kind === this.kind ? localFacets(this.extras, q) : null;
      hit = this.api.facets(q).then((f) => (extras ? mergeFacets(f, extras) : f));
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

  /** Plan/11 UI5: rename / re-anchor / re-categorise an upload; every view sees the new row. */
  async update(id: string, patch: AssetUpdate): Promise<EditorAssetInfo> {
    if (!this.api.update) throw new Error('This catalogue cannot edit uploads.');
    const row = await this.api.update(id, patch);
    this.invalidatePages();
    this.put([row]);
    return row;
  }

  /** A soft delete (the upload is still on a map) keeps the row so `get` still resolves it and the
   * map keeps drawing it; the server already leaves it out of every search. */
  async remove(id: string): Promise<AssetRemoveResult> {
    const res = (await this.api.remove(id)) || { id, mode: 'hard' as const, usedBy: 0 };
    this.invalidatePages();
    const row = this.byId.get(id);
    if (res.mode === 'soft') {
      if (row) this.byId.set(id, { ...row, deleted: true });
    } else {
      this.byId.delete(id);
      this.missing.add(id);
    }
    this.changed();
    return res;
  }

  /** Plan/11 UI5: a .zip pack, unpacked server-side. */
  async uploadPack(file: File, opts?: { pack?: string }): Promise<PackUploadSummary> {
    if (!this.api.uploadPack) throw new Error('This catalogue cannot take pack uploads.');
    const res = await this.api.uploadPack(file, opts);
    this.invalidatePages();
    for (const r of res.items) this.missing.delete(r.id);
    this.put(res.items);
    return res;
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
      for (const r of this.extras) keep.add(r.id);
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

/** Every query token is a whole word of the name or of a `sub:` tag ("tree" hits "Broadleaf tree"
 * and sub:tree; "port" does not hit "Portal"). */
export function wholeWordHit(a: Pick<EditorAssetInfo, 'name' | 'tags'>, query: string): boolean {
  const words = new Set<string>();
  for (const w of a.name.toLowerCase().split(/[^a-z0-9]+/)) if (w) words.add(w);
  for (const t of a.tags) if (t.startsWith('sub:')) for (const w of t.slice(4).toLowerCase().split(/[^a-z0-9]+/)) if (w) words.add(w);
  const tokens = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => words.has(t) || (t.endsWith('s') && words.has(t.slice(0, -1))));
}
