/** Detail maps, the browser half (Phase 8, 10R; Plan 12 S5 "Part of my world"): create a child
 * project from an area of the open map, and re-pull the child's terrain from its parent. The pure
 * parts (document, rect / frame maths, resampling, detail, site) are editor/core/atlas/.
 *
 * Create: resample every land / freshwater / paint store of the OPEN editor (its live tiles, so
 * unsaved strokes come along) in the resample worker - an axis-aligned crop for a flat parent, a
 * reprojected row job for a globe parent's frame (`childResampleJob`) - then, by mode:
 *
 *   - resample: add the detail the parent is too coarse for (atlas/childDetail.ts);
 *   - refine:   the same, stronger, plus the parent's recorded rivers laid again at the child's
 *               scale WITH THEIR IDS (see `childTerrain` for how their old water goes);
 *   - context:  nothing resampled - the setting is read at the spot (atlas/siteContext.ts) and a
 *               matching site is built.
 *
 * The trace is the parent render of the box (`EditorScene.renderRegion`, the robust choice over
 * cropping `rendered_asset_id` server-side: that render can be stale or missing, the live scene
 * never is), reprojected into the child's shape for a framed child so it lines up with the land.
 * Then POST the project, PUT its tiles and PATCH the document that names them. The document's
 * `parent.sync` is the merge base for atlas/parentSync.ts.
 *
 * Re-pull: read the parent's SAVED document + tiles from the server, run the same terrain path
 * again and replace the child's stores as ONE undo step; vectors / objects / labels untouched. */
import { createMapProject, fetchTiles, getMapProject, missingTiles, patchMapProject, putTile } from '../../api/resources/mapProjects';
import { uploadAsset } from '../../api/resources/assets';
import { apiMapProjectToSummary } from '../../api/adapters';
import { useMapProjectStore } from '../../store/useMapProjectStore';
import type { Editor } from '../core/Editor';
import type { EditorScene } from '../render/EditorScene';
import { buildDetailDocument, childMapper, childResampleJob, parentRiverGeometry, repullTargets, reprojectTrace, resampledRasterIds, tileRefsByRaster, withTrace } from '../core/atlas/detailMap';
import { childSeed, detailChildTiles, subtractCoverage } from '../core/atlas/childDetail';
import { clampRect, type DetailResolution, type Rect } from '../core/atlas/detailRect';
import { runResample } from '../core/atlas/detailResample';
import { frameBounds, frameChildToParent, parentKmPerPx, type GlobeFrame } from '../core/atlas/geoFrame';
import type { ChildMode, RungId } from '../core/atlas/scaleLadder';
import { siteContext, siteElevationTile, siteLandTile, siteRiver, siteTileKeys, tileSampler, type ParentSampler, type SiteGeometry } from '../core/atlas/siteContext';
import { encodeTile, inflateTile } from '../core/raster/tileCodec';
import { rasterOwner, RASTER_SUB_SEPARATOR } from '../core/document/rasterIds';
import { migrate } from '../core/document/migrate';
import { TRACE_ASSET_TYPE } from '../core/overlay/traceActions';
import { allLayers } from '../core/document/createDocument';
import { ELEVATION_LAYER_ID } from '../core/document/elevation';
import { FRESHWATER_LAYER_ID } from '../core/document/freshwater';
import { newRiverId, riverItemParams, riverPoints, type RiverItem } from '../core/document/rivers';
import type { Layer, MapProjectDoc, TileRef } from '../core/document/types';
import type { ParentSyncBase } from '../core/document/parentLink';
import { riverRunner } from '../core/procgen/applyRiver';
import type { RiverGeometry } from '../core/procgen/river';
import { BIOME_MATERIALS } from '../core/worldgen/biomes';

export interface DetailProgress {
  phase: 'terrain' | 'trace' | 'saving' | 'done';
  progress: number;
  message: string;
}

