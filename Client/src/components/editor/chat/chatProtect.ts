/** The map chat's Protect land switch and scope guard, on the editor side (Plan 12 S1, NM2).
 *
 * The switch is per map, persisted in `useEditorUiStore.chatProtectLand`; a map with no entry is
 * ON once it has land (the land layer holds any tile) - the moment there is something to lose.
 * The rules themselves are pure (editor/core/chat/planScope.ts); this file only reads the store,
 * the editor and the registry. */
import type { Editor } from '../../../editor/core/Editor';
import { allLayers } from '../../../editor/core/document/createDocument';
import { protectedScopes, type ProtectedScopes, type WritesLookup } from '../../../editor/core/chat/planScope';
import { useEditorUiStore } from '../../../store/useEditorUiStore';
import { paletteRegistry } from '../paletteRun';

/** Whether the map has any land yet (cheap: the land store's tile count). */
export function mapHasLand(editor: Editor): boolean {
  const land = allLayers(editor.doc).find((l) => l.kind === 'land');
  return !!land && (editor.raster.get(land.id)?.tileCount ?? 0) > 0;
}

/** The switch as it applies now: the DM's choice for this map, else on when it has land. */
export function protectLandOn(editor: Editor, stored: Record<string, boolean> = useEditorUiStore.getState().chatProtectLand): boolean {
  const v = stored[editor.projectId];
  return typeof v === 'boolean' ? v : mapHasLand(editor);
}

export function setProtectLand(editor: Editor, on: boolean): void {
  useEditorUiStore.getState().setChatProtectLand(editor.projectId, on);
}

/** What the chat may not write right now: Protect land, and scopes whose layers are all locked. */
export function chatProtectedScopes(editor: Editor): ProtectedScopes {
  return protectedScopes({ protectLand: protectLandOn(editor), layers: allLayers(editor.doc) });
}

/** The guard for ONE plan preview. The default ("on once the map has land") is read when the plan
 * arrives and kept for that preview: a plan that itself raises the land must not lock its own land
 * step half-way through (re-ticking it, a replay after an untick). The DM's explicit choice and the
 * layer locks are still read live. */
export function chatScopeFor(editor: Editor): { writesOf: WritesLookup; protectedNow: () => ProtectedScopes } {
  const hadLand = mapHasLand(editor);
  return {
    writesOf: chatWritesOf,
    protectedNow: () => {
      const v = useEditorUiStore.getState().chatProtectLand[editor.projectId];
      return protectedScopes({ protectLand: typeof v === 'boolean' ? v : hadLand, layers: allLayers(editor.doc) });
    },
  };
}

/** What a command call writes, from the app's registry (the same one the plan runs through). */
export const chatWritesOf: WritesLookup = (name, args) => paletteRegistry().writesOf(name, args);
