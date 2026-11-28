import { ApiError, apiGet, apiPost, apiUpload } from '../client';
import type { ApiAsset } from '../types';

export function uploadAsset(file: File, assetType: string): Promise<ApiAsset> {
  return apiUpload<ApiAsset>('/assets/upload', file, { asset_type: assetType });
}

export interface ApiPyramid {
  levels: number;
  tile_size: number;
  width: number;
  height: number;
}

/** The asset's tile pyramid, or null when it has none (404). */
export async function getAssetPyramid(assetId: string): Promise<ApiPyramid | null> {
  try {
    return await apiGet<ApiPyramid>(`/assets/${assetId}/pyramid`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/** Ask the backend to build a pyramid (202 while building). Fire and forget. */
export function requestAssetPyramid(assetId: string): Promise<unknown> {
  return apiPost<unknown>(`/assets/${assetId}/pyramid`).catch(() => undefined);
}
