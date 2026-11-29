/** Universal VTT (`.dd2vtt`) export / import on the local backend (Server/app/api/routers/vtt.py,
 * Phase 7). The pure format half is editor/core/battle/dd2vtt.ts; the flows are editor/io/vttIo.ts. */
import { apiPost, apiUpload, apiUrl } from '../client';

export interface ApiVttExportResult {
  file_id: string;
  /** API-relative (`/vtt/files/<id>`); `vttFileUrl` makes it absolute. */
  url: string;
  bytes: number;
  width: number;
  height: number;
}

export interface ApiVttImportResult {
  editor_asset_id: string;
  asset_id: string;
  image_width: number;
  image_height: number;
  source_width: number;
  source_height: number;
  /** The dd2vtt object without `image`. */
  document: Record<string, unknown>;
}

/** Splice the export render (resized to width x height) into `document` and write the file. */
export const createVttFile = (body: { asset_id: string; width: number; height: number; document: unknown; discard_source?: boolean }) =>
  apiPost<ApiVttExportResult>('/vtt/export', body);

/** The absolute download URL of a written file (kept an hour), named `<name>.dd2vtt`. */
export const vttFileUrl = (res: Pick<ApiVttExportResult, 'url'>, name?: string) => apiUrl(res.url, name ? { name } : undefined);

export const importVttFile = (file: File) => apiUpload<ApiVttImportResult>('/vtt/import', file);

/** A `.dd2vtt` / `.uvtt` / `.df2vtt` already on this PC (automation). */
export const importVttPath = (path: string, name?: string) => apiPost<ApiVttImportResult>('/vtt/import-path', { path, ...(name ? { name } : {}) });
