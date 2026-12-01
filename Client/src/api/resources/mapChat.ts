/** Map chat (Plan/11 UI9): whether Claude Code on this PC can run the chat. The conversation
 * itself is the WS `/ws/map-chat/{projectId}` (components/editor/chat/mapChatClient.ts). */
import { apiGet } from '../client';
import type { MapChatStatus } from '../../components/editor/chat/mapChatProtocol';

/** `GET /map-chat/status` - Settings › Map chat. `refresh` re-checks instead of the cached answer. */
export async function getMapChatStatus(refresh = false): Promise<MapChatStatus> {
  const res = await apiGet<MapChatStatus | { status: MapChatStatus }>('/map-chat/status', refresh ? { refresh: true } : undefined);
  return 'status' in res && res.status && typeof res.status === 'object' ? res.status : (res as MapChatStatus);
}
