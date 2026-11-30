/** Map editor projects (Plan/phase1-api-contract.md). Also the editor core's `ProjectApi`:
 * the core stays free of fetch/HTTP and this module stays free of editor logic. */
import { ApiError, apiDelete, apiGet, apiPatch, apiPost, apiRaw, type Page, type QueryParams } from '../client';
import type { ApiMapProject, ApiMapProjectSummary } from '../types';
import { ConflictError, type ProjectApi } from '../../editor/core/Editor';
import type { MapProjectDoc } from '../../editor/core/document/types';
import { parseTileBatch } from '../../editor/core/raster/tileCodec';

export const listMapProjects = (params: QueryParams) => apiGet<Page<ApiMapProjectSummary>>('/map-projects', params);
export const getMapProject = (id: string) => apiGet<ApiMapProject>(`/map-projects/${id}`);
export const createMapProject = (body: {
  world_id: string;
  campaign_id?: string | null;
  parent_project_id?: string | null;
  mode: 'atlas' | 'battlemap';
  name: string;
  width: number;
  height: number;
  document: unknown;
}) => apiPost<ApiMapProject>('/map-projects', body);
export const deleteMapProject = (id: string) => apiDelete(`/map-projects/${id}`);
/** Rename etc. without the If-Match dance is not allowed by the server; callers pass the revision. */
export async function patchMapProject(id: string, revision: number, body: Record<string, unknown>): Promise<ApiMapProject> {
  try {
    const res = await apiRaw('PATCH', `/map-projects/${id}`, { headers: { 'If-Match': String(revision) }, json: body });
    return (await res.json()) as ApiMapProject;
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      const cur = (e.detail as { current_revision?: number } | undefined)?.current_revision;
      throw new ConflictError(typeof cur === 'number' ? cur : null);
    }
    throw e;
  }
}

/** Snapshots: `auto` ones (before restore / resize / re-pull) are kept 10 per project, manual
 * ones until deleted. A restore saves the replaced state as an automatic snapshot first. */
export interface ApiSnapshot { id: string; name: string; auto: boolean; created_at: string }
export const listMapProjectSnapshots = (id: string) => apiGet<ApiSnapshot[]>(`/map-projects/${id}/snapshots`);
export const createMapProjectSnapshot = (id: string, name: string, auto = false) =>
  apiPost<ApiSnapshot>(`/map-projects/${id}/snapshots`, { name, auto });
export const renameMapProjectSnapshot = (id: string, sid: string, name: string) =>
  apiPatch<ApiSnapshot>(`/map-projects/${id}/snapshots/${sid}`, { name });
export const deleteMapProjectSnapshot = (id: string, sid: string) => apiDelete(`/map-projects/${id}/snapshots/${sid}`);
export const restoreMapProjectSnapshot = (id: string, sid: string) => apiPost<ApiMapProject>(`/map-projects/${id}/snapshots/${sid}/restore`);

/** Phase 9: a full copy (document + tiles, server-side hard links). Default: same world / campaign. */
export const duplicateMapProject = (id: string, body: { name?: string; world_id?: string; campaign_id?: string | null } = {}) =>
  apiPost<ApiMapProject>(`/map-projects/${id}/duplicate`, body);

/** Global templates (rows). Built-in templates are client recipes (editor/core/templates). */
export interface ApiMapTemplate {
  id: string; name: string; mode: 'atlas' | 'battlemap'; width: number; height: number;
  description: string | null; thumbnail_asset_id: string | null; source_project_id: string | null;
  created_at: string; updated_at: string;
}
export const saveProjectAsTemplate = (id: string, body: { name: string; description?: string }) =>
  apiPost<ApiMapTemplate>(`/map-projects/${id}/template`, body);
export const listMapTemplates = (mode?: 'atlas' | 'battlemap') =>
  apiGet<ApiMapTemplate[]>('/map-templates', mode ? { mode } : undefined);
export const updateMapTemplate = (id: string, body: { name?: string; description?: string | null }) =>
  apiPatch<ApiMapTemplate>(`/map-templates/${id}`, body);
export const deleteMapTemplate = (id: string) => apiDelete(`/map-templates/${id}`);
export const instantiateMapTemplate = (id: string, body: { world_id: string; campaign_id?: string | null; name: string }) =>
  apiPost<ApiMapProject>(`/map-templates/${id}/instantiate`, body);

export async function putTile(projectId: string, hash: string, bytes: Uint8Array): Promise<void> {
  await apiRaw('PUT', `/map-projects/${projectId}/tiles/${hash}`, {
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes as Uint8Array<ArrayBuffer>,
  });
}

export async function missingTiles(projectId: string, hashes: string[]): Promise<string[]> {
  if (!hashes.length) return [];
  const res = await apiPost<{ missing: string[] }>(`/map-projects/${projectId}/tiles/missing`, { hashes });
  return res.missing;
}

export async function fetchTiles(projectId: string, hashes: string[]): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < hashes.length; i += 2048) {
    const res = await apiRaw('POST', `/map-projects/${projectId}/tiles/batch`, { json: { hashes: hashes.slice(i, i + 2048) } });
    for (const [h, b] of parseTileBatch(await res.arrayBuffer())) out.set(h, b);
  }
  return out;
}

export const projectApi: ProjectApi = {
  async saveDocument(projectId: string, revision: number, document: MapProjectDoc) {
    // Phase 9: the width / height columns follow the document (a canvas resize changes them).
    const res = await patchMapProject(projectId, revision, { document, width: document.canvas.width, height: document.canvas.height });
    return { revision: res.revision };
  },
  missingTiles,
  putTile,
  fetchTiles,
};

/** "Keep mine as a copy" after a 409: a new project with this document and tiles. */
export async function createProjectCopy(
  source: { world_id: string; campaign_id: string | null; mode: 'atlas' | 'battlemap'; name: string; width: number; height: number },
  document: MapProjectDoc,
  tiles: Map<string, Uint8Array>,
): Promise<ApiMapProject> {
  const created = await createMapProject({ ...source, document: { ...document, raster: { ...document.raster, tiles: [] } } });
  const missing = await missingTiles(created.id, [...tiles.keys()]);
  for (const h of missing) await putTile(created.id, h, tiles.get(h)!);
  return patchMapProject(created.id, created.revision, { document });
}
