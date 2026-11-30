/** Map editor stamp catalogue (`/editor-assets`, Server/app/api/routers/editor_assets.py).
 * Also the `EditorAssetsApi` the editor's `ApiAssetCatalog` (editor/core/assets/catalog.ts) is
 * built on: the catalogue stays free of fetch, this module free of editor logic. */
import { apiDelete, apiGet, apiPatch, apiPost, apiUpload, apiUrl, type QueryParams } from '../client';
import type { ApiEditorAsset, ApiEditorAssetImage, ApiEditorAssetPage, ApiPackRescanResult } from '../types';
import type { AssetImage, EditorAssetInfo } from '../../editor/core/assets/types';
import { sourceKind } from '../../editor/core/assets/types';
import type { EditorAssetsApi, UploadOptions } from '../../editor/core/assets/catalog';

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
}

export const listEditorAssets = (query: EditorAssetQuery = {}) => apiGet<ApiEditorAssetPage>('/editor-assets', query as QueryParams);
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
export const deleteEditorAsset = (id: string) => apiDelete(`/editor-assets/${id}`);
/** Phase 9 custom brush tips: upload a tip PNG (kind 'brush') with its stroke settings. */
export const uploadBrushTip = (file: File, opts: { name?: string; spacing: number; scatter: number; rotationJitter: number }) =>
  apiUpload<ApiEditorAsset>('/editor-assets/upload', file, { name: opts.name, kind: 'brush', spacing: opts.spacing, scatter: opts.scatter, rotation_jitter: opts.rotationJitter });
export const rescanWonderdraftPacks = () => apiPost<ApiPackRescanResult>('/editor-assets/rescan-packs');

// ------------------------------------------------------------------------------ adapter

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
    await deleteEditorAsset(id);
  },
  async rescanPacks() {
    return rescanWonderdraftPacks();
  },
};
