/** Export jobs on the local backend (Plan/04 §4.4): the browser renders 2048² chunks and
 * streams them; the backend stitches, encodes the PNG and builds the play-map pyramid. */
import { apiDelete, apiGet, apiPost, apiRaw } from '../client';
import type { ApiExportJob } from '../types';

/** `variant` (Phase 8 publish): which render column the job fills - `gm` rendered_asset_id (the
 * default, every plain export), `player` player_asset_id, `both`. A publish also sends the
 * `revision` + render key(s) it rendered, recorded server-side as "published at revision N". */
export const createExportJob = (body: {
  project_id: string;
  width: number;
  height: number;
  chunk_size: number;
  variant?: 'gm' | 'player' | 'both' | 'file' | 'floor';
  revision?: number;
  render_key?: string;
  player_render_key?: string;
}) => apiPost<{ job_id: string }>('/jobs/export', body);

/** One chunk's raw RGBA8, sent as a Blob. Chromium uploads an ArrayBuffer/typed-array fetch
 * body at ~20 MB/s (measured against uvicorn AND a bare Node server - it is the browser's
 * upload path), but the same bytes as a Blob at ~400 MB/s; 16 MB took 780 ms vs 40 ms. That,
 * not bandwidth, is why chunks were once zlib-compressed - which cost more than it saved.
 * The server still accepts `Content-Encoding: deflate` bodies. */
export async function putExportChunk(jobId: string, cx: number, cy: number, rgba: Blob, signal?: AbortSignal): Promise<void> {
  await apiRaw('PUT', `/jobs/${jobId}/chunks/${cx}/${cy}`, {
    headers: { 'Content-Type': 'application/octet-stream' },
    body: rgba,
    signal,
  });
}

export const finishExportJob = (jobId: string) => apiPost<unknown>(`/jobs/${jobId}/finish`);
export const getExportJob = (jobId: string) => apiGet<ApiExportJob>(`/jobs/${jobId}`);
export const cancelExportJob = (jobId: string) => apiDelete(`/jobs/${jobId}`);
