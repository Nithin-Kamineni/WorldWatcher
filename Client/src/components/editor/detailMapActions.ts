/** Detail maps: the per-editor UI state, and what the Map menu's "Detail maps" section runs.
 *
 * Split out of EditorDetailMaps.tsx in Plan/11 UI1 for the reason theme/layout.ts gives: a .tsx
 * file that exports a component AND a hook or a constant is what React Fast Refresh cannot
 * handle (oxlint react(only-export-components)). The components stayed there; the state and the
 * actions are here, where they are also easier to read without the dialog markup around them. */
import { useState, useSyncExternalStore } from 'react';
import type { Editor } from '../../editor/core/Editor';
import type { AreaBox } from '../../editor/core/atlas/areaPicker';
import type { DetailResolution } from '../../editor/core/atlas/detailRect';
import type { RungId } from '../../editor/core/atlas/scaleLadder';
import { hideGlobe } from '../../editor/core/globe/globeState';
import { repullTerrain, type DetailProgress } from '../../editor/io/detailMapIo';
import { editorPath } from '../../routes/paths';

/** Plan 12 S5: the "Make a map of an area" picker (components/editor/partOfWorld/). */
export interface DetailUi {
  /** The picker is open (the glass bar, the box, the card). */
  picking: boolean;
  /** The box (editor/core/atlas/areaPicker.ts): centre in parent px, size in km (px without a
   * scale). Null until a chip is picked or a box drawn. */
  box: AreaBox | null;
  /** "I'm making a..." - null until picked (the card then names the best match). */
  kind: RungId | null;
  /** F20 comparison: 'auto' = the place closest in size, 'none' = hidden, else a REAL_PLACES id. */
  place: string;
  /** Flat maps only: the child's size (a globe child's size comes from the kind). */
  resolution: DetailResolution;
  /** Children changed (a map was just created): the host refetches. */
  childrenVersion: number;
  version: number;
}

const states = new WeakMap<object, DetailUi>();
const listeners = new WeakMap<object, Set<() => void>>();

export function detailUi(editor: object): DetailUi {
  let s = states.get(editor);
  if (!s) states.set(editor, (s = { picking: false, box: null, kind: null, place: 'auto', resolution: '8k', childrenVersion: 0, version: 0 }));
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

/** Open the area picker (the Map menu's "Detail map from selection…"; the automation path is its
 * own command). The picker works on the FLAT view: its box, handles and comparison outline are
 * screen-space SVG through the flat camera, and dragging a box across a 3D globe would need every
 * hit test re-projected for little gain - so a showing globe steps back to Flat here. */
export function startDetailCrop(editor: Editor): void {
  editor.setTool('select');
  hideGlobe(editor);
  updateDetailUi(editor, { picking: true, box: null, kind: null, place: 'auto' });
}

export function cancelDetailPicker(editor: object): void {
  updateDetailUi(editor, { picking: false, box: null });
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
