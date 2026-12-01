/** Map editor stamp catalogue (`/editor-assets`, Server/app/api/routers/editor_assets.py).
 * Also the `EditorAssetsApi` the editor's `ApiAssetCatalog` (editor/core/assets/catalog.ts) is
 * built on: the catalogue stays free of fetch, this module free of editor logic. */
import { apiDelete, apiGet, apiPatch, apiPost, apiUpload, apiUrl, type QueryParams } from '../client';
import type { ApiEditorAsset, ApiEditorAssetDeleteResult, ApiEditorAssetFacets, ApiEditorAssetImage, ApiEditorAssetPage, ApiPackRescanResult, ApiPackUploadResult } from '../types';
import type { AssetImage, EditorAssetInfo } from '../../editor/core/assets/types';
import { sourceKind } from '../../editor/core/assets/types';
import type { AssetPageQuery, EditorAssetsApi, UploadOptions } from '../../editor/core/assets/catalog';
import type { AssetFilters } from '../../editor/core/assets/priority';

export interface EditorAssetQuery {
  kind?: string;
  category?: string;
  pack?: string;
  set?: string;
  tag?: readonly string[];
  q?: string;
  source?: string;
  favorites?: boolean;
  limit?: number;
  offset?: number;
  /** Plan/09 §5.6: art styles (comma list), ranking-only preferred styles, the map mode (source
   * order) and whether hidden content (`content:gore`) is shown. */
  style?: string;
  prefer_style?: string;
  mode?: string;
  include_hidden?: boolean;
}

export const listEditorAssets = (query: EditorAssetQuery = {}) => apiGet<ApiEditorAssetPage>('/editor-assets', query as QueryParams);
export const getEditorAssetFacets = (query: EditorAssetQuery = {}) => apiGet<ApiEditorAssetFacets>('/editor-assets/facets', query as QueryParams);
export const getEditorAssetsByIds = (ids: readonly string[]) => apiPost<ApiEditorAsset[]>('/editor-assets/batch', { ids });
export const setEditorAssetFavorite = (id: string, isFavorite: boolean) => apiPatch<ApiEditorAsset>(`/editor-assets/${id}`, { is_favorite: isFavorite });
export const updateEditorAsset = (id: string, body: Partial<Pick<ApiEditorAsset, 'name' | 'tags' | 'category' | 'anchor_x' | 'anchor_y' | 'default_scale' | 'brush'>>) =>
  apiPatch<ApiEditorAsset>(`/editor-assets/${id}`, body);
export const uploadEditorAsset = (file: File, opts: UploadOptions = {}) =>
  apiUpload<ApiEditorAsset>('/editor-assets/upload', file, {
    name: opts.name,
    category: opts.category,
    pack: opts.pack,
    tags: opts.tags?.join(','),
    anchor_x: opts.anchorX,
    anchor_y: opts.anchorY,
  });
export const deleteEditorAsset = (id: string) => apiDelete<ApiEditorAssetDeleteResult | undefined>(`/editor-assets/${id}`);
/** Plan/11 UI5: a .zip of PNG / WebP stamps, unpacked server-side (same category guess as a
 * folder upload). */
export const uploadEditorAssetPack = (file: File, opts: { pack?: string; tags?: string[] } = {}) =>
  apiUpload<ApiPackUploadResult>('/editor-assets/upload-pack', file, { pack: opts.pack, tags: opts.tags?.join(',') });
/** Phase 9 custom brush tips: upload a tip PNG (kind 'brush') with its stroke settings. */
export const uploadBrushTip = (file: File, opts: { name?: string; spacing: number; scatter: number; rotationJitter: number }) =>
  apiUpload<ApiEditorAsset>('/editor-assets/upload', file, { name: opts.name, kind: 'brush', spacing: opts.spacing, scatter: opts.scatter, rotation_jitter: opts.rotationJitter });
export const rescanWonderdraftPacks = () => apiPost<ApiPackRescanResult>('/editor-assets/rescan-packs');

// ------------------------------------------------------------------------------ adapter

const csv = (v: readonly string[] | undefined): string | undefined => (v && v.length ? v.join(',') : undefined);

