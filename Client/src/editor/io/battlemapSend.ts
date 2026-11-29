/** "Send to campaign map" and "Save to library" (Phase 7, Plan/05 §5.1; decisions 2, 3, 8).
 *
 * 1. Save first, so what is sent is what is saved.
 * 2. Render each floor at full size through the ordinary chunked export job (exporter.ts) with
 *    variant `floor` (a PNG + the play map's 512² WebP pyramid; no project column touched): the
 *    scene shows that floor only (`EditorScene.exportFloorId`), with editor-only layers (walls,
 *    lights, pins) and the night filters hidden (`hiddenForFloorRender`).
 * 3. POST the floors with the geometry and battle data computed here (core/battle/sendPayload.ts).
 *    A 409 (`SendConflictError`) carries the floors the map page changed; the caller asks Replace /
 *    Keep / Merge per floor and calls `postSend` again with the SAME renders - nothing re-renders.
 *
 * Renders are cached per editor while the document is unchanged (by identity), so a resend - or
 * a send followed by a library save - reuses them. */
import { getSendTarget, saveToLibrary, SendConflictError, sendToCampaignMap, type ApiLibrarySaveResult, type ApiSendResult, type SendChoice } from '../../api/resources/battlemapSend';
import type { SendToMapArgs } from '../core/automation/sendCommands';
import type { Editor } from '../core/Editor';
import { docFloors } from '../core/document/battle';
import type { MapProjectDoc } from '../core/document/types';
import { hiddenForFloorRender, sendFloors, suggestedLibraryTags, type FloorRender } from '../core/battle/sendPayload';
import { SEND_DEFAULT_GRID_SIZE } from '../core/battle/sendMath';
import type { EditorScene } from '../render/EditorScene';
import { exportMap } from './exporter';
import { useCampaignStore } from '../../store/useCampaignStore';

export interface SendProgress {
  phase: 'saving' | 'rendering' | 'sending' | 'done';
  /** 1-based floor being rendered, and how many. */
  floorIndex: number;
  floorCount: number;
  floorName: string | null;
  /** 0..1 over the whole operation. */
  progress: number;
  message: string;
}

const cache = new WeakMap<Editor, { doc: MapProjectDoc; renders: Map<string, FloorRender> }>();

async function saveAll(editor: Editor): Promise<void> {
  for (let i = 0; i < 4 && editor.dirty; i++) {
    if (editor.status === 'conflict') break;
    await editor.save();
  }
  if (editor.status === 'conflict') throw new Error('This map was changed in another tab - resolve that first, then send.');
  if (editor.dirty && editor.status === 'error') throw new Error(editor.lastError ?? 'Saving failed - try again once the map is saved.');
}

/** Render every floor (or reuse the renders of this exact document). */
export async function renderFloors(scene: EditorScene, editor: Editor, onProgress: (p: SendProgress) => void, signal: AbortSignal): Promise<Map<string, FloorRender>> {
  onProgress({ phase: 'saving', floorIndex: 0, floorCount: 0, floorName: null, progress: 0, message: 'Saving…' });
  await saveAll(editor);
  const doc = editor.doc;
  const hit = cache.get(editor);
  if (hit && hit.doc === doc) return hit.renders;
  const floors = docFloors(doc);
  const renders = new Map<string, FloorRender>();
  for (let i = 0; i < floors.length; i++) {
    const f = floors[i];
    if (signal.aborted) throw new DOMException('Send cancelled', 'AbortError');
    scene.exportFloorId = f.id;
    try {
      const res = await exportMap(
        scene,
        editor.projectId,
        doc.canvas,
        (p) =>
          onProgress({
            phase: 'rendering',
            floorIndex: i + 1,
            floorCount: floors.length,
            floorName: f.name,
            progress: 0.02 + ((i + p.progress) / floors.length) * 0.93,
            message: floors.length > 1 ? `${f.name}: ${p.message}` : p.message,
          }),
        signal,
        { variant: 'floor', hiddenLayers: hiddenForFloorRender(doc, f.id) },
      );
      renders.set(f.id, { assetId: res.assetId, width: res.width, height: res.height });
    } finally {
      scene.exportFloorId = null;
    }
  }
  cache.set(editor, { doc, renders });
  return renders;
}

export interface SendInput {
  campaignId: string;
  /** null = a new map. */
  mapId: string | null;
  mapName?: string;
  gridSize?: number;
  /** Per editor floor id; omitted = 'auto' (409 when the map page changed it). */
  choices?: Readonly<Record<string, SendChoice>>;
}

/** POST the send. Throws `SendConflictError` on a 409 (nothing was written). */
export async function postSend(editor: Editor, renders: ReadonlyMap<string, FloorRender>, input: SendInput): Promise<ApiSendResult> {
  const result = await sendToCampaignMap(editor.projectId, {
    campaign_id: input.campaignId,
    map_id: input.mapId,
    map_name: input.mapName ?? editor.name,
    grid_size: input.gridSize ?? SEND_DEFAULT_GRID_SIZE,
    floors: sendFloors(editor.doc, renders, { gridSize: input.gridSize, choices: input.choices }),
  });
  // The campaign's loaded map list doesn't have a map this send created (or its new floors): drop
  // it, or "Open map" lands on a map page that can't find the map and falls back to the list.
  useCampaignStore.getState().invalidateCampaignMaps(result.map.campaign_id ?? input.campaignId);
  return result;
}

