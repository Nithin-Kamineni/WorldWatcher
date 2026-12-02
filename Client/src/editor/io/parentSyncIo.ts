/** "Part of my world" sync, the browser half (Plan 12 S5): parent edits flow DOWN into the open
 * child, the child's edits go UP the whole chain. The rules (3-way per tile / item, merges,
 * footprints) are editor/core/atlas/parentSync.ts; this module fetches, resamples and writes.
 *
 *   - `flowDown(editor)`: read the parent's SAVED document + tiles, resample, and replace what only
 *     the parent changed - ONE undo step "Updated from <parent>". The new sync base is a journaled
 *     doc write that is NOT an undo step (like ensureFreshwaterLayer).
 *   - `planPushUp(editor, decisions?)`: walk the chain (getMapProject per ancestor) and simulate the
 *     push without writing - per ancestor its changes, clashes and "too small for" entries.
 *   - `applyPushUp(editor, decisions)`: the same simulation, then the writes, TOP-DOWN (each map's
 *     new sync base names the revision the map above has after its write): changed tiles encoded,
 *     `missingTiles` + `putTile`, then PATCH `raster.tiles` + vectors + names + sync with If-Match.
 *     A 409 re-reads that map and retries once on top of it (refused if the very tiles / items we
 *     wrote were changed meanwhile). Finally the open child's base (and any "Keep parent" put back).
 *   - `pushUpAfterSave(editor)`: the save hook - a cheap local check first, then a silent push when
 *     nothing clashes; clashes go to the dialog (`onParentSyncRequest`), never written unasked.
 *
 * "What the parent gives" mirrors detail-map creation (detailMapIo childTerrain): `parentTiles`
 * hashes the PLAIN resample (for a refine child's freshwater, after subtracting the parent rivers
 * it re-lays); a resample / refine child holds the FINAL tiles (plus childDetail's coast and height
 * detail, plus its re-laid rivers), so flow-down puts the final tile and push-up measures edits
 * against it - generated detail neither goes up nor gets lost coming down. A From-context child's
 * rasters and vectors never sync (nothing was resampled into it); names still do. Hashes are the
 * tile refs' own (sha256 of the deflated tile), the same as creation writes.
 *
 * Nothing here blocks or fails a save: it runs after one, and reports through `editor.notify`. */
import { fetchTiles, getMapProject, missingTiles, patchMapProject, putTile } from '../../api/resources/mapProjects';
import { apiMapProjectToSummary } from '../../api/adapters';
import { useMapProjectStore } from '../../store/useMapProjectStore';
import { ConflictError, type Editor } from '../core/Editor';
import type { SparseMaskTiles } from '../../engine/maskTiles';
import { childMapper, childResampleJob, parentRiverGeometry, RESAMPLED_KINDS, repullTargets, tileRefsByRaster } from '../core/atlas/detailMap';
import { detailChildTiles, subtractCoverage } from '../core/atlas/childDetail';
import { detailSeedFor } from './detailMapIo';
import { runResample } from '../core/atlas/detailResample';
import {
  adoptCopiedItems,
  classifyTiles,
  establishBase,
  flowDownTiles,
  flowDownVectors,
  isLocalItem,
  itemHash,
  linkGeom,
  LOCAL_ITEM,
  MIN_RASTER_EXTENT_PX,
  mergeOpFor,
  planClashes,
  planIsEmpty,
  pruneEmpty,
  pushTile,
  pushVectors,
  tileThumb,
  type HashMap,
  type LevelPlan,
  type LinkGeom,
  type ParentOffer,
  type PushPlan,
  type StoreGeom,
  type SyncChange,
  type SyncDecision,
  type Tiles,
} from '../core/atlas/parentSync';
import { allLayers } from '../core/document/createDocument';
import { mergeFeatureNames, relabelDelta } from '../core/document/featureNames';
import type { ParentSyncBase } from '../core/document/parentLink';
import { pushUpEnabled } from '../core/document/parentLink';
import { migrate } from '../core/document/migrate';
import { rasterOwner } from '../core/document/rasterIds';
import { ELEVATION_LAYER_ID } from '../core/document/elevation';
import { FRESHWATER_LAYER_ID } from '../core/document/freshwater';
import { riverItemParams, riverPoints, type RiverItem } from '../core/document/rivers';
import { riverRunner } from '../core/procgen/applyRiver';
import type { RiverGeometry } from '../core/procgen/river';
import type { Layer, MapProjectDoc, TileRef } from '../core/document/types';
import { applyVectorDelta, type PathItem, type RegionItem, type VectorDelta } from '../core/document/vector';
import { rasterStoreFormat } from '../core/paint/colourLayer';
import { encodeTile, inflateTile } from '../core/raster/tileCodec';

export type { PushPlan, SyncDecision } from '../core/atlas/parentSync';

export interface SyncProgress {
  message: string;
  progress: number;
}

// ---------------------------------------------------------------------------- levels

interface Level {
  projectId: string;
  name: string;
  revision: number;
  /** As loaded (the base of a write). */
  origDoc: MapProjectDoc;
  /** Working copy: vectors / names this run changed. */
  doc: MapProjectDoc;
  stores: Map<string, Tiles>;
  /** rid -> key -> stored hash as loaded (ancestors). */
  refs: Map<string, Map<number, string>>;
  /** Keys this run wrote, per rid (ancestors) / replaced (the child). */
  touched: Map<string, Set<number>>;
  /** Accumulated vector writes (for the PATCH and for a 409 rebase). */
  vec: { paths: VectorDelta<PathItem>; regions: VectorDelta<RegionItem> };
  vecChanged: Set<string>;
  namesChanged: boolean;
  /** Its own link's new base, once the pair above it ran. */
  newSync?: ParentSyncBase;
  /** The map above still has parent-only changes for it: keep the old base revision so the next
   * open flows them down. */
  pendingDown?: boolean;
  editor?: Editor;
}

