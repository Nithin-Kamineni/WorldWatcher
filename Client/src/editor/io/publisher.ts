/** Publish an atlas map (Phase 8, decided 8R): the GM render + the player render, through the
 * ordinary export pipeline (exporter.ts), plus "published at revision N" on the server
 * (`Server/app/services/map_publish.py`).
 *
 * 1. Save first: a publish renders what is SAVED, so the revision it records is honest.
 * 2. Render keys (core/atlas/renderKey.ts) vs the server's publish state -> a plan
 *    (core/atlas/publishPlan.ts): render what changed, stamp what didn't. A pin-only session
 *    costs one request.
 * 3. Each render is one export job with a `variant`. The player pass hides every GM-only layer
 *    (EditorScene.exportHiddenLayers) and draws the Unexplored blackout opaque (Plan/10 GLB2,
 *    EditorScene.exportUnexplored); pins and trace images are never in any render (the scene
 *    hides them for every region render).
 *
 * `wait: false` (leaving the editor) resolves once every chunk is uploaded: the backend encodes,
 * builds the pyramid, sets the column and broadcasts `project-published` on its own, so the
 * Atlas viewer swaps the picture when it is ready. */
import { getPublishState, stampPublish, type ApiPublishState } from '../../api/resources/mapPublish';
import type { Editor } from '../core/Editor';
import { planPublish, type PublishStep, type PublishVariant } from '../core/atlas/publishPlan';
import { gmOnlyRenderedLayerIds, renderKeys } from '../core/atlas/renderKey';
import type { EditorScene } from '../render/EditorScene';
import { exportMap, type ExportProgress } from './exporter';

export interface PublishProgress {
  /** The render pass running: 'gm' / 'player' / 'both' (one pass, no GM-only layer). */
  pass: PublishVariant | null;
  /** 1-based pass index and how many render passes this publish has. */
  passIndex: number;
  passCount: number;
  phase: ExportProgress['phase'] | 'saving' | 'checking' | 'stamping';
  /** 0..1 over the whole publish. */
  progress: number;
  message: string;
}

export interface PublishOutcome {
  steps: PublishStep[];
  /** Asset ids after the publish; a render that didn't wait for the server reports the old id. */
  renderedAssetId: string | null;
  playerAssetId: string | null;
  /** Render passes still being encoded by the backend (`wait: false`). */
  pending: boolean;
  revision: number;
  ms: number;
}

export const PASS_LABEL: Record<PublishVariant, string> = { gm: 'GM map', player: 'Player map', both: 'Map' };

/** Save until nothing is dirty (a save that lands while edits keep coming saves again). */
async function saveAll(editor: Editor): Promise<void> {
  for (let i = 0; i < 4 && editor.dirty; i++) {
    if (editor.status === 'conflict') break;
    await editor.save();
  }
  if (editor.status === 'conflict') throw new Error('This map was changed in another tab - resolve that first, then publish.');
  if (editor.dirty && editor.status === 'error') throw new Error(editor.lastError ?? 'Saving failed - publish again once the map is saved.');
}

export async function publishMap(
  scene: EditorScene,
  editor: Editor,
  onProgress: (p: PublishProgress) => void,
  signal: AbortSignal,
  opts: { wait?: boolean; force?: boolean } = {},
): Promise<PublishOutcome> {
  const t0 = performance.now();
  const wait = opts.wait !== false;
  onProgress({ pass: null, passIndex: 0, passCount: 0, phase: 'saving', progress: 0, message: 'Saving…' });
  await saveAll(editor);
  if (signal.aborted) throw new DOMException('Publish cancelled', 'AbortError');
  onProgress({ pass: null, passIndex: 0, passCount: 0, phase: 'checking', progress: 0.01, message: 'Checking what changed…' });
  const doc = editor.doc;
  const revision = editor.revision;
  const keys = renderKeys(doc);
  let state: ApiPublishState = await getPublishState(editor.projectId);
  const steps = planPublish(keys, state, revision, { force: opts.force });
  const renders = steps.filter((s) => s.kind === 'render');
  const hidden = gmOnlyRenderedLayerIds(doc);
  let pending = false;
  let renderedAssetId = state.rendered_asset_id;
  let playerAssetId = state.player_asset_id;
  let passIndex = 0;
  for (const step of steps) {
    if (signal.aborted) throw new DOMException('Publish cancelled', 'AbortError');
    if (step.kind === 'stamp') {
      onProgress({ pass: null, passIndex, passCount: renders.length, phase: 'stamping', progress: renders.length ? passIndex / renders.length : 0.9, message: 'Marking the published map current…' });
      state = await stampPublish(editor.projectId, {
        variant: step.variant,
        revision,
        render_key: step.variant === 'player' ? keys.player : keys.gm,
        ...(step.variant === 'both' ? { player_render_key: keys.player } : {}),
      });
      renderedAssetId = state.rendered_asset_id;
      playerAssetId = state.player_asset_id;
      continue;
    }
    const index = passIndex++;
    const variant = step.variant;
    const res = await exportMap(
      scene,
      editor.projectId,
      doc.canvas,
      (p) =>
        onProgress({
          pass: variant,
          passIndex: index + 1,
          passCount: renders.length,
          phase: p.phase,
          progress: (index + p.progress) / renders.length,
          message: p.message,
        }),
      signal,
      {
        variant,
        hiddenLayers: variant === 'player' ? hidden : undefined,
        // Plan/10 GLB2: the player render draws the blackout opaque; the GM render leaves it out
        // (`both` only happens when nothing is unexplored).
        unexplored: variant === 'player' ? 'player' : 'hidden',
        publish: {
          revision,
          renderKey: variant === 'player' ? keys.player : keys.gm,
          ...(variant === 'both' ? { playerRenderKey: keys.player } : {}),
        },
        waitForServer: wait,
      },
    );
    if (res.pending) pending = true;
    else {
      if (variant !== 'player') renderedAssetId = res.assetId;
      if (variant !== 'gm') playerAssetId = res.assetId;
    }
  }
  onProgress({ pass: null, passIndex, passCount: renders.length, phase: 'done', progress: 1, message: steps.length ? 'Published' : 'Already up to date' });
  return { steps, renderedAssetId, playerAssetId, pending, revision, ms: performance.now() - t0 };
}

/** Is the map behind its last publish? `render` = the picture changed; `stamp` = only the
 * revision moved (pins). Null when the state could not be read. For the editor's chip. */
export async function publishStatus(editor: Editor): Promise<{ render: boolean; stamp: boolean; state: ApiPublishState } | null> {
  try {
    const state = await getPublishState(editor.projectId);
    const steps = planPublish(renderKeys(editor.doc), state, editor.revision);
    return { render: steps.some((s) => s.kind === 'render'), stamp: steps.some((s) => s.kind === 'stamp'), state };
  } catch {
    return null;
  }
}