export async function sendToMap(scene: EditorScene, editor: Editor, input: SendInput, onProgress: (p: SendProgress) => void, signal: AbortSignal): Promise<{ result: ApiSendResult; renders: Map<string, FloorRender> }> {
  const renders = await renderFloors(scene, editor, onProgress, signal);
  const n = renders.size;
  onProgress({ phase: 'sending', floorIndex: n, floorCount: n, floorName: null, progress: 0.97, message: 'Updating the campaign map…' });
  const result = await postSend(editor, renders, input);
  onProgress({ phase: 'done', floorIndex: n, floorCount: n, floorName: null, progress: 1, message: result.created_map ? 'Map created' : 'Map updated' });
  return { result, renders };
}

export interface LibraryInput {
  name: string;
  description?: string | null;
  tags: string[];
  gridSize?: number;
}

export async function saveMapToLibrary(scene: EditorScene, editor: Editor, input: LibraryInput, onProgress: (p: SendProgress) => void, signal: AbortSignal): Promise<ApiLibrarySaveResult> {
  const renders = await renderFloors(scene, editor, onProgress, signal);
  const n = renders.size;
  onProgress({ phase: 'sending', floorIndex: n, floorCount: n, floorName: null, progress: 0.97, message: 'Saving to the map library…' });
  const gridSize = input.gridSize ?? SEND_DEFAULT_GRID_SIZE;
  const res = await saveToLibrary(editor.projectId, {
    name: input.name,
    description: input.description ?? null,
    tags: input.tags,
    grid_size: gridSize,
    floors: sendFloors(editor.doc, renders, { gridSize }),
  });
  onProgress({ phase: 'done', floorIndex: n, floorCount: n, floorName: null, progress: 1, message: res.created ? 'Added to the library' : 'Library map updated' });
  return res;
}

// ------------------------------------------------------------------------------ automation

/** `project.sendToMap` (core/automation/sendCommands.ts): the dialog's defaults without the dialog. */
export async function sendForAutomation(
  scene: EditorScene,
  editor: Editor,
  projectCampaignId: string | null,
  args: SendToMapArgs,
  onProgress: (p: SendProgress) => void,
): Promise<Record<string, unknown>> {
  const campaignId = args.campaignId ?? projectCampaignId;
  if (!campaignId) throw new Error('This battlemap has no campaign - pass campaignId.');
  let mapId: string | null = args.newMap ? null : (args.mapId ?? null);
  let gridSize = args.gridSize;
  if (!args.newMap && args.mapId === undefined) {
    const t = await getSendTarget(editor.projectId, campaignId);
    mapId = t.linked_map?.id ?? null;
    gridSize ??= t.linked_map?.grid_size;
  }
  const choices: Record<string, SendChoice> = {};
  if (args.choice) for (const f of docFloors(editor.doc)) choices[f.id] = args.choice;
  Object.assign(choices, args.choices ?? {});
  const renders = await renderFloors(scene, editor, onProgress, new AbortController().signal);
  try {
    const r = await postSend(editor, renders, { campaignId, mapId, mapName: args.mapName, gridSize, choices });
    return {
      status: 'ok',
      mapId: r.map.id,
      campaignId: r.map.campaign_id,
      createdMap: r.created_map,
      floors: r.floors.map((f) => ({ id: f.id, name: f.name, editorFloorId: (f.raw_data as Record<string, unknown> | null)?.editorFloorId ?? null, assetId: f.background_asset_id })),
      createdFloors: r.created_floors,
      keptFloors: r.kept_floors,
      gridSize: r.map.grid_size,
    };
  } catch (e) {
    if (e instanceof SendConflictError) return { status: 'conflict', conflicts: e.conflicts };
    throw e;
  }
}

/** `project.saveToLibrary`: suggested tags (+ `addTags`) unless `tags` is given. */
export async function libraryForAutomation(
  scene: EditorScene,
  editor: Editor,
  args: { name?: string; description?: string; tags?: string[]; addTags?: string[]; gridSize?: number },
  onProgress: (p: SendProgress) => void,
): Promise<Record<string, unknown>> {
  const tags = [...new Set([...(args.tags ?? suggestedLibraryTags(editor.doc)), ...(args.addTags ?? [])])];
  const r = await saveMapToLibrary(scene, editor, { name: args.name ?? editor.name, description: args.description ?? null, tags, gridSize: args.gridSize }, onProgress, new AbortController().signal);
  return { mapId: r.map.id, created: r.created, name: r.map.name, tags: r.map.tags ?? [], floors: r.map.floors.map((f) => ({ id: f.id, name: f.name })) };
}