const emptyVec = () => ({ paths: { put: [] as PathItem[], remove: [] as string[] }, regions: { put: [] as RegionItem[], remove: [] as string[] } });

function storeGeom(doc: MapProjectDoc, layer: Layer): StoreGeom {
  const f = rasterStoreFormat(layer, doc.raster);
  return { tileSize: f.tileSize!, channels: (f.channels ?? 1) as 1 | 4, scale: f.scale!, maskWidth: Math.ceil(doc.canvas.width * f.scale!), maskHeight: Math.ceil(doc.canvas.height * f.scale!) };
}

const resampledLayers = (doc: MapProjectDoc) => new Map(allLayers(doc).filter((l) => RESAMPLED_KINDS.has(l.kind)).map((l) => [l.id, l]));

async function loadLevel(projectId: string): Promise<Level> {
  const p = await getMapProject(projectId);
  const doc = migrate(p.document);
  const keep = resampledLayers(doc);
  const byRaster = tileRefsByRaster(doc.raster.tiles.filter((t) => keep.has(rasterOwner(t.layer))));
  const bytes = await fetchTiles(projectId, [...new Set([...byRaster.values()].flat().map((r) => r.hash))]);
  const stores = new Map<string, Tiles>();
  const refs = new Map<string, Map<number, string>>();
  for (const [rid, list] of byRaster) {
    const tiles: Tiles = new Map();
    const r = new Map<number, string>();
    for (const ref of list) {
      const b = bytes.get(ref.hash);
      if (!b) continue;
      tiles.set(ref.key, inflateTile(b));
      r.set(ref.key, ref.hash);
    }
    stores.set(rid, tiles);
    refs.set(rid, r);
  }
  return { projectId, name: p.name, revision: p.revision, origDoc: doc, doc, stores, refs, touched: new Map(), vec: emptyVec(), vecChanged: new Set(), namesChanged: false };
}

function editorLevel(editor: Editor): Level {
  const keep = resampledLayers(editor.doc);
  const stores = new Map<string, Tiles>();
  for (const [rid, store] of editor.raster) if (keep.has(rasterOwner(rid))) stores.set(rid, new Map(store.entries()));
  return { projectId: editor.projectId, name: editor.name, revision: editor.revision, origDoc: editor.doc, doc: editor.doc, stores, refs: new Map(), touched: new Map(), vec: emptyVec(), vecChanged: new Set(), namesChanged: false, editor };
}

const parentLayerIds = (doc: MapProjectDoc) => new Set(allLayers(doc).map((l) => l.id));

function addVec<T extends { id: string }>(acc: VectorDelta<T>, put: T[], remove: string[]): void {
  for (const p of put) {
    acc.put = acc.put.filter((x) => x.id !== p.id);
    acc.put.push(p);
    acc.remove = acc.remove.filter((id) => id !== p.id);
  }
  for (const id of remove) {
    acc.put = acc.put.filter((x) => x.id !== id);
    if (!acc.remove.includes(id)) acc.remove.push(id);
  }
}

function applyVecToLevel(L: Level, coll: 'paths' | 'regions', put: Array<PathItem | RegionItem>, remove: string[]): void {
  if (!put.length && !remove.length) return;
  if (coll === 'paths') {
    addVec(L.vec.paths, put as PathItem[], remove);
    L.doc = { ...L.doc, paths: applyVectorDelta(L.doc.paths, { put: put as PathItem[], remove }) };
  } else {
    addVec(L.vec.regions, put as RegionItem[], remove);
    L.doc = { ...L.doc, regions: applyVectorDelta(L.doc.regions, { put: put as RegionItem[], remove }) };
  }
  for (const p of put) L.vecChanged.add(p.id);
  for (const id of remove) L.vecChanged.add(id);
}

const touch = (L: Level, rid: string, key: number) => {
  let s = L.touched.get(rid);
  if (!s) L.touched.set(rid, (s = new Set()));
  s.add(key);
};

/** Did this run change anything on the level (so the map above may need it too)? */
const levelChanged = (L: Level) => [...L.touched.values()].some((s) => s.size > 0) || L.vecChanged.size > 0 || L.namesChanged;

// ---------------------------------------------------------------------------- hashes

/** The tile refs' own hash (sha256 of the deflated tile) - what detail-map creation writes into
 * the base and what every saved tile carries. Tiles this module makes (resamples, detail) are
 * never mutated afterwards, so their hash is cached by identity; live editor tiles are not
 * (strokes write them in place). */
const shaCache = new WeakMap<Uint8Array, string | null>();
async function sha(t: Uint8Array | null | undefined, cache = true): Promise<string | null> {
  if (!t) return null;
  if (cache && shaCache.has(t)) return shaCache.get(t)!;
  const h = (await encodeTile(t)).hash;
  if (cache) shaCache.set(t, h);
  return h;
}

async function shaMap(tiles: Tiles, cache = true): Promise<HashMap> {
  const out: HashMap = {};
  for (const [k, t] of tiles) {
    const h = await sha(t, cache);
    if (h) out[String(k)] = h;
  }
  return out;
}

const liveCache = new WeakMap<SparseMaskTiles, { version: number; hashes: HashMap }>();

/** The open child's tile hashes for one store. A store with nothing waiting to save holds exactly
 * what the document's tile refs name, so those are read instead of re-hashing. */
