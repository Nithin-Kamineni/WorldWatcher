import { createContext, useContext, useSyncExternalStore } from 'react';
import type { Editor } from '../../editor/core/Editor';

/** The open editor, for every chrome component (Plan/04 §3.1 `useEngineSelector`). */
export const EditorContext = createContext<Editor | null>(null);

export function useEditor(): Editor {
  const editor = useContext(EditorContext);
  if (!editor) throw new Error('useEditor outside an EditorContext');
  return editor;
}

/** Re-render when the editor notifies - at most once per animation frame, because the editor
 * batches its notifications (Editor.emit). Read what you need from the editor in render. */
export function useEditorVersion(): number {
  const editor = useEditor();
  return useSyncExternalStore(
    (cb) => editor.subscribe(cb),
    editor.getVersion,
    editor.getVersion,
  );
}
