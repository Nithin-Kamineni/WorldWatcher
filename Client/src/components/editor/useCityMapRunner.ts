/** Plan 12 S12: the one run path for "Make city map" (a settlement pin) and "Make battle map" (a
 * generated building / point of interest), shared by the town card, the pin context menu, the
 * point-of-interest card and the building card.
 *
 * `cityMapIo` never navigates, so this does: the map on screen is saved first if it is dirty
 * (`openProject`), then the new project opens. The world / campaign and the EditorScene come from
 * the active editor the page publishes (`automation/activeEditor.ts`) - the same handle the
 * automation bridge uses - so a card deep in the inspector needs no props threaded down to it.
 * Failures go to `editor.notify(message, 'error')`; nothing throws to the caller. */
import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getActiveEditor } from '../../automation/activeEditor';
import type { Editor } from '../../editor/core/Editor';
import { makeBuildingBattleMap, makeCityMap, type CityMapProgress } from '../../editor/io/cityMapIo';
import { openProject } from './detailMapActions';

export interface CityMapRunner {
  /** What is running (`city:<pinId>` / `battle:<target>`), or null. */
  busy: string | null;
  /** The latest progress message of a running city map, if any. */
  message: string | null;
  makeCity(pinId: string): Promise<void>;
  makeBattle(target: string): Promise<void>;
}

function activeFor(editor: Editor) {
  const a = getActiveEditor();
  if (!a || a.editor !== editor) throw new Error('The map is not on screen yet - try again in a moment.');
  return a;
}

const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : String(e || 'Something went wrong'));

export function useCityMapRunner(editor: Editor): CityMapRunner {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const run = useCallback(
    async (key: string, fn: () => Promise<{ projectId: string; worldId: string }>, failure: string) => {
      if (busy) return;
      setBusy(key);
      setMessage(null);
      try {
        const res = await fn();
        await openProject(editor, navigate, res.worldId, res.projectId);
      } catch (e) {
        editor.notify(`${failure}: ${errorText(e)}`, 'error');
      } finally {
        setBusy(null);
        setMessage(null);
      }
    },
    [busy, editor, navigate],
  );

  const makeCity = useCallback(
    (pinId: string) =>
      run(
        `city:${pinId}`,
        () => {
          const a = activeFor(editor);
          return makeCityMap(editor, a.scene, { worldId: a.worldId, campaignId: a.campaignId }, pinId, (p: CityMapProgress) => setMessage(p.message || null));
        },
        'Could not make the city map',
      ),
    [editor, run],
  );

  const makeBattle = useCallback(
    (target: string) =>
      run(
        `battle:${target}`,
        () => {
          const a = activeFor(editor);
          return makeBuildingBattleMap(editor, { worldId: a.worldId, campaignId: a.campaignId }, target);
        },
        'Could not make the battle map',
      ),
    [editor, run],
  );

  return { busy, message, makeCity, makeBattle };
}