async function editorHashes(editor: Editor, rid: string): Promise<HashMap> {
  const store = editor.raster.get(rid);
  if (!store) return {};
  if (!store.hasDirty('save')) {
    const out: HashMap = {};
    for (const t of editor.doc.raster.tiles) if (t.layer === rid) out[String(t.key)] = t.hash;
    if (Object.keys(out).length === store.tileCount) return out;
  }
  const c = liveCache.get(store);
  if (c && c.version === store.version) return c.hashes;
  const hashes = await shaMap(new Map(store.entries()), false);
  liveCache.set(store, { version: store.version, hashes });
  return hashes;
}

/** A level's hashes for one store: as loaded (refs / the editor), with this run's writes re-hashed. */
async function levelHashes(L: Level, rid: string): Promise<HashMap> {
  const out: HashMap = L.editor ? { ...(await editorHashes(L.editor, rid)) } : {};
  if (!L.editor) for (const [k, h] of L.refs.get(rid) ?? []) out[String(k)] = h;
  for (const k of L.touched.get(rid) ?? []) setHash(out, k, await sha(L.stores.get(rid)?.get(k), false));
  return out;
}

// ---------------------------------------------------------------------------- what the parent gives

type Target = ReturnType<typeof repullTargets>[number];
type Link = NonNullable<MapProjectDoc['parent']>;

/** River coverage on its own (an empty mask), by tile key - detailMapIo's helper, same runner. */
async function riverCoverage(item: RiverItem, geometry: RiverGeometry): Promise<Tiles> {
  const r = riverRunner();
  const plan = await r.plan(riverPoints(item), riverItemParams(item), geometry);
  if (!plan.stroke) return new Map();
  return new Map((await r.run({ geometry, stroke: plan.stroke, tiles: [] })).tiles);
}

