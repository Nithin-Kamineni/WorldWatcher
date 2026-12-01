/** Map chat (Plan/11 UI9): whether Claude Code on this PC can run the chat. The conversation
 * itself is the WS `/ws/map-chat/{projectId}` (components/editor/chat/mapChatClient.ts). */
import { apiDelete, apiGet, apiPost, apiUrl } from '../client';
import type { MapChatStatus, SavedGenerator } from '../../components/editor/chat/mapChatProtocol';

/** `GET /map-chat/status` - Settings › Map chat. `refresh` re-checks instead of the cached answer. */
export async function getMapChatStatus(refresh = false): Promise<MapChatStatus> {
  const res = await apiGet<MapChatStatus | { status: MapChatStatus }>('/map-chat/status', refresh ? { refresh: true } : undefined);
  return 'status' in res && res.status && typeof res.status === 'object' ? res.status : (res as MapChatStatus);
}

// ------------------------------------------------------------------ UI10: saved generators

/** A map chat path (`/api/map-chat/masks/...`, a script's output) as an absolute URL for an <img>;
 * http(s) and data: URLs pass through. */
export function mapChatFileUrl(url: string): string {
  return url.startsWith('/api/') ? apiUrl(url.slice(4)) : url;
}

/** `GET /map-chat/generators` - Settings › Map chat's "Saved generators". */
export function listMapChatGenerators(): Promise<SavedGenerator[]> {
  return apiGet<SavedGenerator[]>('/map-chat/generators');
}

export interface SaveGeneratorBody {
  chatId: string;
  script: string;
  name: string;
  description: string;
  /** Overwrite a generator with the same slug (the server answers 409 without it). */
  replace?: boolean;
}

/** `POST /map-chat/generators` - "Save as a generator" on a run card. 409 = the name is taken
 * (ApiError.status), 404 = the script is gone from the scratch folder. */
export function saveMapChatGenerator(body: SaveGeneratorBody): Promise<SavedGenerator> {
  return apiPost<SavedGenerator>('/map-chat/generators', body);
}

/** `DELETE /map-chat/generators/{slug}`. */
export function deleteMapChatGenerator(slug: string): Promise<void> {
  return apiDelete(`/map-chat/generators/${encodeURIComponent(slug)}`);
}
