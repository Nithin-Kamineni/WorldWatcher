/** Reopen the editor on the same project (Phase 9: after a snapshot restore the server holds a
 * different document and revision; the cleanest reload is to dispose the editor and open it again,
 * which re-downloads the document and tiles exactly like a fresh visit).
 *
 * EditorPage reads `useEditorReloadKey(projectId)` as a dependency of its open effect; bumping it
 * runs the effect's cleanup (dispose) and opens a fresh Editor. Tiny and dependency-free. */
import { useSyncExternalStore } from 'react';
import { getActiveEditor, subscribeActiveEditor } from '../../automation/activeEditor';
import type { Editor } from '../core/Editor';

const keys = new Map<string, number>();
const listeners = new Set<() => void>();

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useEditorReloadKey(projectId: string | undefined): number {
  return useSyncExternalStore(subscribe, () => (projectId ? (keys.get(projectId) ?? 0) : 0));
}

/** Ask the editor page to reopen `projectId`; resolves with the fresh editor once it is open and
 * drawing (rejects after `timeoutMs`). The caller must have saved: the old editor is disposed. */
export function requestEditorReload(projectId: string, timeoutMs = 90_000): Promise<Editor> {
  const old = getActiveEditor()?.editor ?? null;
  const done = new Promise<Editor>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error('The map did not reopen in time.'));
    }, timeoutMs);
    const off = subscribeActiveEditor((active) => {
      if (!active || active.editor.projectId !== projectId || active.editor === old) return;
      clearTimeout(timer);
      off();
      resolve(active.editor);
    });
  });
  keys.set(projectId, (keys.get(projectId) ?? 0) + 1);
  for (const l of listeners) l();
  return done;
}