/** Lay `item` into `tiles` (max-composite) - detailMapIo's helper. */
async function layRiver(item: RiverItem, geometry: RiverGeometry, tiles: Tiles): Promise<void> {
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

/** The PLAIN resample of one store - exactly what `parentTiles` hashes: childResampleJob over the
 * parent's tiles; for a refine child's freshwater, the parent rivers the child re-lays (same ids)
 * are subtracted first, as creation and re-pull do (detailMapIo childTerrain). */
async function plainFor(U: Level, L: Level, link: Link, t: Target): Promise<Tiles> {
  let tiles = U.stores.get(t.rasterId) ?? new Map<number, Uint8Array>();
  if (link.mode === 'refine' && t.rasterId === FRESHWATER_LAYER_ID) {
    const ids = new Set((L.doc.rivers ?? []).map((r) => r.id));
    const parents = (U.doc.rivers ?? []).filter((r) => ids.has(r.id));
    if (parents.length) {
      const geometry = parentRiverGeometry(U.doc);
      tiles = new Map([...tiles].map(([k, v]) => [k, v.slice()]));
      for (const r of parents) subtractCoverage(tiles, await riverCoverage(r, geometry));
    }
  }
  return tiles.size ? new Map(await runResample(childResampleJob(U.doc, t.parentLayer!, link, L.doc.canvas, tiles))) : new Map();
}

/** What the parent gives each store now: plain hashes + the FINAL tiles the child would hold (the
 * plain resample plus the child-scale detail of resample / refine children and, in refine, the
 * child's own rivers laid again - detailMapIo's pipeline). A From-context child gets nothing:
 * nothing was resampled into it. A child made before S5 (no mode) never had detail added. */
async function parentOffers(U: Level, L: Level, link: Link, targets: Target[], only?: ReadonlySet<string>): Promise<Map<string, ParentOffer>> {
  const out = new Map<string, ParentOffer>();
  if (link.mode === 'context') return out;
  const mode = link.mode === 'resample' || link.mode === 'refine' ? link.mode : null;
  const landId = allLayers(L.doc).find((l) => l.kind === 'land')?.id ?? 'land';
  const need = new Set(targets.map((t) => t.rasterId).filter((rid) => !only || only.has(rid)));
  // Elevation detail reads the detailed land.
  if (mode && need.has(ELEVATION_LAYER_ID)) need.add(landId);
  const plains = new Map<string, Tiles>();
  for (const t of targets) if (need.has(t.rasterId)) plains.set(t.rasterId, await plainFor(U, L, link, t));
  const finals = new Map(plains);
  const child = { width: L.doc.canvas.width, height: L.doc.canvas.height };
  const land = plains.get(landId);
  if (mode && land) {
    const zoom = childMapper(link.rect, child, link.frame).s;
    const d = detailChildTiles(land, plains.get(ELEVATION_LAYER_ID) ?? null, U.doc.raster.tileSize, { seed: detailSeedFor(link.projectId, link.rect, child), zoom, mode });
    finals.set(landId, d.land);
    if (d.elevation) finals.set(ELEVATION_LAYER_ID, d.elevation);
  }
  if (mode === 'refine' && plains.has(FRESHWATER_LAYER_ID) && L.doc.rivers?.length) {
    const fresh = new Map(finals.get(FRESHWATER_LAYER_ID) ?? []);
    const geometry: RiverGeometry = { width: child.width, height: child.height, scale: U.doc.raster.scale, tileSize: U.doc.raster.tileSize };
    for (const r of L.doc.rivers) await layRiver(r, geometry, fresh);
    finals.set(FRESHWATER_LAYER_ID, fresh);
  }
  for (const [rid, plain] of plains) {
    const final = finals.get(rid) ?? plain;
    out.set(rid, { plain: await shaMap(plain), final, finalHashes: await shaMap(final) });
  }
  return out;
}

// ---------------------------------------------------------------------------- one pair (lower -> upper)

interface PairOpts {
  level: number;
  decisions: Record<string, SyncDecision>;
  previews: boolean;
  /** The child's own pair: every changed tile. Above it: only what this run touched. */
  restrict: boolean;
}

async function pushPair(L: Level, U: Level, o: PairOpts): Promise<LevelPlan> {
  const link = L.doc.parent!;
  const g: LinkGeom = linkGeom(link, L.doc.canvas, U.doc.canvas);
  const prefix = o.level === 1 ? '' : `L${o.level}:`;
  const changes: SyncChange[] = [];
  const base = link.sync;
  const now = new Date().toISOString();
  const newSync: ParentSyncBase = { revision: base?.revision ?? U.revision, tiles: {}, parentTiles: {}, items: { ...(base?.items ?? {}) }, at: now };
  if (base) for (const [rid, m] of Object.entries(base.tiles)) newSync.tiles[rid] = { ...m };
  if (base) for (const [rid, m] of Object.entries(base.parentTiles)) newSync.parentTiles[rid] = { ...m };
  const targets = repullTargets(U.doc, L.doc, U.stores.keys(), L.stores.keys());
  const lLayers = resampledLayers(L.doc);
  let pendingDown = false;
  // Above the child, only the stores this run touched are looked at.
  const needed = new Set(targets.map((t) => t.rasterId).filter((rid) => !(base && o.restrict && !L.touched.get(rid)?.size)));
  // A From-context child gets no offer (nothing was resampled into it): its rasters never sync.
  const offers = await parentOffers(U, L, link, targets, needed);

  for (const t of targets) {
    const rid = t.rasterId;
    const off = offers.get(rid);
    if (!off || !needed.has(rid)) continue;
    const layer = lLayers.get(rasterOwner(rid))!;
    const lGeom = storeGeom(L.doc, layer);
    const uGeom = storeGeom(U.doc, t.parentLayer!);
    const live = L.stores.get(rid) ?? new Map<number, Uint8Array>();
    const liveH = await levelHashes(L, rid);
    if (!base) {
      // No base yet (a map made before S5): record one, change nothing.
      const est = establishBase(liveH, off.plain);
      newSync.tiles[rid] = est.tiles;
      newSync.parentTiles[rid] = est.parentTiles;
      continue;
    }
    let upper = U.stores.get(rid);
    if (!upper) U.stores.set(rid, (upper = new Map()));
    const bt = (newSync.tiles[rid] ??= {});
    const bp = (newSync.parentTiles[rid] ??= {});
    const owned = new Set<number>();
    const pushed: Array<{ key: number; live: string | null }> = [];
    for (const s of classifyTiles(liveH, off.plain, { tiles: { ...bt }, parentTiles: { ...bp } }, o.restrict ? L.touched.get(rid) : undefined)) {
      const k = s.key;
      if (!s.childChanged) {
        if (s.parentChanged) pendingDown = true;
        continue;
      }
      const id = `${prefix}r:${rid}:${k}`;
      const dec: SyncDecision = s.parentChanged ? (o.decisions[id] ?? 'child') : 'child';
      if (dec === 'parent') {
        // "Keep <parent>": the lower map takes what the upper one gives here (detail included).
        const pic = o.previews ? preview(off.final.get(k), live.get(k), lGeom, layer) : null;
        const f = off.final.get(k) ?? null;
        if (f) live.set(k, f);
        else live.delete(k);
        L.stores.set(rid, live);
        touch(L, rid, k);
        setHash(bt, k, off.finalHashes[String(k)] ?? null);
        setHash(bp, k, s.fresh);
        changes.push({ id, level: o.level, kind: 'raster', what: layer.name, clash: true, tooSmall: false, mergeable: true, ...(pic ? { preview: pic } : {}) });
        continue;
      }
      // "Edited" = differs from what the parent gives (detail included), so the child's own
      // generated detail never goes up.
      const res = pushTile({ g, childGeom: lGeom, child: live, fresh: off.final, parentGeom: uGeom, parent: upper, owned, key: k, op: dec === 'merge' ? mergeOpFor(layer.kind) : 'replace', minParentExtent: MIN_RASTER_EXTENT_PX });
      if (!res.edited || res.tooSmall) {
        // Back to the parent's version, or too small to show above: synced as it is.
        setHash(bt, k, s.live);
        if (res.tooSmall) changes.push({ id, level: o.level, kind: 'raster', what: layer.name, clash: false, tooSmall: true, mergeable: false });
        continue;
      }
      for (const pk of res.touched) touch(U, rid, pk);
      pushed.push({ key: k, live: s.live });
      changes.push({
        id,
        level: o.level,
        kind: 'raster',
        what: layer.name,
        clash: s.parentChanged,
        tooSmall: false,
        mergeable: s.parentChanged,
        ...(res.bbox ? { bbox: res.bbox } : {}),
        ...(s.parentChanged && o.previews ? { preview: preview(off.final.get(k), live.get(k), lGeom, layer) } : {}),
      });
    }
    if (pushed.length) {
      pruneEmpty(upper, U.touched.get(rid) ?? []);
      // The base after the push: the child as it is, the parent as it now (plainly) resamples there.
      const after = await plainFor(U, L, link, t);
      for (const p of pushed) {
        setHash(bt, p.key, p.live);
        setHash(bp, p.key, await sha(after.get(p.key)));
      }
    }
  }

  // Vectors (paths and territories) - not for a From-context child (it was given none).
  const vectors = link.mode !== 'context';
  if (vectors) newSync.items = adoptCopiedItems(L.doc, U.doc, newSync.items);
  if (vectors && base) {
    const vchanges = pushVectors(L.doc, U.doc, g, newSync.items, parentLayerIds(U.doc), o.restrict ? L.vecChanged : undefined);
    for (const c of vchanges) {
      const id = prefix + c.id;
      const childItem = (c.coll === 'paths' ? L.doc.paths : L.doc.regions).find((x) => x.id === c.itemId) as PathItem | RegionItem | undefined;
      if (c.tooSmall) {
        if (childItem) newSync.items[c.itemId] = LOCAL_ITEM + itemHash(childItem);
        changes.push({ id, level: o.level, kind: 'vector', what: c.what, clash: false, tooSmall: true, mergeable: false });
        continue;
      }
      const dec = c.clash ? (o.decisions[id] ?? 'child') : 'child';
      if (dec === 'parent') {
        if (c.parentDown) {
          applyVecToLevel(L, c.coll, [c.parentDown], []);
          newSync.items[c.itemId] = itemHash(c.parentDown);
        } else {
          applyVecToLevel(L, c.coll, [], [c.itemId]);
          delete newSync.items[c.itemId];
        }
      } else if (c.op === 'remove') {
        applyVecToLevel(U, c.coll, [], [c.itemId]);
        delete newSync.items[c.itemId];
      } else {
        applyVecToLevel(U, c.coll, [c.item!], []);
        if (childItem) newSync.items[c.itemId] = itemHash(childItem);
      }
      changes.push({ id, level: o.level, kind: 'vector', what: c.what, clash: c.clash, tooSmall: false, mergeable: false });
    }
  }

  // Names: newest wins both ways, no clash. Up here; down in flowDown.
  const merged = mergeFeatureNames(U.doc.featureNames, L.doc.featureNames);
  if (merged !== U.doc.featureNames) {
    const relabel = relabelDelta(U.doc.labels, merged);
    U.doc = { ...U.doc, featureNames: merged, ...(relabel.length ? { labels: applyVectorDelta(U.doc.labels, { put: relabel, remove: [] }) } : {}) };
    U.namesChanged = true;
    changes.push({ id: `${prefix}names`, level: o.level, kind: 'names', what: 'Feature names', clash: false, tooSmall: false, mergeable: false });
  }

  L.newSync = newSync;
  L.pendingDown = pendingDown;
  return { level: o.level, projectId: U.projectId, name: U.name, changes };
}

function setHash(m: Record<string, string>, key: number, h: string | null): void {
  if (h) m[String(key)] = h;
  else delete m[String(key)];
}

function preview(parentTile: Uint8Array | undefined, childTile: Uint8Array | undefined, geom: StoreGeom, layer: Layer) {
  return { parent: tileThumb(parentTile, geom), child: tileThumb(childTile, geom), size: 96, channels: geom.channels, layerKind: layer.kind };
}

// ---------------------------------------------------------------------------- the chain

interface Chain {
  plan: PushPlan;
  child: Level;
  ancestors: Level[];
}

/** Longest chain followed (a cycle in hand-edited data must not loop). */
const MAX_CHAIN = 8;

async function computeChain(editor: Editor, decisions: Record<string, SyncDecision>, previews: boolean, onProgress?: (p: SyncProgress) => void): Promise<Chain> {
  await editor.idle();
  const child = editorLevel(editor);
  const ancestors: Level[] = [];
  const levels: LevelPlan[] = [];
  const seen = new Set([editor.projectId]);
  let L = child;
  for (let k = 1; k <= MAX_CHAIN && L.doc.parent; k++) {
    const pid = L.doc.parent.projectId;
    if (seen.has(pid)) break;
    seen.add(pid);
    onProgress?.({ message: `Reading the map above (${k})…`, progress: (k - 1) / (k + 1) });
    const U = await loadLevel(pid);
    ancestors.push(U);
    levels.push(await pushPair(L, U, { level: k, decisions, previews, restrict: k > 1 }));
    // The whole chain - unless a map on the way has its own push-up switched off.
    if (!levelChanged(U) || !U.doc.parent || !pushUpEnabled(U.doc.parent)) break;
    L = U;
  }
  return {
    plan: { child: { projectId: editor.projectId, name: editor.name }, chain: ancestors.map((a) => ({ projectId: a.projectId, name: a.name })), levels },
    child,
    ancestors,
  };
}

/** What a push would do, written nowhere. `decisions` (clash id -> choice) only shapes what the
 * levels above would receive; a clash without one counts as "Use child". */
export async function planPushUp(editor: Editor, decisions: Record<string, SyncDecision> = {}, onProgress?: (p: SyncProgress) => void): Promise<PushPlan> {
  if (!editor.doc.parent) throw new Error('This map is not part of a bigger map (it has no parent).');
  return (await computeChain(editor, decisions, true, onProgress)).plan;
}

// ---------------------------------------------------------------------------- writing

/** The document to PATCH: `base` (as loaded, or re-read after a 409) + this run's tiles, vectors,
 * names and sync base. */
function composeDoc(base: MapProjectDoc, L: Level, tileRefs: Map<string, string | null>, syncRevision: number | null): MapProjectDoc {
  const kept = base.raster.tiles.filter((t) => !tileRefs.has(`${t.layer}:${t.key}`));
  const added: TileRef[] = [];
  for (const [k, hash] of tileRefs) {
    if (!hash) continue;
    const i = k.lastIndexOf(':');
    added.push({ layer: k.slice(0, i), key: Number(k.slice(i + 1)), hash });
  }
  const tiles = [...kept, ...added].sort((a, b) => (a.layer === b.layer ? a.key - b.key : a.layer < b.layer ? -1 : 1));
  let doc: MapProjectDoc = { ...base, raster: { ...base.raster, tiles }, paths: applyVectorDelta(base.paths, L.vec.paths), regions: applyVectorDelta(base.regions, L.vec.regions) };
  if (L.namesChanged) {
    const names = mergeFeatureNames(base.featureNames, L.doc.featureNames);
    const relabel = relabelDelta(doc.labels, names);
    doc = { ...doc, featureNames: names, ...(relabel.length ? { labels: applyVectorDelta(doc.labels, { put: relabel, remove: [] }) } : {}) };
  }
  if (L.newSync && doc.parent) doc = { ...doc, parent: { ...doc.parent, sync: { ...L.newSync, ...(syncRevision !== null && !L.pendingDown ? { revision: syncRevision } : {}) } } };
  return doc;
}

async function writeAncestor(L: Level, syncRevision: number | null): Promise<number> {
  const tileRefs = new Map<string, string | null>();
  const uploads = new Map<string, Uint8Array>();
  for (const [rid, keys] of L.touched) {
    const store = L.stores.get(rid) ?? new Map();
    for (const key of keys) {
      const enc = await encodeTile(store.get(key) ?? null);
      tileRefs.set(`${rid}:${key}`, enc.hash);
      if (enc.hash && enc.bytes) uploads.set(enc.hash, enc.bytes);
    }
  }
  if (uploads.size) for (const h of await missingTiles(L.projectId, [...uploads.keys()])) await putTile(L.projectId, h, uploads.get(h)!);
  try {
    const saved = await patchMapProject(L.projectId, L.revision, { document: composeDoc(L.origDoc, L, tileRefs, syncRevision) });
    useMapProjectStore.getState().upsert(apiMapProjectToSummary(saved));
    return saved.revision;
  } catch (e) {
    if (!(e instanceof ConflictError)) throw e;
  }
  // 409: someone saved it meanwhile. Retry once on top of theirs, unless they touched what we wrote.
  const p = await getMapProject(L.projectId);
  const fresh = migrate(p.document);
  const freshRefs = new Map(fresh.raster.tiles.map((t) => [`${t.layer}:${t.key}`, t.hash]));
  for (const k of tileRefs.keys()) {
    const i = k.lastIndexOf(':');
    const was = L.refs.get(k.slice(0, i))?.get(Number(k.slice(i + 1)));
    if ((freshRefs.get(k) ?? undefined) !== was) throw new Error(`“${L.name}” was changed in the same place while it was being updated. Try “Push to parent” again.`);
  }
  for (const id of L.vecChanged) {
    const a = [...L.origDoc.paths, ...L.origDoc.regions].find((x) => x.id === id);
    const b = [...fresh.paths, ...fresh.regions].find((x) => x.id === id);
    if ((a ? itemHash(a) : null) !== (b ? itemHash(b) : null)) throw new Error(`“${L.name}” was changed in the same place while it was being updated. Try “Push to parent” again.`);
  }
  const saved = await patchMapProject(L.projectId, p.revision, { document: composeDoc(fresh, L, tileRefs, syncRevision) });
  useMapProjectStore.getState().upsert(apiMapProjectToSummary(saved));
  return saved.revision;
}

/** Apply the child's own side: "Keep parent" put-backs (one undo step) and the new base (not an
 * undo step). */
async function writeChild(editor: Editor, child: Level, upperName: string, syncRevision: number): Promise<void> {
  const label = `Kept ${upperName}'s version`;
  const rasterBack = [...child.touched].filter(([, s]) => s.size);
  const vecBack = child.vec.paths.put.length + child.vec.paths.remove.length + child.vec.regions.put.length + child.vec.regions.remove.length > 0;
  if (rasterBack.length || vecBack) await inGroup(editor, label, async () => {
    for (const [layerId, rids] of byLayer(rasterBack.map(([rid]) => rid))) {
      await editor.editRasterMulti(layerId, label, (open) => {
        for (const rid of rids) {
          const store = open(rid);
          const src = child.stores.get(rid)!;
          for (const k of child.touched.get(rid)!) store.replaceTile(k, src.get(k) ?? null);
        }
      });
    }
    if (child.vec.paths.put.length || child.vec.paths.remove.length) await editor.editVector('paths', label, child.vec.paths);
    if (child.vec.regions.put.length || child.vec.regions.remove.length) await editor.editVector('regions', label, child.vec.regions);
  });
  writeSyncBase(editor, { ...child.newSync!, ...(child.pendingDown ? {} : { revision: syncRevision }) });
}

function byLayer(rids: Iterable<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const rid of rids) {
    const owner = rasterOwner(rid);
    out.set(owner, [...(out.get(owner) ?? []), rid]);
  }
  return out;
}

