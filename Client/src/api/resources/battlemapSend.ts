/** Battlemap -> play map (map editor Phase 7; Server `routers/battlemap_send.py`): "Send to
 * campaign map", "Save to library", the send dialog's target, "Edit in editor" lookups and the
 * player-safe floor read. The renders are export jobs with variant `floor` (exportJobs.ts). */
import type { DoorSegment, WallSegment } from '../../types/fog';
import type { FloorLighting } from '../../types/lighting';
import { ApiError, apiGet, apiPost } from '../client';
import type { ApiMap, ApiMapFloor, ApiMapLibraryItem } from '../types';

export type SendChoice = 'auto' | 'replace' | 'keep' | 'merge';

export interface ApiSendFloor {
  editor_floor_id: string;
  name: string;
  sort_order: number;
  asset_id: string;
  width: number;
  height: number;
  authored_stage: { width: number; height: number; fitScale?: number };
  walls: WallSegment[];
  doors: DoorSegment[];
  lighting: FloorLighting;
  choice?: SendChoice;
}

export interface ApiSendRequest {
  campaign_id: string;
  map_id: string | null;
  map_name?: string | null;
  grid_size: number;
  floors: ApiSendFloor[];
}

export interface ApiSendResult {
  map: ApiMap;
  floors: ApiMapFloor[];
  created_map: boolean;
  created_floors: string[];
  kept_floors: { id: string; name: string }[];
}

export interface ApiSendConflict {
  editor_floor_id: string;
  map_floor_id: string;
  name: string;
  fields: Array<'walls' | 'doors' | 'lighting'>;
}

export interface ApiSendTarget {
  linked_map: ApiMap | null;
  library_map_id: string | null;
  floors: ApiMapFloor[];
}

export interface ApiLibrarySaveRequest {
  name: string;
  description?: string | null;
  tags: string[];
  grid_size: number;
  floors: ApiSendFloor[];
}

export interface ApiLibrarySaveResult {
  map: ApiMapLibraryItem;
  created: boolean;
}

export interface ApiMapSource {
  map_id: string;
  project_id: string;
  world_id: string;
  campaign_id: string | null;
  name: string;
  slug: string | null;
  link: 'campaign' | 'library';
}

export interface ApiPlayerFloor {
  id: string;
  map_id: string;
  name: string;
  sort_order: number;
  background_asset_id: string;
  width: number | null;
  height: number | null;
  flipped_horizontal: boolean;
  flipped_vertical: boolean;
  rotation: number;
  authored_stage: { width: number; height: number; fitScale?: number } | null;
  walls: WallSegment[];
  doors: DoorSegment[];
  lighting: FloorLighting;
}

/** Thrown by `sendToCampaignMap` on a 409: the map page changed these floors since the last send. */
export class SendConflictError extends Error {
  readonly conflicts: ApiSendConflict[];
  constructor(conflicts: ApiSendConflict[]) {
    super(`The map page changed ${conflicts.length} floor${conflicts.length === 1 ? '' : 's'} since the last send`);
    this.name = 'SendConflictError';
    this.conflicts = conflicts;
  }
}

export const getSendTarget = (projectId: string, campaignId?: string | null) =>
  apiGet<ApiSendTarget>(`/map-projects/${projectId}/send-target`, campaignId ? { campaign_id: campaignId } : undefined);

export async function sendToCampaignMap(projectId: string, body: ApiSendRequest): Promise<ApiSendResult> {
  try {
    return await apiPost<ApiSendResult>(`/map-projects/${projectId}/send`, body);
  } catch (e) {
    const detail = e instanceof ApiError ? (e.detail as { conflicts?: ApiSendConflict[] } | undefined) : undefined;
    if (e instanceof ApiError && e.status === 409 && Array.isArray(detail?.conflicts)) throw new SendConflictError(detail.conflicts);
    throw e;
  }
}

export const saveToLibrary = (projectId: string, body: ApiLibrarySaveRequest) => apiPost<ApiLibrarySaveResult>(`/map-projects/${projectId}/library`, body);

export const getMapSources = (mapIds: readonly string[]) => (mapIds.length ? apiGet<ApiMapSource[]>('/map-sources', { map_ids: mapIds }) : Promise.resolve([] as ApiMapSource[]));

export const getPlayerFloor = (mapId: string, floorId: string) => apiGet<ApiPlayerFloor>(`/maps/${mapId}/floors/${floorId}/player`);
