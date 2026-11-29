/** The DM's "Lighting" toggle on the play map (Phase 7): draw the floor's ambient darkness and
 * lights, or the bare map. One per browser (localStorage - a per-viewer convenience), shared by the
 * map page and the Play page's Map pane. Default ON. */
import { useCallback, useState } from 'react';

const KEY = 'worldwatcher-map-lighting';

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function useMapLightingToggle(): [boolean, () => void] {
  const [on, setOn] = useState(read);
  const toggle = useCallback(() => {
    setOn((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(KEY, next ? 'on' : 'off');
      } catch {
        /* storage blocked: the toggle still works for this page */
      }
      return next;
    });
  }, []);
  return [on, toggle];
}