async function inGroup(editor: Editor, label: string, fn: () => Promise<void>): Promise<void> {
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  const work = (async () => {
    try {
      await fn();
    } finally {
      if (own) await editor.history.endGroup();
    }
  })();
  editor.track(work);
  await work;
}

/** The sync base is bookkeeping: journaled and saved, never an undo step. */
function writeSyncBase(editor: Editor, sync: ParentSyncBase): void {
  if (!editor.doc.parent) return;
  editor.writeDoc([{ path: ['parent', 'sync'], value: sync }]);
}

export interface PushOutcome {
  plan: PushPlan;
  /** Maps written, nearest first. */
  updated: string[];
  clashes: number;
}

/** Push the open child's edits up the chain with these decisions (clash id -> choice; a clash
 * without one takes the child's version). Resolves the plan that was applied. */
export async function applyPushUp(editor: Editor, decisions: Record<string, SyncDecision> = {}, onProgress?: (p: SyncProgress) => void): Promise<PushOutcome> {
  if (!editor.doc.parent) throw new Error('This map is not part of a bigger map (it has no parent).');
  const chain = await computeChain(editor, decisions, false, onProgress);
  return writeChain(editor, chain, onProgress);
}

async function writeChain(editor: Editor, chain: Chain, onProgress?: (p: SyncProgress) => void): Promise<PushOutcome> {
  const { ancestors, child } = chain;
  const updated: string[] = [];
  // Top-down: each map's new base names the revision of the map above after its write.
  let above: number | null = null;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const U = ancestors[i];
    const needs = levelChanged(U) || !!U.newSync;
    if (!needs) {
      above = U.revision;
      continue;
    }
    onProgress?.({ message: `Updating ${U.name}…`, progress: (ancestors.length - i) / (ancestors.length + 1) });
    above = await writeAncestor(U, above);
    if (levelChanged(U)) updated.unshift(U.name);
  }
  if (ancestors.length) await writeChild(editor, child, ancestors[0].name, above ?? ancestors[0].revision);
  onProgress?.({ message: 'Done', progress: 1 });
  return { plan: chain.plan, updated, clashes: planClashes(chain.plan).length };
}

