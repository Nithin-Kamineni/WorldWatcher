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
  /** Phase 9 export options (services/export_jobs.py). */
  format?: 'png' | 'jpeg' | 'webp';
  quality?: number;
  pyramid?: boolean;
  attribution?: string;
  experimental?: boolean;
}) => apiPost<{ job_id: string }>('/jobs/export', body);

/** Phase 9 (the 16K switch): what an export of this size needs on disk and roughly how long it
 * takes; `ok` false (with `reason`) when the assets drive has < 3 GB free. */
export interface ApiExportEstimate {
  width: number;
  height: number;
  needed_bytes: number;
  free_bytes: number;
  min_free_bytes: number;
  seconds: number;
  ok: boolean;
  reason: string | null;
}

export const getExportEstimate = (q: { width: number; height: number; format?: string; pyramid?: boolean }) =>
  apiGet<ApiExportEstimate>('/jobs/export/estimate', q);

/** Phase 9 print tiles: an exported image -> ONE multi-page PDF (services/print_tiles.py). */
export interface ApiPrintJob {
  asset_id: string;
  url: string;
  pages: number;
  tiles: number;
  plan: Record<string, unknown> & { labels: string[]; cols: number; rows: number; orientation: string };
}

export const createPrintJob = (body: {
  asset_id: string;
  paper: 'a4' | 'a3' | 'letter';
  overlap_mm?: number;
  margin_mm?: number;
  mode: 'scale' | 'fit';
  px_per_inch?: number;
  pages_x?: number;
  pages_y?: number;
  orientation?: 'auto' | 'portrait' | 'landscape';
  crop_marks?: boolean;
  labels?: boolean;
  overview?: boolean;
  title?: string;
}) => apiPost<ApiPrintJob>('/jobs/print', body);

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

/** Plan 12 S11 (F21): the printed atlas - every level of a world, legends, views and an index
 * in ONE PDF (services/atlas_book.py). PNGs are base64 without a data: prefix. */
export interface ApiAtlasBook {
  asset_id: string;
  url: string;
  pages: number;
  maps: number;
  index_entries: number;
}

export const createAtlasBook = (body: {
  world_id: string;
  title: string;
  subtitle?: string;
  player: boolean;
  paper: 'a4' | 'a3' | 'letter';
  index: boolean;
  maps: Array<{ project_id: string; legend_png?: string }>;
  views?: Array<{ project_id: string; title: string; overlay_png: string; opacity?: number; legend_png?: string }>;
}) => apiPost<ApiAtlasBook>('/jobs/atlas-book', body);
