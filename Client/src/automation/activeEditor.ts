/** Which editor is open and drawing right now - the automation bridge's handle on it (Phase 1b).
 *
 * EditorPage publishes here once the canvas is up and unpublishes on unmount. Deliberately tiny
 * and dependency-free (type imports only), so the editor page doesn't pull the bridge into its
 * chunk, and nothing reaches for `window.__wwEditor` (that stays a dev/e2e debugging handle). */
import type { Editor } from '../editor/core/Editor';
import type { EditorScene } from '../editor/render/EditorScene';

export interface ActiveEditor {
  editor: Editor;
  scene: EditorScene;
  worldId: string;
  campaignId: string | null;
}

let current: ActiveEditor | null = null;
const listeners = new Set<(active: ActiveEditor | null) => void>();

/** Returns the matching unpublish (a no-op if something newer has published since). */
export function publishActiveEditor(entry: ActiveEditor): () => void {
  current = entry;
  for (const l of listeners) l(current);
  return () => {
    if (current !== entry) return;
    current = null;
    for (const l of listeners) l(null);
  };
}

export function getActiveEditor(): ActiveEditor | null {
  return current;
}

export function subscribeActiveEditor(listener: (active: ActiveEditor | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