// ---------------------------------------------------------------------------- flow down

export interface FlowDownOutcome {
  /** Tiles replaced + items changed (0 = nothing came down). */
  changed: number;
  /** Changed on both maps: kept the child's (push-up will ask). */
  kept: number;
  /** No base existed: one was recorded, nothing changed. */
  established: boolean;
  parentName: string;
}

/** Bring the parent's saved edits down into the open child: ONE undo step "Updated from
 * <parent>" for whatever changed, then the new base (not an undo step). */
export async function flowDown(editor: Editor, onProgress?: (p: SyncProgress) => void): Promise<FlowDownOutcome> {
  const link = editor.doc.parent;
  if (!link) throw new Error('This map is not part of a bigger map (it has no parent).');
  await editor.idle();
  onProgress?.({ message: 'Reading the map above…', progress: 0 });
  const U = await loadLevel(link.projectId);
  const child = editorLevel(editor);
  const g = linkGeom(link, editor.doc.canvas, U.doc.canvas);
  const base = link.sync;
  const sync: ParentSyncBase = { revision: U.revision, tiles: {}, parentTiles: {}, items: { ...(base?.items ?? {}) }, at: new Date().toISOString() };
  // Stores this run does not look at (a From-context child's) keep their base as it is.
  if (base) for (const [rid, m] of Object.entries(base.tiles)) sync.tiles[rid] = { ...m };
  if (base) for (const [rid, m] of Object.entries(base.parentTiles)) sync.parentTiles[rid] = { ...m };
  const targets = repullTargets(U.doc, editor.doc, U.stores.keys(), child.stores.keys());
  onProgress?.({ message: 'Comparing with the map above…', progress: 0.2 });
  const offers = await parentOffers(U, child, link, targets);
  const replace = new Map<string, Array<[number, Uint8Array | null]>>();
  let kept = 0;
  let changed = 0;
  for (const t of targets) {
    const rid = t.rasterId;
    const off = offers.get(rid);
    if (!off) continue;
    const liveH = await levelHashes(child, rid);
    if (!base) {
      const est = establishBase(liveH, off.plain);
      sync.tiles[rid] = est.tiles;
      sync.parentTiles[rid] = est.parentTiles;
      continue;
    }
    // Where only the parent changed, the child takes the FINAL tile (its own detail re-applied).
    const fd = flowDownTiles(liveH, off, { tiles: base.tiles[rid], parentTiles: base.parentTiles[rid] });
    sync.tiles[rid] = fd.tiles;
    sync.parentTiles[rid] = fd.parentTiles;
    if (fd.replace.length) replace.set(rid, fd.replace);
    changed += fd.replace.length;
    kept += fd.kept.length;
  }
  let paths: VectorDelta<PathItem> = { put: [], remove: [] };
  let regions: VectorDelta<RegionItem> = { put: [], remove: [] };
  // A From-context child was given no paths or territories: only names come down to it.
  if (link.mode !== 'context') {
    // Creation leaves `items` empty: the copies it made are adopted as synced, as they are.
    sync.items = adoptCopiedItems(editor.doc, U.doc, sync.items);
    if (base) {
      const fv = flowDownVectors(U.doc, editor.doc, g, sync.items, parentLayerIds(editor.doc));
      sync.items = fv.items;
      paths = fv.paths;
      regions = fv.regions;
      kept += fv.kept.length;
      changed += paths.put.length + paths.remove.length + regions.put.length + regions.remove.length;
    }
  }
  const names = mergeFeatureNames(editor.doc.featureNames, U.doc.featureNames);
  const namesChanged = names !== editor.doc.featureNames;
  if (namesChanged) changed++;

  const label = `Updated from ${U.name}`;
  if (changed) {
    onProgress?.({ message: 'Applying…', progress: 0.85 });
    // A layer that refuses the write (locked / hidden / busy) keeps its OLD base, so the change
    // still counts as "came from the parent" next time instead of being forgotten.
    const unbase = (ids: Iterable<string>) => {
      for (const id of ids) {
        if (base!.items[id] === undefined) delete sync.items[id];
        else sync.items[id] = base!.items[id];
      }
    };
    await inGroup(editor, label, async () => {
      for (const [layerId, rids] of byLayer(replace.keys())) {
        const ok = await editor.editRasterMulti(layerId, label, (open) => {
          for (const rid of rids) {
            const store = open(rid);
            for (const [key, tile] of replace.get(rid)!) store.replaceTile(key, tile);
          }
        });
        if (!ok)
          for (const rid of rids) {
            sync.tiles[rid] = { ...(base!.tiles[rid] ?? {}) };
            sync.parentTiles[rid] = { ...(base!.parentTiles[rid] ?? {}) };
          }
      }
      if ((paths.put.length || paths.remove.length) && !(await editor.editVector('paths', label, paths))) unbase([...paths.put.map((p) => p.id), ...paths.remove]);
      if ((regions.put.length || regions.remove.length) && !(await editor.editVector('regions', label, regions))) unbase([...regions.put.map((p) => p.id), ...regions.remove]);
      if (namesChanged) {
        await editor.patch(label, [{ path: ['featureNames'], value: names }]);
        const relabel = relabelDelta(editor.doc.labels, names);
        if (relabel.length) await editor.editVector('labels', label, { put: relabel, remove: [] });
      }
    });
  }
  writeSyncBase(editor, sync);
  onProgress?.({ message: 'Done', progress: 1 });
  return { changed, kept, established: !base, parentName: U.name };
}

