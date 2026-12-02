/** "Part of my world" sync (Plan 12 S5), what the Map menu runs: Update from parent, Push to
 * parent…, and the busy state they share. The dialog is ParentSyncDialog.tsx (a .tsx that exports
 * only components, for Fast Refresh); the work is editor/io/parentSyncIo.ts. */
import { useSyncExternalStore } from 'react';
import type { Editor } from '../../editor/core/Editor';
import { planIsEmpty } from '../../editor/core/atlas/parentSync';
import { exclusive, flowDown, planPushUp, requestParentSyncDialog } from '../../editor/io/parentSyncIo';

const busy = new WeakMap<Editor, string>();
const listeners = new Set<() => void>();
let version = 0;
const bump = () => {
  version++;
  for (const fn of listeners) fn();
};

/** What the sync is doing for this editor right now ("Reading the map above…"), or null. */
export function useParentSyncBusy(editor: Editor): string | null {
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => version,
  );
  return busy.get(editor) ?? null;
}

async function withBusy<T>(editor: Editor, message: string, work: () => Promise<T>): Promise<T> {
  busy.set(editor, message);
  bump();
  try {
    return await exclusive(editor, work);
  } finally {
    busy.delete(editor);
    bump();
  }
}

/** Map menu > "Update from parent": bring the parent's saved edits down now (one undo step). */
export async function pullFromParent(editor: Editor): Promise<void> {
  try {
    const out = await withBusy(editor, 'Reading the map above…', () => flowDown(editor));
    if (out.established) editor.notify(`Linked to ${out.parentName}: from now on its edits come down here, and yours go up.`, 'success');
    else if (out.changed) editor.notify(`Updated from ${out.parentName}${out.kept ? ` - kept your own version in ${out.kept} place${out.kept === 1 ? '' : 's'}` : ''} (one undo step).`, 'success');
    else editor.notify(`Nothing new on ${out.parentName}${out.kept ? ` - you changed the same ${out.kept === 1 ? 'spot' : 'spots'} here, so yours stay` : ''}.`, 'info');
  } catch (e) {
    editor.notify(`Could not update from the map above: ${e instanceof Error ? e.message : String(e)}`, 'error');
  }
}

/** Map menu > "Push to parent…": work out what would go up, then let the DM confirm it in the
 * dialog (clashes or not). Saves first, so the push sees what is on screen. */
export async function openPushDialog(editor: Editor): Promise<void> {
  try {
    if (editor.dirty) await editor.save();
    const plan = await withBusy(editor, 'Working out what changed…', () => planPushUp(editor));
    if (planIsEmpty(plan)) {
      editor.notify(editor.doc.parent?.sync ? 'Nothing to push - the maps above already have your edits.' : 'Nothing to push yet. Edits you make from now on can go up.', 'info');
      // A child without a base gets one now, so the next push knows what changed.
      if (!editor.doc.parent?.sync) await withBusy(editor, 'Linking…', () => flowDown(editor));
      return;
    }
    requestParentSyncDialog({ editor, plan, auto: false });
  } catch (e) {
    editor.notify(`Could not read the maps above: ${e instanceof Error ? e.message : String(e)}`, 'error');
  }
}
