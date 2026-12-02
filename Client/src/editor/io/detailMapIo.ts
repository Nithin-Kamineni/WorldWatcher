/** Detail maps, the browser half (Phase 8, 10R): create a child project from a crop of the open
 * map, and re-pull the child's terrain from its parent. The pure parts (document, rect maths,
 * resampling) are editor/core/atlas/detailMap.ts, detailRect.ts and detailResample.ts.
 *
 * Create: resample every land / freshwater / paint store of the OPEN editor (its live tiles, so
 * unsaved strokes come along) in the resample worker, render the crop through
 * `EditorScene.renderRegion` (the robust choice over cropping `rendered_asset_id` server-side:
 * that render can be stale or missing, the live scene never is) and upload it as the child's trace
 * image, then POST the project, PUT its tiles and PATCH the document that names them.
 *
 * Re-pull: read the parent's SAVED document + tiles from the server, resample them again and
 * replace the child's stores as ONE undo step; vectors / objects / labels untouched. */
import { createMapProject, fetchTiles, getMapProject, missingTiles, patchMapProject, putTile } from '../../api/resources/mapProjects';
import { uploadAsset } from '../../api/resources/assets';
import { apiMapProjectToSummary } from '../../api/adapters';
import { useMapProjectStore } from '../../store/useMapProjectStore';
import type { Editor } from '../core/Editor';
import type { EditorScene } from '../render/EditorScene';
import { buildDetailDocument, repullTargets, resampledRasterIds, resampleJobFor, tileRefsByRaster, withTrace } from '../core/atlas/detailMap';
import { clampRect, type DetailResolution, type Rect } from '../core/atlas/detailRect';
import { runResample } from '../core/atlas/detailResample';
import type { GlobeFrame } from '../core/atlas/geoFrame';
import type { ChildMode, RungId } from '../core/atlas/scaleLadder';
import { encodeTile, inflateTile } from '../core/raster/tileCodec';
import { rasterOwner } from '../core/document/rasterIds';
import { migrate } from '../core/document/migrate';
import { TRACE_ASSET_TYPE } from '../core/overlay/traceActions';
import { allLayers } from '../core/document/createDocument';
import type { TileRef } from '../core/document/types';

export interface DetailProgress {
  phase: 'terrain' | 'trace' | 'saving' | 'done';
  progress: number;
  message: string;
}

export interface CreateDetailInput {
  /** The parent-px box (for a framed child: `frameBounds(frame)`). */
  rect: Rect;
  name: string;
  resolution: DetailResolution;
  /** Plan 12 S5: a globe parent's re-centred frame (atlas/geoFrame.ts); the child's size is then
   * `frame.childWidth` x `frame.childHeight` and `resolution` is ignored. */
  frame?: GlobeFrame;
  /** How the child is made (atlas/scaleLadder.ts modeForZoom); default 'resample'. */
  mode?: ChildMode;
  /** What the DM said they are making ("I'm making a..."). */
  kind?: RungId;
}

/** Longest side of the parent render stored as the child's trace image. */
export const TRACE_MAX_EDGE = 4096;
const CHUNK = 2048;

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** Render the crop at 1:1 in chunks and box-downsample by an integer factor so the long edge is
 * <= TRACE_MAX_EDGE. Pin layers are hidden (pin GROUPS are copied, a picture of pins is not). */
