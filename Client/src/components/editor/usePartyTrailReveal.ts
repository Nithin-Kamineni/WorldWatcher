/** Plan 12 S10 R8 / F2: when an ATLAS map opens, reveal on its Unexplored layer whatever the
 * party walked on it since the last time (the Atlas page's travel grows `state.party.trail`), one
 * undo step per campaign, then move that campaign's `revealedPoints` on. With nothing hidden on
 * the map the counter is still moved on, silently. Draws nothing else: the party token is the
 * Atlas page's.
 *
 * Runs once per opened editor; never throws (a malformed state, a failed request = skipped). */
import { useEffect } from 'react';
import { getTableState, listWorldTableStates, putTableState } from '../../api/resources/tableTop';
import type { Editor } from '../../editor/core/Editor';
import { findUnexploredLayer } from '../../editor/core/document/unexplored';
import { pendingPartyTrail, withRevealedPoints } from '../../editor/core/unexplored/partyTrail';
import { defaultRevealWidth, revealPartyTrail } from '../../editor/core/unexplored/revealShapes';

function somethingHidden(editor: Editor): boolean {
  const layer = findUnexploredLayer(editor.doc);
  const store = layer ? editor.raster.get(layer.id) : undefined;
  return !!layer && !!store && store.tileCount > 0 && !editor.rasterEditBlocker(layer.id);
}

export async function revealPartyTrails(editor: Editor, worldId: string, isLive: () => boolean): Promise<void> {
  const projectId = editor.projectId;
  const rows = await listWorldTableStates(worldId);
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isLive()) return;
    const pending = pendingPartyTrail(row?.state, projectId);
    if (!pending) continue;
    if (somethingHidden(editor)) {
      await editor.idle();
      if (!isLive()) return;
      const changed = await revealPartyTrail(editor, pending.points, defaultRevealWidth(editor.doc.canvas));
      if (changed) editor.notify(`Revealed the party's trail (${row.campaign_name || 'campaign'})`, 'info');
    }
    // Re-read just before writing, so a move made meanwhile on the Atlas page is not clobbered.
    const fresh = await getTableState(row.campaign_id);
    const next = withRevealedPoints(fresh?.state, projectId, pending.total);
    if (next) await putTableState(row.campaign_id, next);
  }
}

export function usePartyTrailReveal(editor: Editor, worldId: string, mode: 'atlas' | 'battlemap'): void {
  useEffect(() => {
    if (mode !== 'atlas' || editor.doc.mode !== 'atlas' || !worldId) return;
    let live = true;
    revealPartyTrails(editor, worldId, () => live).catch((e: unknown) => {
      console.warn('party trail reveal skipped', e);
    });
    return () => {
      live = false;
    };
  }, [editor, worldId, mode]);
}
