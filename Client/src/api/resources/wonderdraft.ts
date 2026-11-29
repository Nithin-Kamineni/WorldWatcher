/** `.wonderdraft_map` import (map editor Phase 8, Q6; Server routers/wonderdraft.py). The server
 * decodes the file and writes the project + tiles itself; the client only starts the job, polls it
 * and opens the result. Shapes are snake_case as served (small and local to this feature). */
import { apiGet, apiRaw } from '../client';

export interface WonderdraftMapFile {
  path: string;
  name: string;
  folder: 'maps' | 'backup';
  size_bytes: number;
  modified: string;
  width?: number | null;
  height?: number | null;
}

export type WonderdraftOnMissing = 'substitute' | 'placeholder' | 'skip';

export interface WonderdraftReportEntry {
  category: string;
  status: 'imported' | 'substituted' | 'placeholder' | 'skipped' | 'inferred' | 'unknown' | 'info';
  item: string;
  detail?: string;
  count?: number;
}

/** `document.raw.wonderdraft` of an imported project. */
export interface WonderdraftReport {
  source?: { fileName?: string; version?: number; width?: number; height?: number; assetId?: string | null; sizeBytes?: number };
  onMissing?: WonderdraftOnMissing;
  counts?: Record<string, { imported?: number; substituted?: number; placeholder?: number; skipped?: number }>;
  report?: WonderdraftReportEntry[];
  unknown?: Record<string, unknown>;
  summary?: Record<string, unknown>;
  substituted?: Array<{ objectId: string; layer: string; original: string; assetId: string }>;
  stats?: Record<string, unknown>;
}

export interface WonderdraftImportJob {
  id: string;
  state: 'running' | 'done' | 'error';
  phase: string;
  progress: number;
  message: string;
  project_id: string | null;
  report: WonderdraftReport | null;
  error: string | null;
}

export const listWonderdraftMaps = () => apiGet<WonderdraftMapFile[]>('/wonderdraft/maps');

export async function startWonderdraftImport(input: {
  worldId: string;
  campaignId?: string | null;
  name?: string;
  onMissing?: WonderdraftOnMissing | string;
  path?: string;
  file?: File;
}): Promise<string> {
  const form = new FormData();
  form.append('world_id', input.worldId);
  if (input.campaignId) form.append('campaign_id', input.campaignId);
  if (input.name?.trim()) form.append('name', input.name.trim());
  if (input.onMissing) form.append('on_missing', input.onMissing);
  if (input.path) form.append('path', input.path);
  if (input.file) form.append('file', input.file);
  const res = await apiRaw('POST', '/jobs/wonderdraft-import', { body: form });
  return ((await res.json()) as { job_id: string }).job_id;
}

export const getWonderdraftImportJob = (jobId: string) => apiGet<WonderdraftImportJob>(`/jobs/wonderdraft-import/${jobId}`);

/** Start, then poll until done; rejects with the job's error. */
export async function runWonderdraftImport(
  input: Parameters<typeof startWonderdraftImport>[0],
  onProgress: (job: WonderdraftImportJob) => void = () => undefined,
  signal?: AbortSignal,
): Promise<{ projectId: string; report: WonderdraftReport }> {
  const jobId = await startWonderdraftImport(input);
  for (;;) {
    if (signal?.aborted) throw new DOMException('Import cancelled', 'AbortError');
    const job = await getWonderdraftImportJob(jobId);
    onProgress(job);
    if (job.state === 'done' && job.project_id) return { projectId: job.project_id, report: job.report ?? {} };
    if (job.state === 'error') throw new Error(job.error || job.message || 'The import failed');
    await new Promise((r) => setTimeout(r, 400));
  }
}