/** The browser's filters as `/editor-assets` query params. */
export function assetFilterParams(f: AssetFilters): EditorAssetQuery {
  return {
    kind: f.kind ?? 'stamp',
    q: f.query?.trim() || undefined,
    category: csv(f.categories),
    pack: csv(f.packs),
    set: csv(f.sets),
    tag: f.tags?.length ? f.tags : undefined,
    source: csv(f.sources),
    style: csv(f.styles),
    favorites: f.favoritesOnly ? true : undefined,
    include_hidden: f.includeHidden ? true : undefined,
  };
}

function toImage(img: ApiEditorAssetImage): AssetImage {
  if (img.kind === 'atlas') {
    return { kind: 'atlas', url: apiUrl(img.url), pageWidth: img.page_width, pageHeight: img.page_height, x: img.x, y: img.y, w: img.w, h: img.h, trimX: img.trim_x, trimY: img.trim_y };
  }
  return { kind: 'single', url: apiUrl(img.url) };
}

export function toEditorAssetInfo(dto: ApiEditorAsset): EditorAssetInfo {
  return {
    id: dto.id,
    source: dto.source,
    sourceKind: sourceKind(dto.source),
    kind: dto.kind,
    pack: dto.pack,
    set: dto.atlas_set ?? dto.set_name,
    category: dto.category,
    name: dto.name,
    tags: dto.tags,
    width: dto.width,
    height: dto.height,
    anchorX: dto.anchor_x,
    anchorY: dto.anchor_y,
    defaultScale: dto.default_scale,
    paintable: dto.paintable,
    customColours: dto.custom_colours,
    drawMode: dto.draw_mode,
    image: toImage(dto.image),
    mask: dto.mask ? toImage(dto.mask) : null,
    isFavorite: dto.is_favorite,
    thumbUrl: apiUrl(dto.thumb_url),
    credit: dto.credit ?? null,
    brush: dto.brush ?? null,
    style: dto.style ?? dto.tags.find((t) => t.startsWith('style:'))?.slice(6) ?? null,
    pxPerSquare: dto.px_per_square ?? null,
    footprint: dto.footprint ?? null,
    ...(dto.deleted ? { deleted: true } : {}),
  };
}

/** What `ApiAssetCatalog` needs, over HTTP. */
export const editorAssetsApi: EditorAssetsApi = {
  async listAll(kind) {
    // 5000 is the server's page cap; with the asset bank's ~4,200 icons (Phase 8) the stamp
    // catalogue is bigger than one page, so read pages until `total`.
    const items: EditorAssetInfo[] = [];
    for (let offset = 0; ; ) {
      const page = await listEditorAssets({ kind, limit: 5000, offset });
      items.push(...page.items.map(toEditorAssetInfo));
      offset += page.items.length;
      if (!page.items.length || offset >= page.total) return items;
    }
  },
  async page(q: AssetPageQuery) {
    const res = await listEditorAssets({
      ...assetFilterParams(q),
      limit: q.limit,
      offset: q.offset,
      mode: q.mode,
      prefer_style: csv(q.preferStyles),
    });
    return { items: res.items.map(toEditorAssetInfo), total: res.total };
  },
  async facets(f) {
    const r = await getEditorAssetFacets(assetFilterParams(f));
    return { total: r.total, sources: r.sources, categories: r.categories, packs: r.packs, styles: r.styles ?? [], sets: r.sets ?? [], tags: r.tags ?? [] };
  },
  async byIds(ids) {
    return (await getEditorAssetsByIds(ids)).map(toEditorAssetInfo);
  },
  async setFavorite(id, fav) {
    return toEditorAssetInfo(await setEditorAssetFavorite(id, fav));
  },
  async upload(file, opts) {
    return toEditorAssetInfo(await uploadEditorAsset(file, opts));
  },
  async remove(id) {
    const r = await deleteEditorAsset(id);
    return r ? { id: r.id, mode: r.mode, usedBy: r.used_by } : undefined;
  },
  async update(id, patch) {
    return toEditorAssetInfo(
      await updateEditorAsset(id, {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.category !== undefined ? { category: patch.category } : {}),
        ...(patch.anchorX !== undefined ? { anchor_x: patch.anchorX } : {}),
        ...(patch.anchorY !== undefined ? { anchor_y: patch.anchorY } : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
      }),
    );
  },
  async uploadPack(file, opts) {
    const r = await uploadEditorAssetPack(file, opts);
    return { pack: r.pack, items: r.items.map(toEditorAssetInfo), skipped: r.skipped, failed: r.failed };
  },
  async rescanPacks() {
    return rescanWonderdraftPacks();
  },
};