// ---------------------------------------------------------------------------- the save hook

const sameMap = (a: Record<string, string>, b: Record<string, string> | undefined) => {
  const bk = Object.keys(b ?? {});
  if (Object.keys(a).length !== bk.length) return false;
  for (const k of bk) if (a[k] !== b![k]) return false;
  return true;
};

/** Local, no fetch: has the open child changed anything since its last sync? (Rasters and
 * vectors are not compared for a From-context child - they never sync.) */
export async function childHasEdits(editor: Editor): Promise<boolean> {
  const link = editor.doc.parent;
  const sync = link?.sync;
  if (!link || !sync) return false;
  const context = link.mode === 'context';
  if (!context) for (const rid of Object.keys(sync.tiles)) if (!sameMap(await editorHashes(editor, rid), sync.tiles[rid])) return true;
  if (!context) {
    const ids = new Set<string>();
    for (const it of [...editor.doc.paths, ...editor.doc.regions]) {
      ids.add(it.id);
      const b = sync.items[it.id];
      if (b === undefined || (isLocalItem(b) ? b !== LOCAL_ITEM + itemHash(it) : b !== itemHash(it))) return true;
    }
    for (const [id, b] of Object.entries(sync.items)) if (!ids.has(id) && !isLocalItem(b)) return true;
  }
  return !!editor.doc.featureNames && sync.at !== undefined && Object.values(editor.doc.featureNames).some((n) => n.at > sync.at!);
}

