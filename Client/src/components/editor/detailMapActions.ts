/** Detail maps: the per-editor UI state, and what the Map menu's "Detail maps" section runs.
 *
 * Split out of EditorDetailMaps.tsx in Plan/11 UI1 for the reason theme/layout.ts gives: a .tsx
 * file that exports a component AND a hook or a constant is what React Fast Refresh cannot
 * handle (oxlint react(only-export-components)). The components stayed there; the state and the
 * actions are here, where they are also easier to read without the dialog markup around them. */
import { useState, useSyncExternalStore } from 'react';
import type { Editor } from '../../editor/core/Editor';
import type { Rect } from '../../editor/core/atlas/detailRect';
import { repullTerrain, type DetailProgress } from '../../editor/io/detailMapIo';
import { editorPath } from '../../routes/paths';

export interface DetailUi {
  cropping: boolean;
  /** The crop being dragged / confirmed, parent image px. */
  rect: Rect | null;
  dialog: boolean;
  /** Children changed (a map was just created): the host refetches. */
  childrenVersion: number;
  version: number;
}

const states = new WeakMap<object, DetailUi>();
const listeners = new WeakMap<object, Set<() => void>>();

export function detailUi(editor: object): DetailUi {
  let s = states.get(editor);
  if (!s) states.set(editor, (s = { cropping: false, rect: null, dialog: false, childrenVersion: 0, version: 0 }));
  return s;
}

export function updateDetailUi(editor: object, patch: Partial<Omit<DetailUi, 'version'>>): void {
  const s = detailUi(editor);
  Object.assign(s, patch);
  s.version++;
  for (const fn of listeners.get(editor) ?? []) fn();
}

export function useDetailUi(editor: object): DetailUi {
  useSyncExternalStore(
    (cb) => {
      let set = listeners.get(editor);
      if (!set) listeners.set(editor, (set = new Set()));
      set.add(cb);
      return () => set.delete(cb);
    },
    () => detailUi(editor).version,
  );
  return detailUi(editor);
}

/** Start the crop drag (the Map menu's item; the automation path is its own command). */
export function startDetailCrop(editor: Editor): void {
  editor.setTool('select');
  updateDetailUi(editor, { cropping: true, rect: null, dialog: false });
}

/** Save, then go to another project's editor. */
export async function openProject(editor: Editor, navigate: (to: string) => void, worldId: string, projectId: string): Promise<void> {
  if (editor.dirty) await editor.save();
  navigate(editorPath(worldId, projectId));
}

export interface DetailMapActions {
  hasParent: boolean;
  /** The re-pull's progress while one runs: the caller shows it (the Map menu's item). */
  progress: DetailProgress | null;
  fromSelection(): void;
  openParent(): void;
  repull(): void;
}

/** The detail-map operations, for whoever shows them (Plan/11 §3.2: the Map menu's "Detail maps"
 * section, which replaced the top bar's own Detail map ▾). The item test ids moved with the
 * items; this owns only the work and the re-pull's progress. */
export function useDetailMapActions(
  editor: Editor,
  navigate: (to: string) => void,
  worldId: string,
  onNotice: (msg: string, severity?: 'success' | 'info' | 'warning' | 'error') => void,
): DetailMapActions {
  const [progress, setProgress] = useState<DetailProgress | null>(null);
  const parent = editor.doc.parent;
  const atlas = editor.doc.mode === 'atlas';
  return {
    hasParent: atlas && !!parent,
    progress,
    fromSelection: () => startDetailCrop(editor),
    openParent: () => {
      if (parent) void openProject(editor, navigate, worldId, parent.projectId);
    },
    repull: () => {
      setProgress({ phase: 'terrain', progress: 0, message: 'Reading the parent map…' });
      void (async () => {
        try {
          const n = await repullTerrain(editor, setProgress);
          onNotice(n ? 'Terrain re-pulled from the parent map (one undo step).' : 'The terrain already matches the parent map.', 'success');
        } catch (e) {
          onNotice(`Could not re-pull the terrain: ${e instanceof Error ? e.message : String(e)}`, 'error');
        } finally {
          setProgress(null);
        }
      })();
    },
  };
}
