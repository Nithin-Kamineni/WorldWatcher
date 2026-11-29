/** Live Atlas updates (Phase 8): subscribe to a map project's room (`map-project-<id>`,
 * services/map_publish.py). The server sends ids + revision numbers only - `project-saved` after
 * every editor save, `project-published` after a publish or stamp - and the viewer refetches its
 * OWN light view (GM or player-filtered), so nothing GM-only ever rides on the socket.
 *
 * Saves are coalesced (an editor autosaves every few seconds while you work): one refetch per
 * `SAVE_DEBOUNCE_MS`; a publish refetches at once (the picture changed). */
import { useEffect, useRef } from 'react';
import { connectRoom } from '../../api/ws';
import { mapProjectRoom } from '../../api/resources/mapPublish';

const SAVE_DEBOUNCE_MS = 400;

export function useAtlasLive(projectId: string | null | undefined, onChange: (reason: 'saved' | 'published') => void): void {
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    if (!projectId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = connectRoom(mapProjectRoom(projectId), (m) => {
      if (m.type === 'project-published') {
        if (timer) clearTimeout(timer);
        timer = null;
        cb.current('published');
      } else if (m.type === 'project-saved') {
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          cb.current('saved');
        }, SAVE_DEBOUNCE_MS);
      }
    });
    return () => {
      if (timer) clearTimeout(timer);
      off();
    };
  }, [projectId]);
}