/** Clashes waiting for the DM: the host (ParentSyncDialog) listens. */
export interface ParentSyncRequest {
  editor: Editor;
  plan: PushPlan;
  /** Opened by the save hook (true) or by "Push to parent…" (false). */
  auto: boolean;
}

const requestListeners = new Set<(r: ParentSyncRequest) => void>();
export function onParentSyncRequest(fn: (r: ParentSyncRequest) => void): () => void {
  requestListeners.add(fn);
  return () => requestListeners.delete(fn);
}
export function requestParentSyncDialog(r: ParentSyncRequest): void {
  for (const fn of requestListeners) fn(r);
}

const running = new WeakMap<Editor, Promise<unknown>>();
/** Clash sets the DM answered "Not now" to, per editor: the save hook won't ask again until the
 * clashes change. */
const dismissed = new WeakMap<Editor, string>();

export const clashKey = (plan: PushPlan) => planClashes(plan).map((c) => c.id).sort().join('|');
export function dismissParentSync(editor: Editor, plan: PushPlan): void {
  dismissed.set(editor, clashKey(plan));
}

/** One sync at a time per editor. */
export function exclusive<T>(editor: Editor, work: () => Promise<T>): Promise<T> {
  const prev = running.get(editor) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(work);
  running.set(editor, next);
  return next;
}

/** After a successful save: push up silently when nothing clashes, ask when something does,
 * do nothing when push-up is off. Never throws. */
export function pushUpAfterSave(editor: Editor): Promise<void> {
  const link = editor.doc.parent;
  if (!link || editor.doc.mode !== 'atlas' || !pushUpEnabled(link) || !link.sync) return Promise.resolve();
  return exclusive(editor, async () => {
    try {
      if (!(await childHasEdits(editor))) return;
      const chain = await computeChain(editor, {}, true);
      const clashes = planClashes(chain.plan);
      if (clashes.length) {
        const key = clashKey(chain.plan);
        if (dismissed.get(editor) !== key) requestParentSyncDialog({ editor, plan: chain.plan, auto: true });
        return;
      }
      if (planIsEmpty(chain.plan) && !chain.child.newSync) return;
      // No clash: nothing to ask, write it (previews were only for a dialog that is not needed).
      await writeChain(editor, chain);
    } catch (e) {
      editor.notify(`Could not update the maps above: ${e instanceof Error ? e.message : String(e)}`, 'warning');
    }
  });
}

/** "Update maps above automatically" (doc.parent.pushUp): a setting - journaled and saved, never
 * an undo step. Resolves the new value. */
export function setPushUp(editor: Editor, on: boolean): boolean {
  if (!editor.doc.parent) throw new Error('This map is not part of a bigger map (it has no parent).');
  if (pushUpEnabled(editor.doc.parent) !== on) editor.writeDoc([{ path: ['parent', 'pushUp'], value: on }]);
  return on;
}

/** On opening a child: bring the parent's edits down when it was saved since the last sync (or
 * no base exists yet). Quiet unless something changed. Never throws. */
export function flowDownOnOpen(editor: Editor): Promise<void> {
  const link = editor.doc.parent;
  if (!link || editor.doc.mode !== 'atlas') return Promise.resolve();
  return exclusive(editor, async () => {
    try {
      if (link.sync) {
        const p = await getMapProject(link.projectId);
        if (p.revision <= link.sync.revision) return;
      }
      const out = await flowDown(editor);
      if (out.changed) editor.notify(`Updated from ${out.parentName}${out.kept ? ` - kept your own version in ${out.kept} place${out.kept === 1 ? '' : 's'}` : ''} (one undo step).`, 'info');
    } catch (e) {
      editor.notify(`Could not check the map above for changes: ${e instanceof Error ? e.message : String(e)}`, 'warning');
    }
  });
}
