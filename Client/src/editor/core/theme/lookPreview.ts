/** A live, NOT-yet-committed look change - a Look-panel slider being dragged (S1: no React state
 * and no history entry per pointer move). The panel writes here on every move and commits one
 * `editor.patch` on release; the scene reads it once per frame by identity.
 *
 * Keyed by editor object so two open editors (tests) never see each other's preview. Pure. */
import type { LookOverrides } from './types';

const previews = new WeakMap<object, LookOverrides>();

export function setLookPreview(editor: object, preview: LookOverrides | null): void {
  if (preview && Object.keys(preview).length) previews.set(editor, preview);
  else previews.delete(editor);
}

export function getLookPreview(editor: object): LookOverrides | null {
  return previews.get(editor) ?? null;
}