export interface CreateDetailInput {
  /** The parent-px box (for a framed child: `frameBounds(frame)`; it is recomputed from the
   * frame anyway). */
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

/** Render the box at 1:1 in chunks and box-downsample by an integer factor `f` so the long edge
 * is <= TRACE_MAX_EDGE. Pin layers are hidden (pin GROUPS are copied, a picture of pins is not). */
async function renderCrop(scene: EditorScene, editor: Editor, rect: Rect): Promise<{ data: Uint8ClampedArray; width: number; height: number; f: number }> {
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
  return { data: out, width: ow, height: oh, f };
}

async function pngOf(data: Uint8ClampedArray, width: number, height: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  return new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the parent render'))), 'image/png'));
}

type TileSet = Map<number, Uint8Array>;

interface TerrainSource {
  rasterId: string;
  layer: Layer;
  tiles: TileSet;
}

interface ChildTerrain {
  /** What the child stores. */
  final: Map<string, TileSet>;
  /** What the parent resampled into each store, before any detail / re-laid river (the sync base's
   * `parentTiles`). */
  plain: Map<string, TileSet>;
}

const landLayerId = (doc: MapProjectDoc) => allLayers(doc).find((l) => l.kind === 'land')?.id ?? 'land';

/** River coverage on its own (an empty mask), by tile key. */
async function riverCoverage(item: RiverItem, geometry: RiverGeometry): Promise<TileSet> {
  const r = riverRunner();
  const plan = await r.plan(riverPoints(item), riverItemParams(item), geometry);
  if (!plan.stroke) return new Map();
  return new Map((await r.run({ geometry, stroke: plan.stroke, tiles: [] })).tiles);
}

/** Lay `item` into `tiles` (max-composite, like a fresh `river.add`). */
async function layRiver(item: RiverItem, geometry: RiverGeometry, tiles: TileSet): Promise<void> {
  const r = riverRunner();
  const plan = await r.plan(riverPoints(item), riverItemParams(item), geometry);
  if (!plan.stroke) return;
  const have: Array<[number, Uint8Array]> = [];
  for (const k of plan.keys) {
    const t = tiles.get(k);
    if (t) have.push([k, t.slice()]);
  }
  for (const [k, t] of (await r.run({ geometry, stroke: plan.stroke, tiles: have })).tiles) tiles.set(k, t);
}

/** The resample / refine terrain path, shared by create and re-pull.
 *
 * Refine rivers: their parent water is a few parent px wide; upsampled 8-64x it would be a blurred
 * band far too wide for the child, and re-laying a crisp river over it would leave that halo. So
 * BEFORE resampling, each re-laid river's OWN coverage (the rasteriser is a pure function of its
 * record - riverEdit.ts's trick) is subtracted from a copy of the parent freshwater, and the
 * remainder (lakes, hand-painted water, unrecorded rivers) is resampled; then the river is laid
 * again at the child's scale. Erasing along the mapped course after the resample would also nick
 * lakes the river runs through and leave fringe where the meander strayed; subtracting first
 * takes exactly what the river put there. Hand-painted water UNDER a recorded river is lost the
 * same way a re-draw loses it (one max-composited channel). */
async function childTerrain(
  parentDoc: MapProjectDoc,
  sources: TerrainSource[],
  link: { rect: Rect; frame?: GlobeFrame },
  child: { width: number; height: number },
  mode: 'resample' | 'refine',
  seed: number,
  rivers: { parent: RiverItem[]; child: RiverItem[] },
  onStep: (i: number, n: number, what: string) => void,
): Promise<ChildTerrain> {
  const plain = new Map<string, TileSet>();
  let i = 0;
  for (const src of sources) {
    onStep(i++, sources.length + 1, `Resampling ${src.layer.name}…`);
    let tiles = src.tiles;
    if (src.rasterId === FRESHWATER_LAYER_ID && mode === 'refine' && rivers.parent.length) {
      const geometry = parentRiverGeometry(parentDoc);
      tiles = new Map(tiles);
      for (const r of rivers.parent) {
        const cov = await riverCoverage(r, geometry);
        for (const k of cov.keys()) {
          const t = tiles.get(k);
          if (t && t === src.tiles.get(k)) tiles.set(k, t.slice());
        }
        subtractCoverage(tiles, cov);
      }
    }
    const job = childResampleJob(parentDoc, src.layer, link, child, tiles);
    plain.set(src.rasterId, new Map(tiles.size ? await runResample(job) : []));
  }
  onStep(sources.length, sources.length + 1, mode === 'refine' ? 'Adding detail and rivers…' : 'Adding detail…');
  const final = new Map<string, TileSet>(plain);
  const landId = landLayerId(parentDoc);
  const land = plain.get(landId);
  if (land) {
    const zoom = childMapper(link.rect, child, link.frame).s;
    const elev = plain.get(ELEVATION_LAYER_ID) ?? null;
    const d = detailChildTiles(land, elev, parentDoc.raster.tileSize, { seed, zoom, mode });
    final.set(landId, d.land);
    if (d.elevation) final.set(ELEVATION_LAYER_ID, d.elevation);
  }
  if (mode === 'refine' && rivers.child.length) {
    const fresh = new Map(final.get(FRESHWATER_LAYER_ID) ?? []);
    const geometry: RiverGeometry = { width: child.width, height: child.height, scale: parentDoc.raster.scale, tileSize: parentDoc.raster.tileSize };
    for (const r of rivers.child) await layRiver(r, geometry, fresh);
    final.set(FRESHWATER_LAYER_ID, fresh);
  }
  return { final, plain };
}

/** Samplers over the open editor's live stores (for siteContext). */
function liveSampler(editor: Editor): ParentSampler {
  const doc = editor.doc;
  const wrap = doc.canvas.projection === 'equirect';
  const of = (rid: string) => {
    const st = editor.raster.get(rid);
    if (!st) return undefined;
    return tileSampler(st, st.scale, st.tileSize, Math.ceil(doc.canvas.width * st.scale), Math.ceil(doc.canvas.height * st.scale), wrap);
  };
  const land = of(landLayerId(doc)) ?? (() => 0);
  const biomeLayer = allLayers(doc).find((l) => l.kind === 'texturePaint' && l.params.worldgenBiomes === true);
  const slots = biomeLayer ? BIOME_MATERIALS.map((_, i) => of(i === 0 ? biomeLayer.id : `${biomeLayer.id}${RASTER_SUB_SEPARATOR}m${i}`)) : null;
  return {
    land,
    elevation: of(ELEVATION_LAYER_ID),
    freshwater: of(FRESHWATER_LAYER_ID),
    biomeWeights: slots ? (x, y) => slots.map((s) => (s ? s(x, y) : 0)) : undefined,
  };
}

/** Context mode: read the spot, build the site. Returns the stores, the river, the context. */
async function contextTerrain(editor: Editor, plan: { doc: MapProjectDoc; child: { width: number; height: number } }, link: { rect: Rect; frame?: GlobeFrame }, seed: number) {
  const doc = editor.doc;
  const at = link.frame ? frameChildToParent(link.frame, plan.child.width / 2, plan.child.height / 2) : { x: link.rect.x + link.rect.width / 2, y: link.rect.y + link.rect.height / 2 };
  if (doc.canvas.projection === 'equirect') at.x = ((at.x % doc.canvas.width) + doc.canvas.width) % doc.canvas.width;
  const sampler = liveSampler(editor);
  const ctx = siteContext({ at, sampler, regions: doc.regions, paths: doc.paths, rivers: doc.rivers, featureNames: doc.featureNames, elevationPeakM: doc.worldgen?.elevationPeakM, kmPerPx: parentKmPerPx(doc.canvas) });
  const g: SiteGeometry = { width: plan.child.width, height: plan.child.height, scale: doc.raster.scale, tileSize: doc.raster.tileSize, seed };
  const landId = landLayerId(doc);
  const elevByte = ctx.heightM > 0 && sampler.elevation ? sampler.elevation(at.x, at.y) : 0;
  const land: TileSet = new Map();
  const elev: TileSet = new Map();
  for (const k of siteTileKeys(g)) {
    const t = siteLandTile(ctx, g, k);
    if (!t) continue;
    land.set(k, t);
    const e = siteElevationTile(elevByte, t, g, k);
    if (e) elev.set(k, e);
  }
  const final = new Map<string, TileSet>([[landId, land]]);
  if (elev.size && allLayers(plan.doc).some((l) => l.id === ELEVATION_LAYER_ID)) final.set(ELEVATION_LAYER_ID, elev);
  // The biome, painted on the land of the Biomes layer when the parent has one.
  const biomeLayer = allLayers(plan.doc).find((l) => l.kind === 'texturePaint' && l.params.worldgenBiomes === true);
  const slot = ctx.biome ? (BIOME_MATERIALS as readonly string[]).indexOf(ctx.biome) : -1;
  if (biomeLayer && slot >= 0) {
    const paint: TileSet = new Map();
    for (const [k, t] of land) paint.set(k, t.map((v) => (v >= 128 ? 255 : v * 2)));
    final.set(slot === 0 ? biomeLayer.id : `${biomeLayer.id}${RASTER_SUB_SEPARATOR}m${slot}`, paint);
  }
  let river: RiverItem | null = null;
  const sr = siteRiver(ctx, g);
  if (sr) {
    river = { ...sr, id: sr.id ?? newRiverId() };
    const fresh: TileSet = new Map();
    await layRiver(river, { width: g.width, height: g.height, scale: g.scale, tileSize: g.tileSize }, fresh);
    final.set(FRESHWATER_LAYER_ID, fresh);
  }
  return { final, river, ctx };
}

/** Encode every store; the sync base's `tiles` (what the child holds) and `parentTiles` (what came
 * from the parent before detail). */
async function encodeStores(final: Map<string, TileSet>, plain: Map<string, TileSet> | null, blobs: Map<string, Uint8Array>): Promise<{ refs: TileRef[]; tiles: ParentSyncBase['tiles']; parentTiles: ParentSyncBase['parentTiles'] }> {
  const refs: TileRef[] = [];
  const tiles: ParentSyncBase['tiles'] = {};
  const parentTiles: ParentSyncBase['parentTiles'] = {};
  for (const [rasterId, set] of final) {
    const own: Record<string, string> = {};
    for (const [key, raw] of set) {
      const enc = await encodeTile(raw);
      if (!enc.bytes || !enc.hash) continue;
      blobs.set(enc.hash, enc.bytes);
      refs.push({ layer: rasterId, key, hash: enc.hash });
      own[String(key)] = enc.hash;
    }
    tiles[rasterId] = own;
  }
  if (plain) {
    for (const [rasterId, set] of plain) {
      const fin = final.get(rasterId);
      const out: Record<string, string> = {};
      for (const [key, raw] of set) {
        if (fin?.get(key) === raw && tiles[rasterId]?.[String(key)]) {
          out[String(key)] = tiles[rasterId][String(key)];
          continue;
        }
        const enc = await encodeTile(raw);
        if (enc.hash) out[String(key)] = enc.hash;
      }
      parentTiles[rasterId] = out;
    }
  }
  return { refs, tiles, parentTiles };
}

/** The seed a child's generated detail uses: from the parent and where the child sits, so a
 * re-pull adds the very same detail again. */
export function detailSeedFor(parentProjectId: string, rect: Rect, child: { width: number; height: number }): number {
  return childSeed([parentProjectId, rect.x, rect.y, rect.width, rect.height, child.width, child.height]);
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
  const mode: ChildMode = input.mode ?? 'resample';
  await editor.idle();
  const frame = input.frame;
  const rect = frame ? frameBounds(frame) : clampRect(input.rect, editor.doc.canvas);
  const plan = buildDetailDocument(editor.doc, editor.projectId, rect, input.resolution, { frame, mode, kind: input.kind });
  const link = { rect, frame };
  const seed = detailSeedFor(editor.projectId, rect, plan.child);
  const parentRevision = editor.revision;

  const blobs = new Map<string, Uint8Array>();
  let terrain: ChildTerrain;
  let docForTrace = plan.doc;
  if (mode === 'context') {
    onProgress({ phase: 'terrain', progress: 0.1, message: 'Reading the setting from the parent…' });
    const site = await contextTerrain(editor, plan, link, seed);
    terrain = { final: site.final, plain: new Map() };
    const names = { ...(plan.doc.featureNames ?? {}) };
    if (site.river && editor.doc.featureNames?.[site.river.id]) names[site.river.id] = { ...editor.doc.featureNames[site.river.id] };
    docForTrace = {
      ...plan.doc,
      rivers: site.river ? [site.river] : undefined,
      ...(Object.keys(names).length ? { featureNames: names } : {}),
      parent: { ...plan.doc.parent!, context: JSON.parse(JSON.stringify(site.ctx)) as Record<string, unknown> },
    };
  } else {
    // Terrain: every resampled store of the open editor, its live tiles.
    const sources: TerrainSource[] = [];
    for (const { rasterId, layer } of resampledRasterIds(editor.doc, [...editor.raster.keys()])) {
      const store = editor.raster.get(rasterId);
      if (store && store.tileCount) sources.push({ rasterId, layer, tiles: new Map(store.entries()) });
    }
    const childIds = new Set((plan.doc.rivers ?? []).map((r) => r.id));
    const rivers = { parent: (editor.doc.rivers ?? []).filter((r) => childIds.has(r.id)), child: plan.doc.rivers ?? [] };
    terrain = await childTerrain(editor.doc, sources, link, plan.child, mode, seed, rivers, (i, n, message) => onProgress({ phase: 'terrain', progress: (0.6 * i) / Math.max(1, n), message }));
  }
  const enc = await encodeStores(terrain.final, mode === 'context' ? null : terrain.plain, blobs);

  let doc: MapProjectDoc = docForTrace;
  if (mode !== 'context') {
    // A From-context child is a dot on the parent: a picture of that dot says nothing.
    onProgress({ phase: 'trace', progress: 0.65, message: 'Rendering the parent map for the trace…' });
    const shot = await renderCrop(scene, editor, rect);
    let img = { data: shot.data, width: shot.width, height: shot.height };
    if (frame) {
      const long = Math.min(TRACE_MAX_EDGE, Math.max(shot.width, shot.height));
      const outW = frame.childWidth >= frame.childHeight ? long : Math.max(1, Math.round((long * frame.childWidth) / frame.childHeight));
      img = reprojectTrace(shot.data, shot.width, shot.height, rect, shot.f, frame, outW);
    }
    const blob = await pngOf(img.data, img.width, img.height);
    const asset = await uploadAsset(new File([blob], `${name.replace(/[^\w.-]+/g, '_')}-parent.png`, { type: 'image/png' }), TRACE_ASSET_TYPE);
    doc = withTrace({ ...plan, doc: docForTrace }, asset.id, img.width, img.height);
  }
  // The merge base for flowing edits down and up (atlas/parentSync.ts): at creation the child is
  // exactly what the parent gave it. `items` is left to the sync engine.
  doc = { ...doc, parent: { ...doc.parent!, sync: { revision: parentRevision, tiles: enc.tiles, parentTiles: enc.parentTiles, items: {}, at: new Date().toISOString() } } };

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
  const saved = await patchMapProject(created.id, created.revision, { document: { ...doc, raster: { ...doc.raster, tiles: enc.refs } } });
  useMapProjectStore.getState().upsert(apiMapProjectToSummary(saved));
  onProgress({ phase: 'done', progress: 1, message: 'Detail map created' });
  return { projectId: saved.id, width: plan.child.width, height: plan.child.height };
}

/** "Re-pull terrain from parent": ONE undo step. Resolves the number of stores that changed. */
export async function repullTerrain(editor: Editor, onProgress: (p: DetailProgress) => void = () => undefined): Promise<number> {
  const link = editor.doc.parent;
  if (!link) throw new Error('This map is not a detail map (it has no parent).');
  if (link.mode === 'context') {
    onProgress({ phase: 'done', progress: 1, message: 'This map was made from its setting - there is no parent terrain to re-pull' });
    return 0;
  }
  onProgress({ phase: 'terrain', progress: 0, message: 'Reading the parent map…' });
  const p = await getMapProject(link.projectId);
  const parentDoc = migrate(p.document);
  const byRaster = tileRefsByRaster(parentDoc.raster.tiles);
  const child = { width: editor.doc.canvas.width, height: editor.doc.canvas.height };
  const targets = repullTargets(parentDoc, editor.doc, byRaster.keys(), editor.raster.keys());
  const wanted = targets.flatMap((t) => (byRaster.get(t.rasterId) ?? []).map((r) => r.hash));
  const bytes = await fetchTiles(link.projectId, [...new Set(wanted)]);
  const sources: TerrainSource[] = [];
  for (const t of targets) {
    const tiles: TileSet = new Map();
    for (const ref of byRaster.get(t.rasterId) ?? []) {
      const b = bytes.get(ref.hash);
      if (b) tiles.set(ref.key, inflateTile(b));
    }
    sources.push({ rasterId: t.rasterId, layer: t.parentLayer!, tiles });
  }
  // The child's own river records (maybe re-drawn since) are what gets laid again.
  const childRiverList = link.mode === 'refine' ? (editor.doc.rivers ?? []) : [];
  const ids = new Set(childRiverList.map((r) => r.id));
  const rivers = { parent: (parentDoc.rivers ?? []).filter((r) => ids.has(r.id)), child: childRiverList };
  const mode = link.mode === 'refine' ? 'refine' : 'resample';
  // A child made before S5 (no mode) never had detail added: keep re-pull a plain resample.
  const terrain = await childTerrain(parentDoc, sources, { rect: link.rect, frame: link.frame }, child, mode, detailSeedFor(link.projectId, link.rect, child), link.mode ? rivers : { parent: [], child: [] }, (i, n, message) =>
    onProgress({ phase: 'terrain', progress: 0.1 + (0.8 * i) / Math.max(1, n), message }),
  );
  const results = link.mode ? terrain.final : terrain.plain;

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
