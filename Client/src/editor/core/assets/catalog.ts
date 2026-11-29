/** The real stamp catalogue (Phase 4): an `AssetCatalog` over `/editor-assets`.
 *
 * - `ensure(ids)` batches every id asked for in the same tick into one `POST /editor-assets/batch`
 *   (chunks of 1000); an id the server doesn't know is remembered as missing and never re-asked
 *   (the renderer draws a placeholder).
 * - `loadAll()` pulls the whole stamp catalogue once (~1.5k rows) so the browser can filter and
 *   rank locally and instantly, like the Items sub-windows do with their libraries.
 * - favourites / uploads / deletes / pack rescans go through here so every view sees the change
 *   (`subscribe`; `version` for useSyncExternalStore).
 *
 * No fetch in here: the HTTP side is injected (`EditorAssetsApi`, implemented by
 * api/resources/editorAssets.ts), so it runs in node tests with a fake. */
import type { AssetCatalog, EditorAssetInfo } from './types';
import { searchAssets, type AssetFilters, type AssetRankSignals } from './priority';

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

export interface EditorAssetsApi {
  listAll(kind: string): Promise<EditorAssetInfo[]>;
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
}

export function isSearchable(c: AssetCatalog | null | undefined): c is SearchableAssetCatalog {
  return !!c && typeof (c as Partial<SearchableAssetCatalog>).all === 'function';
}

const BATCH = 1000;

export class ApiAssetCatalog implements SearchableAssetCatalog {
  private readonly byId = new Map<string, EditorAssetInfo>();
  private readonly missing = new Set<string>();
  private readonly subs = new Set<() => void>();
  private queue = new Set<string>();
  private flushing: Promise<void> | null = null;
  private loadPromise: Promise<void> | null = null;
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

  get(id: string): EditorAssetInfo | undefined {
    return this.byId.get(id);
  }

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

  /** Ranked rows (loads the catalogue first). */
  async search(filters: AssetFilters, signals?: AssetRankSignals): Promise<EditorAssetInfo[]> {
    await this.loadAll();
    return searchAssets(this.all(), filters, signals ?? this.rankSignals());
  }

  async setFavorite(id: string, isFavorite: boolean): Promise<EditorAssetInfo | undefined> {
    const before = this.byId.get(id);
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
    this.missing.delete(row.id);
    this.put([row]);
    return row;
  }

  async remove(id: string): Promise<void> {
    await this.api.remove(id);
    this.byId.delete(id);
    this.missing.add(id);
    this.changed();
  }

  /** Re-import community packs, then reload the whole catalogue. */
  async rescanPacks(): Promise<PackRescanSummary> {
    const res = await this.api.rescanPacks();
    this.loadPromise = null;
    this.loaded = false;
    this.missing.clear();
    await this.loadAll();
    return res;
  }

  subscribe(cb: () => void): () => void {
    this.subs.add(cb);
    return () => this.subs.delete(cb);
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