async function renderCrop(scene: EditorScene, editor: Editor, rect: Rect): Promise<{ blob: Blob; width: number; height: number }> {
  await scene.fieldSettled();
  await scene.look?.settled();
  await Promise.all([scene.texturePaint.settled(), scene.objects.settled(), scene.paths.settled(), scene.shapes.settled(), scene.regions.settled(), scene.labels.settled(), scene.overlays.settled()]);
  const f = Math.max(1, Math.ceil(Math.max(rect.width, rect.height) / TRACE_MAX_EDGE));
  const ow = Math.max(1, Math.floor(rect.width / f));
  const oh = Math.max(1, Math.floor(rect.height / f));
  const out = new Uint8ClampedArray(ow * oh * 4);
  const pinLayers = new Set(allLayers(editor.doc).filter((l) => l.kind === 'pins').map((l) => l.id));
  const step = CHUNK - (CHUNK % f);
  for (let y = 0; y < oh * f; y += step) {
    for (let x = 0; x < ow * f; x += step) {
      const w = Math.min(step, ow * f - x);
      const h = Math.min(step, oh * f - y);
      scene.exportHiddenLayers = pinLayers;
      let px: Uint8Array;
      try {
        px = scene.renderRegion(rect.x + x, rect.y + y, w, h);
      } finally {
        scene.exportHiddenLayers = null;
      }
      const n = f * f;
      for (let by = 0; by < h / f; by++) {
        for (let bx = 0; bx < w / f; bx++) {
          let r = 0;
          let g = 0;
          let b = 0;
          let a = 0;
          for (let j = 0; j < f; j++) {
            let i = ((by * f + j) * w + bx * f) * 4;
            for (let k = 0; k < f; k++, i += 4) {
              r += px[i];
              g += px[i + 1];
              b += px[i + 2];
              a += px[i + 3];
            }
          }
          const o = ((y / f + by) * ow + x / f + bx) * 4;
          out[o] = (r + (n >> 1)) / n;
          out[o + 1] = (g + (n >> 1)) / n;
          out[o + 2] = (b + (n >> 1)) / n;
          out[o + 3] = (a + (n >> 1)) / n;
        }
      }
      await nextFrame();
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = ow;
  canvas.height = oh;
  canvas.getContext('2d')!.putImageData(new ImageData(out, ow, oh), 0, 0);
  const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the parent render'))), 'image/png'));
  return { blob, width: ow, height: oh };
}

/** Make the child project. Resolves its id (and the row lands in the project store). */
export async function createDetailMap(
  editor: Editor,
  scene: EditorScene,
  ctx: { worldId: string; campaignId: string | null },
  input: CreateDetailInput,
  onProgress: (p: DetailProgress) => void = () => undefined,
): Promise<{ projectId: string; width: number; height: number }> {
  if (editor.doc.mode !== 'atlas') throw new Error('Detail maps are made from atlas maps.');
  const name = input.name.trim() || `${editor.name} detail`;
  await editor.idle();
  const rect = clampRect(input.rect, editor.doc.canvas);
  const plan = buildDetailDocument(editor.doc, editor.projectId, rect, input.resolution);

  // Terrain: every resampled store of the open editor, its live tiles.
  const ids = resampledRasterIds(editor.doc, [...editor.raster.keys()]);
  const refs: TileRef[] = [];
  const blobs = new Map<string, Uint8Array>();
  let i = 0;
  for (const { rasterId, layer } of ids) {
    onProgress({ phase: 'terrain', progress: (0.6 * i) / Math.max(1, ids.length), message: `Resampling ${layer.name}…` });
    i++;
    const store = editor.raster.get(rasterId);
    if (!store || !store.tileCount) continue;
    const job = resampleJobFor(editor.doc, layer, rect, plan.child, new Map(store.entries()));
    const tiles = await runResample(job);
    for (const [key, raw] of tiles) {
      const enc = await encodeTile(raw);
      if (!enc.bytes || !enc.hash) continue;
      blobs.set(enc.hash, enc.bytes);
      refs.push({ layer: rasterId, key, hash: enc.hash });
    }
  }

  onProgress({ phase: 'trace', progress: 0.65, message: 'Rendering the parent map for the trace…' });
  const shot = await renderCrop(scene, editor, rect);
  const asset = await uploadAsset(new File([shot.blob], `${name.replace(/[^\w.-]+/g, '_')}-parent.png`, { type: 'image/png' }), TRACE_ASSET_TYPE);
  const doc = withTrace(plan, asset.id, shot.width, shot.height);

  onProgress({ phase: 'saving', progress: 0.8, message: 'Creating the detail map…' });
  const created = await createMapProject({
    world_id: ctx.worldId,
    campaign_id: ctx.campaignId,
    parent_project_id: editor.projectId,
    mode: 'atlas',
    name,
    width: plan.child.width,
    height: plan.child.height,
    document: { ...doc, raster: { ...doc.raster, tiles: [] } },
  });
  const missing = await missingTiles(created.id, [...blobs.keys()]);
  let put = 0;
  for (const h of missing) {
    await putTile(created.id, h, blobs.get(h)!);
    put++;
    if (put % 8 === 0) onProgress({ phase: 'saving', progress: 0.8 + (0.15 * put) / missing.length, message: `Saving tiles ${put} / ${missing.length}` });
  }
  const saved = await patchMapProject(created.id, created.revision, { document: { ...doc, raster: { ...doc.raster, tiles: refs } } });
  useMapProjectStore.getState().upsert(apiMapProjectToSummary(saved));
  onProgress({ phase: 'done', progress: 1, message: 'Detail map created' });
  return { projectId: saved.id, width: plan.child.width, height: plan.child.height };
}

/** "Re-pull terrain from parent": ONE undo step. Resolves the number of stores that changed. */
export async function repullTerrain(editor: Editor, onProgress: (p: DetailProgress) => void = () => undefined): Promise<number> {
  const link = editor.doc.parent;
  if (!link) throw new Error('This map is not a detail map (it has no parent).');
  onProgress({ phase: 'terrain', progress: 0, message: 'Reading the parent map…' });
  const p = await getMapProject(link.projectId);
  const parentDoc = migrate(p.document);
  const byRaster = tileRefsByRaster(parentDoc.raster.tiles);
  const child = { width: editor.doc.canvas.width, height: editor.doc.canvas.height };
  const targets = repullTargets(parentDoc, editor.doc, byRaster.keys(), editor.raster.keys());
  const wanted = targets.flatMap((t) => (byRaster.get(t.rasterId) ?? []).map((r) => r.hash));
  const bytes = await fetchTiles(link.projectId, [...new Set(wanted)]);
  const results = new Map<string, Map<number, Uint8Array>>();
  let i = 0;
  for (const t of targets) {
    onProgress({ phase: 'terrain', progress: 0.1 + (0.8 * i++) / Math.max(1, targets.length), message: `Resampling ${t.childLayer.name}…` });
    const tiles = new Map<number, Uint8Array>();
    for (const ref of byRaster.get(t.rasterId) ?? []) {
      const b = bytes.get(ref.hash);
      if (b) tiles.set(ref.key, inflateTile(b));
    }
    const job = resampleJobFor(parentDoc, t.parentLayer!, link.rect, child, tiles);
    results.set(t.rasterId, new Map(tiles.size ? await runResample(job) : []));
  }

  // Apply: one editRasterMulti per layer, all inside one history group.
  const label = 'Re-pull terrain from parent';
  const byLayer = new Map<string, string[]>();
  for (const rid of results.keys()) {
    const owner = rasterOwner(rid);
    byLayer.set(owner, [...(byLayer.get(owner) ?? []), rid]);
  }
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  let changed = 0;
  try {
    for (const [layerId, rids] of byLayer) {
      const ok = await editor.editRasterMulti(layerId, label, (open) => {
        for (const rid of rids) {
          const store = open(rid);
          const next = results.get(rid)!;
          for (const key of [...store.keys()]) if (!next.has(key)) store.replaceTile(key, null);
          for (const [key, tile] of next) store.replaceTile(key, tile);
        }
      });
      if (ok) changed++;
    }
  } finally {
    if (own) await editor.history.endGroup();
  }
  onProgress({ phase: 'done', progress: 1, message: changed ? 'Terrain re-pulled from the parent' : 'The terrain already matches the parent' });
  return changed;
}
