/** Publish state of a map project (map editor Phase 8; Server `routers/map_publish.py`,
 * `services/map_publish.py`). The renders themselves are export jobs (exportJobs.ts). Light: the
 * Atlas viewer may import it. */
import { apiGet, apiPost } from '../client';

export interface ApiPublishSide {
  revision: number;
  key: string | null;
  at: string | null;
}

export interface ApiPublishState {
  project_id: string;
  revision: number;
  rendered_asset_id: string | null;
  player_asset_id: string | null;
  gm: ApiPublishSide | null;
  player: ApiPublishSide | null;
  edited_since_publish: boolean;
  player_edited_since_publish: boolean;
}

export const getPublishState = (projectId: string) => apiGet<ApiPublishState>(`/map-projects/${projectId}/publish`);

/** "Revision N renders exactly like the published render": refused (409) unless the key matches. */
export const stampPublish = (projectId: string, body: { variant: 'gm' | 'player' | 'both'; revision: number; render_key: string; player_render_key?: string }) =>
  apiPost<ApiPublishState>(`/map-projects/${projectId}/publish/stamp`, body);

/** The live-update room of one map project (services/map_publish.py `room`). Messages carry ids
 * and revisions only: `project-saved` / `project-published`. */
export const mapProjectRoom = (projectId: string) => `map-project-${projectId}`;
