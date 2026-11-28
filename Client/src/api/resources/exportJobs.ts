/** Export jobs on the local backend (Plan/04 §4.4): the browser renders 2048² chunks and
 * streams them; the backend stitches, encodes the PNG and builds the play-map pyramid. */
import { apiDelete, apiGet, apiPost, apiRaw } from '../client';
import type { ApiExportJob } from '../types';

export const createExportJob = (body: { project_id: string; width: number; height: number; chunk_size: number }) =>
  apiPost<{ job_id: string }>('/jobs/export', body);

/** `compressed`: the body is zlib data (the server inflates it and checks the size). */
export async function putExportChunk(jobId: string, cx: number, cy: number, rgba: Uint8Array, signal?: AbortSignal, compressed = false): Promise<void> {
  await apiRaw('PUT', `/jobs/${jobId}/chunks/${cx}/${cy}`, {
    headers: compressed ? { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'deflate' } : { 'Content-Type': 'application/octet-stream' },
    body: rgba as Uint8Array<ArrayBuffer>,
    signal,
  });
}

export const finishExportJob = (jobId: string) => apiPost<unknown>(`/jobs/${jobId}/finish`);
export const getExportJob = (jobId: string) => apiGet<ApiExportJob>(`/jobs/${jobId}`);
export const cancelExportJob = (jobId: string) => apiDelete(`/jobs/${jobId}`);
