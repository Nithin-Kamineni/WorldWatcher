/** The editor core (Plan/04 §3.1): document + raster tiles + command bus + history + journal +
 * autosave + tools + camera. Plain TypeScript - no React, no Pixi - so all of it is testable in
 * node and React never sits in a hot path.
 *
 * Who talks to it:
 *   - the canvas input layer feeds pointer samples to the active tool (no React involved, S1);
 *   - the renderer reads `doc` (compared by identity each frame) and drains the tiles' 'render'
 *     dirty channel;
 *   - React subscribes and re-renders at most once per animation frame (`schedule`).
 *
 * Every state change goes through `writeDoc` / `writeRaster` (commands.ts EditorWrites), which
 * apply it, journal it (S5) and mark the project dirty for autosave. */
import { Camera } from '../../engine/Camera';
import { SparseMaskTiles, type Dab } from '../../engine/maskTiles';
import { CompositeCommand, DocPatchCommand, ObjectCommand, RasterCommand, setIn, VectorCommand, type DocWrite, type EditorWrites, type Path, type TileWrite } from './commands/commands';
import { History, type Command, type SpillStore } from './commands/History';
import { MultiRasterEdit } from './commands/multiRaster';
import { ownsRaster, rasterOwner } from './document/rasterIds';
import { allLayers, findLayer, makeLayer } from './document/createDocument';
import { docFloors, layerFloor } from './document/battle';
import { StaticAssetCatalog, type AssetCatalog } from './assets/types';
import { migrate } from './document/migrate';
import { ObjectIndex } from './objects/ObjectIndex';
import { StampPalette } from './objects/palette';
import { applyObjectDelta, DEFAULT_SHADOW, type ObjectDelta, type PlacedObject } from './document/objects';
import { applyVectorDelta, COLLECTION_LAYER_KIND, VECTOR_COLLECTIONS, VECTOR_LAYER_NOUN, type VectorCollection, type VectorDelta, type VectorItem, type VectorItemMap } from './document/vector';
import { VectorIndex } from './vector/VectorIndex';
import { RASTER_KINDS, KIND_GROUP, type Layer, type LayerKind, type MapProjectDoc, type TileRef } from './document/types';
import { Journal, readRecoverable, type JournalStore, type Recoverable } from './io/journal';
import { rasterStoreFormat } from './paint/colourLayer';
import type { TileCodec } from './raster/codec';
import { syncRegionOps, type RegionOps } from './raster/regionOps';
import { SelectionState } from './selection';
import type { PointerSample, Tool, ToolOptionValues } from './tools/types';

// ------------------------------------------------------------------------------ persistence API

const EMPTY_OBJECTS: readonly PlacedObject[] = Object.freeze([]);

/** A live object stroke journals its net change at most this often (ED4a 7). */
export const OBJECT_JOURNAL_FLUSH_MS = 1000;

/** One layer's part of an object stroke. A stroke spans several of them when the selection does
 * (Plan/11 UI4 / D11), and they seal as ONE undo step. */
interface ObjectStrokeLayer {
  layerId: string;
  before: readonly PlacedObject[];
  /** The stroke's net change so far (undo step). */
  put: Map<string, PlacedObject>;
  remove: Set<string>;
  /** The net change since the last journal flush. */
  jPut: Map<string, PlacedObject>;
  jRemove: Set<string>;
}

interface ObjectStrokeState {
  label: string;
  /** Insertion ordered; one entry for a plain single-layer stroke. */
  layers: Map<string, ObjectStrokeLayer>;
  journaled: boolean;
  lastFlush: number;
  loud: boolean;
}

export class ConflictError extends Error {
  readonly currentRevision: number | null;
  constructor(currentRevision: number | null) {
    super('This map changed in another tab.');
    this.currentRevision = currentRevision;
  }
}

/** What the editor needs from the server (api/resources/mapProjects.ts implements it). */
export interface ProjectApi {
  /** PATCH with If-Match. Throws ConflictError on 409. */
  saveDocument(projectId: string, revision: number, document: MapProjectDoc): Promise<{ revision: number }>;
  missingTiles(projectId: string, hashes: string[]): Promise<string[]>;
  putTile(projectId: string, hash: string, bytes: Uint8Array): Promise<void>;
  fetchTiles(projectId: string, hashes: string[]): Promise<Map<string, Uint8Array>>;
}

export interface OpenProject {
  id: string;
  name: string;
  revision: number;
  document: unknown;
}

export interface EditorDeps {
  api: ProjectApi;
  codec: TileCodec;
  journalStore: JournalStore;
  spill: SpillStore;
  ramCapBytes: number;
  diskCapBytes: number;
  /** How React notifications are batched. Browser: requestAnimationFrame. Tests: synchronous. */
  schedule?: (fn: () => void) => void;
  /** Idle time before an autosave (Plan/04 §3.3: 5 s), and the longest a save may wait while
   * edits keep coming. 0 disables autosave (tests drive save() themselves). */
  autosaveMs?: number;
  autosaveMaxWaitMs?: number;
  onDropped?: (count: number) => void;
  /** Where big lasso jobs run. Browser: `raster.worker` (createWorkerRegionOps). Default: here. */
  regionOps?: RegionOps;
}

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

/** An undo step recorded by `editVectorStep` - opaque; only good for passing back as `foldInto`. */
export interface UndoStepHandle {
  readonly label: string;
}

export interface EditorNotice {
  id: number;
  message: string;
  severity: 'info' | 'warning' | 'error' | 'success';
}

const DEFAULT_OPTIONS: ToolOptionValues = { size: 256, hardness: 0.5, strength: 1 };

export class Editor implements EditorWrites {
  readonly projectId: string;
  name: string;
  revision: number;
  doc: MapProjectDoc;
  readonly camera = new Camera();
  readonly history: History<EditorWrites>;
  readonly journal: Journal;
  readonly raster = new Map<string, SparseMaskTiles>();
  readonly tools = new Map<string, Tool>();
  activeToolId = 'brush';
  activeLayerId: string | null = null;
  /** Per-tool option values; the UI keeps them in useEditorUiStore and writes them here. */
  options: Record<string, ToolOptionValues> = {};
  status: SaveStatus = 'saved';
  lastSavedAt: number | null = null;
  lastError: string | null = null;
  notice: EditorNotice | null = null;
  /** Journal records waiting for the user's "Recover unsaved changes?" answer. */
  recoverable: Recoverable | null = null;
  /** Bumped on every notification; what useSyncExternalStore reads. */
  version = 0;
  /** Bumped on every write (doc or raster). */
  writeSeq = 0;
  /** Lasso selection, paste ghost and raster clipboard - UI state, never journaled. */
  readonly selection = new SelectionState();
  /** Phase 4 stamp catalogue (assets/types.ts). EditorPage installs the real one
   * (assets/catalog.ts); tests keep the empty static one. */
  get assets(): AssetCatalog {
    return this.catalog;
  }
  set assets(c: AssetCatalog) {
    this.catalog = c;
    this.objectIndex.setCatalog(c);
    this.objectIndex.rebuild(this.doc.objects);
  }
  private catalog: AssetCatalog = new StaticAssetCatalog();
  /** Spatial index of every stamps layer's objects, kept in step from writeObjects deltas. */
  readonly objectIndex = new ObjectIndex(this.catalog);
  /** Which assets the object tools place (the asset browser writes it). UI state, not journaled. */
  readonly palette = new StampPalette();
  /** Layers with an async raster edit in flight (editRasterAsync): no other edit may start. */
  private readonly busyLayers = new Set<string>();
  private readonly objectListeners = new Set<(layerId: string | null, delta: ObjectDelta | null) => void>();
  private objectStroke: ObjectStrokeState | null = null;
  /** Phase 5: spatial index of every path, territory and shape, kept in step from writeVector. */
  readonly vectorIndex = new VectorIndex();
  private readonly vectorListeners = new Set<(coll: VectorCollection | null, delta: VectorDelta | null) => void>();
  private vectorStroke: { coll: VectorCollection; label: string; before: readonly VectorItem[]; put: Map<string, VectorItem>; remove: Set<string> } | null = null;
  /** Phase 7: the floor the editor shows and edits (UI state, not journaled). New layers go on it;
   * the scene hides every other floor's layers (document/battle.ts `offFloorLayerIds`). */
  private activeFloor: string | null = null;
  private readonly floorListeners = new Set<(floorId: string) => void>();

  private readonly deps: EditorDeps;
  private readonly listeners = new Set<() => void>();
  private emitScheduled = false;
  private stroke: { cmd: RasterCommand; store: SparseMaskTiles } | null = null;
  /** An open multi-store stroke (beginMultiStroke): one RasterCommand per raster id touched. */
  private multi: MultiRasterEdit | null = null;
  private commits: Promise<void> = Promise.resolve();
  private saving: Promise<boolean> | null = null;
  private saveAgain = false;
  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  private firstDirtyAt: number | null = null;
  private retryMs = 2000;
  private noticeSeq = 0;
  private disposed = false;

  constructor(project: { id: string; name: string; revision: number }, doc: MapProjectDoc, deps: EditorDeps) {
    this.projectId = project.id;
    this.name = project.name;
    this.revision = project.revision;
    this.doc = doc;
    this.deps = deps;
    this.journal = new Journal(deps.journalStore);
    this.history = new History<EditorWrites>({
      ramCapBytes: deps.ramCapBytes,
      diskCapBytes: deps.diskCapBytes,
      spill: deps.spill,
      onDropped: (n) => {
        this.notify(`Undo history is full: the oldest ${n} step${n === 1 ? '' : 's'} can no longer be undone.`, 'warning');
        deps.onDropped?.(n);
      },
    });
    this.history.subscribe(() => this.emit());
    this.objectIndex.attach(this);
    this.vectorIndex.attach(this);
    for (const l of allLayers(doc)) if (RASTER_KINDS.has(l.kind)) this.rasterFor(l.id);
    this.activeLayerId = defaultActiveLayer(doc);
  }

  /** Load a project: migrate the document, download and inflate its tiles, look for a journal
   * left by a crash. `onProgress(done, total)` reports tile loading (U8). */
  static async open(project: OpenProject, deps: EditorDeps, onProgress?: (done: number, total: number) => void): Promise<Editor> {
    const doc = migrate(project.document);
    const editor = new Editor(project, doc, deps);
    await editor.loadTiles(onProgress);
    const rec = await readRecoverable(deps.journalStore, project.id);
    if (rec) editor.recoverable = rec;
    else await editor.journal.reset(project.id, project.revision);
    return editor;
  }

  private async loadTiles(onProgress?: (done: number, total: number) => void): Promise<void> {
    const refs = this.doc.raster.tiles;
    const total = refs.length;
    onProgress?.(0, total);
    const BATCH = 128;
    for (let i = 0; i < refs.length; i += BATCH) {
      const part = refs.slice(i, i + BATCH);
      const bytes = await this.deps.api.fetchTiles(this.projectId, [...new Set(part.map((r) => r.hash))]);
      const raws = await this.deps.codec.inflate(part.map((r) => bytes.get(r.hash) ?? null));
      part.forEach((r, j) => {
        const raw = raws[j];
        if (raw) this.rasterFor(r.layer).putTile(r.key, raw);
      });
      onProgress?.(Math.min(total, i + BATCH), total);
    }
    // Loaded tiles are already on the server: nothing for autosave to do.
    for (const store of this.raster.values()) store.drain('save');
  }

  // ---------------------------------------------------------------------------- notify

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getVersion = (): number => this.version;

  /** Batched: React hears about changes at most once per scheduled tick. */
  emit(): void {
    if (this.emitScheduled || this.disposed) return;
    this.emitScheduled = true;
    const run = () => {
      this.emitScheduled = false;
      this.version++;
      for (const l of this.listeners) l();
    };
    if (this.deps.schedule) this.deps.schedule(run);
    else run();
  }

  notify(message: string, severity: EditorNotice['severity'] = 'info'): void {
    this.notice = { id: ++this.noticeSeq, message, severity };
    this.emit();
  }

  // ---------------------------------------------------------------------------- writes

  rasterFor(layerId: string): SparseMaskTiles {
    let store = this.raster.get(layerId);
    if (!store) {
      // RGBA colour layers keep their own scale and channel count (paint/colourLayer.ts).
      store = new SparseMaskTiles({ width: this.doc.canvas.width, height: this.doc.canvas.height, ...rasterStoreFormat(findLayer(this.doc, layerId), this.doc.raster) });
      this.raster.set(layerId, store);
    }
    return store;
  }

  writeDoc(writes: DocWrite[]): void {
    let doc = this.doc;
    for (const w of writes) doc = setIn(doc, w.path, w.value);
    this.doc = doc;
    // Phase 9 canvas resize (canvas/resizeCommand.ts): a new canvas size gets fresh, EMPTY stores
    // of that size; the resize step then writes the remapped tiles (undo: the old ones). Doing it
    // here, in the funnel, is what makes journal replay rebuild the same stores.
    for (const [id, store] of this.raster) {
      if (store.width === doc.canvas.width && store.height === doc.canvas.height) continue;
      this.raster.set(id, new SparseMaskTiles({ width: doc.canvas.width, height: doc.canvas.height, ...rasterStoreFormat(findLayer(doc, id), doc.raster) }));
    }
    for (const l of allLayers(doc)) if (RASTER_KINDS.has(l.kind)) this.rasterFor(l.id);
    if (this.activeLayerId && !findLayer(doc, this.activeLayerId)) this.activeLayerId = defaultActiveLayer(doc);
    void this.journal.append({ t: 'doc', writes });
    this.touched();
  }

  writeRaster(layerId: string, tiles: TileWrite[]): void {
    const store = this.rasterFor(layerId);
    for (const t of tiles) store.putTile(t.key, t.raw);
    void this.journal.append({ t: 'raster', layer: layerId, tiles: tiles.map((t) => ({ key: t.key, bytes: t.deflated })) });
    this.touched();
  }

  /** Phase 4: put/remove placed objects on one stamps layer. The ONE way objects change (fresh
   * edits, undo, redo, journal replay); listeners (`onObjects`: ObjectIndex, ObjectRenderer) get
   * the delta so they update incrementally instead of diffing a 50k array. */
  writeObjects(layerId: string, delta: ObjectDelta): void {
    this.applyObjects(layerId, delta, true);
  }

  /** writeObjects with the journal optional: a live object stroke journals its NET change in
   * batches (`flushObjectJournal`) instead of every frame - a 1,000-stamp drag used to append the
   * whole moving set ~60 times a second. Replaying the net delta gives the same objects as
   * replaying every write (each id ends at its last put / remove). Writes inside a stroke don't
   * wake React (like vector strokes, ED5a 12) unless the stroke asked to (`loud`). */
  private applyObjects(layerId: string, delta: ObjectDelta, journal: boolean): void {
    if (delta.put.length === 0 && delta.remove.length === 0) return;
    this.doc = setIn(this.doc, ['objects', layerId], applyObjectDelta(this.doc.objects[layerId], delta));
    if (journal) void this.journal.append({ t: 'objects', layer: layerId, delta });
    for (const l of this.objectListeners) l(layerId, delta);
    this.touched(!!this.objectStroke && !this.objectStroke.loud);
  }

  /** Subscribe to object deltas (after they apply to `doc`). Also called with `null` delta when
   * the whole document was replaced (load) - rebuild from `doc.objects` then. */
  onObjects(listener: (layerId: string | null, delta: ObjectDelta | null) => void): () => void {
    this.objectListeners.add(listener);
    return () => this.objectListeners.delete(listener);
  }

  objectsOf(layerId: string): readonly PlacedObject[] {
    return this.doc.objects[layerId] ?? EMPTY_OBJECTS;
  }

  /** Why objects on `layerId` can't be edited right now, or null. */
  objectEditBlocker(layerId: string | null | undefined): string | null {
    const layer = layerId ? findLayer(this.doc, layerId) : undefined;
    if (!layer) return 'Pick a stamps layer first.';
    if (layer.kind !== 'stamps') return `"${layer.name}" is not a stamps layer - pick or add one in the Objects group.`;
    if (layer.locked) return `"${layer.name}" is locked.`;
    if (!layer.visible) return `"${layer.name}" is hidden.`;
    return null;
  }

  /** GENERIC OBJECT EDIT - one undo step: apply `delta` now, journal it, push it to history.
   * Resolves false (with a notice) when the layer can't be edited or the delta is empty. Inside
   * an automation batch it joins the batch's step. Ends an open object stroke first. */
  editObjects(layerId: string, label: string, delta: ObjectDelta): Promise<boolean> {
    if (this.objectStroke) void this.endObjectStroke();
    const blocked = this.objectEditBlocker(layerId);
    if (blocked) {
      this.notify(blocked, 'warning');
      return Promise.resolve(false);
    }
    const cmd = ObjectCommand.fromState(label, layerId, this.doc.objects[layerId], delta);
    if (cmd.empty) return Promise.resolve(false);
    return this.run(cmd).then(() => true);
  }

  /** OBJECT STROKE - a scatter/eraser/move drag: `objectStrokeAdd` applies each delta LIVE,
   * `endObjectStroke` records the whole drag as ONE undo step without re-applying it,
   * `cancelObjectStroke` (Esc) puts everything back and records nothing. The journal gets the
   * stroke's net change at most every OBJECT_JOURNAL_FLUSH_MS and at the end (a crash loses at
   * most that much of a stroke). Live writes are quiet - React hears once, at the end - unless
   * `opts.loud` (a properties-panel slider preview, whose controls read the objects). Returns
   * false (notice) when the layer can't be edited. */
  beginObjectStroke(layerId: string, label: string, opts?: { loud?: boolean }): boolean {
    return this.beginObjectStrokeOn([layerId], label, opts);
  }

  /** A stroke spanning several stamps layers (a cross-layer selection drag, Plan/11 UI4): every
   * layer is checked first - one blocked layer refuses the whole stroke rather than half-moving
   * the set - and the whole thing seals as ONE undo step (a CompositeCommand). */
  beginObjectStrokeOn(layerIds: readonly string[], label: string, opts?: { loud?: boolean }): boolean {
    if (this.objectStroke) void this.endObjectStroke();
    const ids = [...new Set(layerIds)];
    if (!ids.length) return false;
    for (const id of ids) {
      const blocked = this.objectEditBlocker(id);
      if (blocked) {
        this.notify(blocked, 'warning');
        return false;
      }
    }
    const layers = new Map<string, ObjectStrokeLayer>();
    for (const id of ids) layers.set(id, { layerId: id, before: this.doc.objects[id] ?? EMPTY_OBJECTS, put: new Map(), remove: new Set(), jPut: new Map(), jRemove: new Set() });
    this.objectStroke = { label, layers, journaled: false, lastFlush: Date.now(), loud: !!opts?.loud };
    return true;
  }

  get objectStroking(): boolean {
    return !!this.objectStroke;
  }

  /** The layers an open stroke covers (empty when none is open). */
  get objectStrokeLayers(): string[] {
    return this.objectStroke ? [...this.objectStroke.layers.keys()] : [];
  }

  objectStrokeAdd(delta: ObjectDelta): void {
    const s = this.objectStroke;
    if (!s) return;
    const first = s.layers.keys().next();
    if (first.done) return;
    this.objectStrokeAddOn(first.value, delta);
  }

  /** Apply part of a multi-layer stroke to one of its layers. */
  objectStrokeAddOn(layerId: string, delta: ObjectDelta): void {
    const s = this.objectStroke;
    const part = s?.layers.get(layerId);
    if (!s || !part) return;
    for (const o of delta.put) {
      part.put.set(o.id, o);
      part.remove.delete(o.id);
      part.jPut.set(o.id, o);
      part.jRemove.delete(o.id);
    }
    for (const id of delta.remove) {
      part.put.delete(id);
      part.remove.add(id);
      part.jPut.delete(id);
      part.jRemove.add(id);
    }
    this.applyObjects(layerId, delta, false);
    if (Date.now() - s.lastFlush >= OBJECT_JOURNAL_FLUSH_MS) this.flushObjectJournal(s);
  }

  /** Journal what the open stroke changed since the last flush, one net delta per layer. */
  private flushObjectJournal(s: ObjectStrokeState): void {
    s.lastFlush = Date.now();
    for (const part of s.layers.values()) {
      if (part.jPut.size === 0 && part.jRemove.size === 0) continue;
      void this.journal.append({ t: 'objects', layer: part.layerId, delta: { put: [...part.jPut.values()], remove: [...part.jRemove] } });
      part.jPut = new Map();
      part.jRemove = new Set();
      s.journaled = true;
    }
  }

  /** Seal the stroke as one undo step (nothing recorded if it changed nothing). */
  endObjectStroke(label?: string): Promise<void> {
    const s = this.objectStroke;
    if (!s) return Promise.resolve();
    this.flushObjectJournal(s);
    this.objectStroke = null;
    const text = label ?? s.label;
    const cmds: ObjectCommand[] = [];
    for (const part of s.layers.values()) {
      const cmd = ObjectCommand.fromState(text, part.layerId, part.before, { put: [...part.put.values()], remove: [...part.remove] });
      if (!cmd.empty) cmds.push(cmd);
    }
    // The stroke's writes were quiet: tell React now (status, counts, history).
    this.emit();
    if (!cmds.length) return Promise.resolve();
    const push = this.history.push(cmds.length === 1 ? cmds[0] : new CompositeCommand(text, cmds));
    this.commits = this.commits.then(() => push).catch(() => undefined);
    return push;
  }

  /** Esc mid-drag: restore every object the stroke touched and record nothing. If part of the
   * stroke already reached the journal, the restore is journaled too, so replay stays exact. */
  cancelObjectStroke(): void {
    const s = this.objectStroke;
    if (!s) return;
    if (s.journaled) this.flushObjectJournal(s);
    this.objectStroke = null;
    for (const part of s.layers.values()) {
      const net: ObjectDelta = { put: [...part.put.values()], remove: [...part.remove] };
      this.applyObjects(part.layerId, ObjectCommand.fromState(s.label, part.layerId, part.before, net).inverse, s.journaled);
    }
  }

  /** Several stamps layers edited as ONE undo step (a cross-layer transform, delete, style...).
   * Every layer is checked before anything applies. Resolves false (with a notice) when a layer
   * refuses or nothing changes. */
  editObjectsAcross(label: string, parts: ReadonlyArray<{ layerId: string; delta: ObjectDelta }>): Promise<boolean> {
    const live = parts.filter((p) => p.delta.put.length || p.delta.remove.length);
    if (!live.length) return Promise.resolve(false);
    if (live.length === 1) return this.editObjects(live[0].layerId, label, live[0].delta);
    if (this.objectStroke) void this.endObjectStroke();
    for (const p of live) {
      const blocked = this.objectEditBlocker(p.layerId);
      if (blocked) {
        this.notify(blocked, 'warning');
        return Promise.resolve(false);
      }
    }
    const cmds = live.map((p) => ObjectCommand.fromState(label, p.layerId, this.doc.objects[p.layerId], p.delta)).filter((c) => !c.empty);
    if (!cmds.length) return Promise.resolve(false);
    return this.run(cmds.length === 1 ? cmds[0] : new CompositeCommand(label, cmds)).then(() => true);
  }

  // ---------------------------------------------------------------------------- vector (Phase 5)

  /** Put/remove paths, territories or shapes. The ONE way they change (fresh edits, undo, redo,
   * journal replay); `onVector` listeners (VectorIndex, the renderers) get the delta. */
  writeVector(coll: VectorCollection, delta: VectorDelta): void {
    if (delta.put.length === 0 && delta.remove.length === 0) return;
    this.doc = setIn(this.doc, [coll], applyVectorDelta(this.doc[coll] as readonly VectorItem[], delta));
    void this.journal.append({ t: 'vector', coll, delta });
    for (const l of this.vectorListeners) l(coll, delta);
    // A live drag writes every frame; the renderers and overlays follow deltas and their own
    // versions, so React (the whole page re-rendering, ~4 ms) hears once, when the stroke ends.
    this.touched(!!this.vectorStroke);
  }

  /** Subscribe to vector deltas (after they apply to `doc`); `null` = rebuild from `doc`. */
  onVector(listener: (coll: VectorCollection | null, delta: VectorDelta | null) => void): () => void {
    this.vectorListeners.add(listener);
    return () => this.vectorListeners.delete(listener);
  }

  /** The item with this id, or undefined. */
  vectorItem<C extends VectorCollection>(coll: C, id: string): VectorItemMap[C] | undefined {
    return (this.doc[coll] as unknown as ReadonlyArray<VectorItemMap[C]>).find((it) => it.id === id);
  }

  /** Why items of `coll` on `layerId` can't be edited, or null. Paths and shapes need a `paths`
   * layer, territories a `regions` layer, labels a `labels` layer, overlays an `overlays` layer. */
  vectorEditBlocker(coll: VectorCollection, layerId: string | null | undefined): string | null {
    const kind = COLLECTION_LAYER_KIND[coll];
    const layer = layerId ? findLayer(this.doc, layerId) : undefined;
    const what = VECTOR_LAYER_NOUN[kind];
    if (!layer) return `Pick a ${what} layer first.`;
    if (layer.kind !== kind) return `"${layer.name}" is not a ${what} layer.`;
    if (layer.locked) return `"${layer.name}" is locked.`;
    if (!layer.visible) return `"${layer.name}" is hidden.`;
    return null;
  }

  /** Every layer a delta touches: the put items' layers, and the current layer of every item it
   * replaces or removes. */
  private deltaLayers(coll: VectorCollection, delta: VectorDelta): Set<string> {
    const out = new Set<string>();
    for (const it of delta.put) out.add(it.layer);
    const ids = new Set(delta.remove);
    for (const it of delta.put) ids.add(it.id);
    if (ids.size) for (const it of this.doc[coll] as readonly VectorItem[]) if (ids.has(it.id)) out.add(it.layer);
    return out;
  }

  /** GENERIC VECTOR EDIT - one undo step. Resolves false (with a notice) when a touched layer
   * can't be edited or the delta is empty. Inside an automation batch it joins the batch's step. */
  editVector(coll: VectorCollection, label: string, delta: VectorDelta): Promise<boolean> {
    return this.editVectorStep(coll, label, delta).then((step) => !!step);
  }

  /** `editVector` that resolves an opaque handle to the undo step it recorded (null = refused or
   * empty). Passing that handle back as `foldInto` makes the new edit part of THAT step instead of
   * a new one, while it is still the newest step (`History.pushFolded`) - place pin + link pin is
   * one undo step (ED8a 3). Only the recording differs: the write and the journal are editVector's. */
  editVectorStep(coll: VectorCollection, label: string, delta: VectorDelta, foldInto?: UndoStepHandle | null, foldLabel?: string): Promise<UndoStepHandle | null> {
    if (this.vectorStroke) void this.endVectorStroke();
    for (const layerId of this.deltaLayers(coll, delta)) {
      const blocked = this.vectorEditBlocker(coll, layerId);
      if (blocked) {
        this.notify(blocked, 'warning');
        return Promise.resolve(null);
      }
    }
    const cmd = VectorCommand.fromState(label, coll, this.doc[coll] as readonly VectorItem[], delta);
    if (cmd.empty) return Promise.resolve(null);
    if (!foldInto) return this.run(cmd).then(() => cmd as UndoStepHandle);
    const applied = cmd.redo(this);
    const push = Promise.resolve(applied).then(() => this.history.pushFolded(cmd, foldInto as unknown as Command<EditorWrites>, foldLabel));
    this.commits = this.commits.then(() => push).catch(() => undefined);
    return push.then(() => cmd as UndoStepHandle);
  }

  /** VECTOR STROKE - a point drag, a live path draw: `vectorStrokeAdd` applies each delta LIVE
   * (journaled), `endVectorStroke` records the net change as ONE undo step, `cancelVectorStroke`
   * (Esc) puts everything back and records nothing. `layerId` is checked like editVector. */
  beginVectorStroke(coll: VectorCollection, layerId: string, label: string): boolean {
    if (this.vectorStroke) void this.endVectorStroke();
    const blocked = this.vectorEditBlocker(coll, layerId);
    if (blocked) {
      this.notify(blocked, 'warning');
      return false;
    }
    this.vectorStroke = { coll, label, before: this.doc[coll] as readonly VectorItem[], put: new Map(), remove: new Set() };
    return true;
  }

  get vectorStroking(): boolean {
    return !!this.vectorStroke;
  }

  vectorStrokeAdd(delta: VectorDelta): void {
    const s = this.vectorStroke;
    if (!s) return;
    for (const it of delta.put) {
      s.put.set(it.id, it);
      s.remove.delete(it.id);
    }
    for (const id of delta.remove) {
      s.put.delete(id);
      s.remove.add(id);
    }
    this.writeVector(s.coll, delta);
  }

  endVectorStroke(label?: string): Promise<void> {
    const s = this.vectorStroke;
    if (!s) return Promise.resolve();
    this.vectorStroke = null;
    const net: VectorDelta = { put: [...s.put.values()], remove: [...s.remove] };
    const cmd = VectorCommand.fromState(label ?? s.label, s.coll, s.before, net);
    // The stroke's writes were quiet: tell React now (status, history).
    this.emit();
    if (cmd.empty) return Promise.resolve();
    const push = this.history.push(cmd);
    this.commits = this.commits.then(() => push).catch(() => undefined);
    return push;
  }

  /** Esc mid-drag: restore every item the stroke touched to its state before the stroke. */
  cancelVectorStroke(): void {
    const s = this.vectorStroke;
    if (!s) return;
    this.vectorStroke = null;
    const net: VectorDelta = { put: [...s.put.values()], remove: [...s.remove] };
    this.writeVector(s.coll, VectorCommand.fromState(s.label, s.coll, s.before, net).inverse);
  }

  inflate(tiles: Array<Uint8Array | null>): Promise<Array<Uint8Array | null>> {
    return this.deps.codec.inflate(tiles);
  }

  /** `quiet`: don't wake React (live vector strokes - the first write of a drag would otherwise
   * re-render the whole page for the "unsaved" badge, ~30 ms; the stroke's end emits instead). */
  private touched(quiet = false): void {
    this.writeSeq++;
    this.status = this.status === 'conflict' ? 'conflict' : 'dirty';
    this.scheduleAutosave();
    if (!quiet) this.emit();
  }

  /** Apply a command now and record it as one undo step. */
  run(cmd: Command<EditorWrites>): Promise<void> {
    const applied = cmd.redo(this);
    const push = Promise.resolve(applied).then(() => this.history.push(cmd));
    this.commits = this.commits.then(() => push).catch(() => undefined);
    return push;
  }

  /** Document edit as one undo step: `changes` are path -> new value. */
  patch(label: string, changes: Array<{ path: Path; value: unknown }>): Promise<void> {
    return this.run(DocPatchCommand.fromDoc(label, this.doc, changes));
  }

  async undo(): Promise<void> {
    if (this.stroking) return;
    if (this.vectorStroke) await this.endVectorStroke();
    await this.commits;
    await this.history.undo(this);
  }

  async redo(): Promise<void> {
    if (this.stroking) return;
    if (this.vectorStroke) await this.endVectorStroke();
    await this.commits;
    await this.history.redo(this);
  }

  /** Keep an edit that spans several commands (a history group opened by an action, not by the
   * automation batch runner) inside `idle()` and `undo()`'s wait: without this, `undo()` can run
   * while the group is still open and be refused. Failures are the caller's to report. */
  track(work: Promise<unknown>): void {
    this.commits = this.commits.then(() => work.then(() => undefined)).catch(() => undefined);
  }

  /** Every pending commit, journal append and history operation has landed. */
  async idle(): Promise<void> {
    await this.commits;
    // A tracked edit can queue more commits as it finishes (its doc patch), so settle twice.
    await this.commits;
    await this.history.idle();
    await this.journal.idle();
  }

  // ---------------------------------------------------------------------------- strokes

  /** Why a raster layer can't be edited right now (null = it can). */
  rasterEditBlocker(layerId: string): string | null {
    const layer = findLayer(this.doc, layerId);
    if (!layer || !RASTER_KINDS.has(layer.kind)) return 'Pick a land or paint layer to draw on.';
    if (layer.locked) return `"${layer.name}" is locked.`;
    if (!layer.visible) return `"${layer.name}" is hidden - show it to draw on it.`;
    if (this.busyLayers.has(layerId)) return `Still applying the last change to "${layer.name}".`;
    return null;
  }

  /** Start a raster edit on a layer. Returns false (with a notice) when it can't be edited. */
  beginStroke(layerId: string, label: string): boolean {
    if (this.stroking) void this.endStroke();
    const blocked = this.rasterEditBlocker(layerId);
    if (blocked) {
      this.notify(blocked, 'warning');
      return false;
    }
    const store = this.rasterFor(layerId);
    const cmd = new RasterCommand(label, layerId);
    store.beforeWrite = (key, existing) => cmd.captureBefore(key, existing);
    this.stroke = { cmd, store };
    return true;
  }

  get stroking(): boolean {
    return !!this.stroke || !!this.multi;
  }

  strokeDab(dab: Dab): void {
    this.stroke?.store.stampDab(dab);
  }

  /** A non-dab write inside the open stroke (the coast brush): `fn` gets the stroke's layer
   * store and writes through its region primitives, which the stroke's command captures. */
  strokeEdit(fn: (store: SparseMaskTiles) => void): void {
    if (this.stroke) fn(this.stroke.store);
  }

  /** Pointer up: seal the stroke, compress it off-thread, journal it, push it to history. */
  endStroke(): Promise<void> {
    if (this.multi) {
      const m = this.multi;
      this.multi = null;
      return this.commitMulti(m.close()) ?? Promise.resolve();
    }
    const s = this.stroke;
    if (!s) return Promise.resolve();
    this.stroke = null;
    s.store.beforeWrite = null;
    return this.commitRaster(s.cmd, s.store) ?? Promise.resolve();
  }

  /** Seal a raster command, deflate it off-thread, journal its afters and push it to history.
   * Returns null when it changed nothing. Shared by strokes and editRaster. */
  private commitRaster(cmd: RasterCommand, store: SparseMaskTiles): Promise<void> | null {
    if (!cmd.seal((k) => store.getTileByKey(k))) return null;
    // The tiles changed live; this is where it becomes a recorded write.
    this.writeSeq++;
    const work = cmd.compress((raws) => this.deps.codec.deflate(raws)).then(async (writes) => {
      void this.journal.append({ t: 'raster', layer: cmd.layerId, tiles: writes.map((w) => ({ key: w.key, bytes: w.deflated })) });
      await this.history.push(cmd);
    });
    this.commits = this.commits.then(() => work).catch((e: unknown) => this.notify(`Could not record "${cmd.label}": ${String(e)}`, 'error'));
    this.touched();
    return work;
  }

  /** GENERIC RASTER EDIT - any write to a raster layer that isn't a brush stroke, as ONE undo
   * step through the same funnel as a stroke (lasso fill/cut/paste/mirror, a generated
   * landmass, a whole-layer write).
   *
   *   const changed = await editor.editRaster('land', 'Generate landmass', (store) => {
   *     store.writeRegion(0, 0, store.maskWidth, store.maskHeight, mask, 'set');
   *   });
   *
   * Semantics:
   *   - `edit` runs SYNCHRONOUSLY, right now, with the layer's SparseMaskTiles. Write only
   *     through the store's edit primitives - `writeRegion` (mask px; 'set' | 'max' | 'min'),
   *     `replaceTile` (finished tiles, e.g. from a worker), `stampDab` - which call
   *     `beforeWrite` on the first touch of each tile, so the "before" bytes are captured.
   *     `putTile` / `setTile` / `deleteTile` are load/undo installs and are NOT captured.
   *   - The tiles change at once (the renderer picks them up next frame). Tiles whose bytes end
   *     up unchanged are dropped; if nothing changed, nothing is recorded and it resolves false.
   *   - Otherwise the step is sealed, deflated in the codec worker, appended to the crash journal
   *     (replay reproduces the bytes exactly) and pushed to history with `label`; the promise
   *     resolves true once it is in history. Inside an automation batch it joins the batch's step.
   *   - Refused (notice + false) when the layer is missing, not raster, locked, hidden or busy.
   *     An open brush stroke is ended first.
   *   - Mask coordinates: mask px = world px * store.scale (0.5 at 1:2); the canvas is
   *     store.maskWidth x store.maskHeight, cut into store.tileSize² tiles (keys: tileKey).
   *
   * For work too slow for the main thread (> 4 ms, charter S2) use `editRasterAsync`. */
  editRaster(layerId: string, label: string, edit: (store: SparseMaskTiles) => void): Promise<boolean> {
    if (this.stroking) void this.endStroke();
    const blocked = this.rasterEditBlocker(layerId);
    if (blocked) {
      this.notify(blocked, 'warning');
      return Promise.resolve(false);
    }
    return this.applyRasterEdit(layerId, label, edit);
  }

  /** Phase 9 (canvas/resizeCommand.ts): `editRaster` on ANY store - a texture layer's sub-store,
   * a locked or hidden layer - with no blocker check. Only for whole-map operations (a canvas
   * resize) that must move every store; the user's tools go through `editRaster`. */
  editRasterUnchecked(rasterId: string, label: string, edit: (store: SparseMaskTiles) => void): Promise<boolean> {
    if (this.stroking) void this.endStroke();
    return this.applyRasterEdit(rasterId, label, edit);
  }

  private applyRasterEdit(layerId: string, label: string, edit: (store: SparseMaskTiles) => void): Promise<boolean> {
    const store = this.rasterFor(layerId);
    const cmd = new RasterCommand(label, layerId);
    const prev = store.beforeWrite;
    store.beforeWrite = (key, existing) => cmd.captureBefore(key, existing);
    try {
      edit(store);
    } finally {
      store.beforeWrite = prev;
    }
    const work = this.commitRaster(cmd, store);
    return work ? work.then(() => true) : Promise.resolve(false);
  }

  /** `editRaster` with an async preparation step, for work done off the main thread (a worker
   * generating a landmass, a big lasso fill). The layer is BUSY from this call until the edit is
   * recorded - strokes and other edits on it are refused, undo/redo wait - so whatever
   * `prepare` reads from the store synchronously, before its first await, is still what is
   * there when its writer runs. `prepare` resolves to the synchronous writer (`editRaster`'s
   * `edit`), or null to cancel. Resolves true when something was recorded. */
  editRasterAsync(layerId: string, label: string, prepare: (store: SparseMaskTiles) => Promise<((store: SparseMaskTiles) => void) | null>): Promise<boolean> {
    if (this.stroking) void this.endStroke();
    const blocked = this.rasterEditBlocker(layerId);
    if (blocked) {
      this.notify(blocked, 'warning');
      return Promise.resolve(false);
    }
    const store = this.rasterFor(layerId);
    this.busyLayers.add(layerId);
    let started: Promise<((store: SparseMaskTiles) => void) | null>;
    try {
      started = prepare(store);
    } catch (e) {
      started = Promise.reject(e);
    }
    const done = started
      .then((write) => {
        this.busyLayers.delete(layerId);
        return write ? this.applyRasterEdit(layerId, label, write) : false;
      })
      .catch((e: unknown) => {
        this.busyLayers.delete(layerId);
        this.notify(`Could not apply "${label}": ${e instanceof Error ? e.message : String(e)}`, 'error');
        return false;
      });
    // Undo / redo / save wait for it like for a stroke being compressed.
    this.commits = this.commits.then(() => done.then(() => undefined));
    return done;
  }

  // ---------------------------------------------------------------------------- multi-store edits

  /** MULTI-STORE RASTER EDITS (Phase 3: texture-paint weights, one R8 store per material slot).
   * One layer may own several raster ids (document/rasterIds.ts: the layer id plus
   * `${layerId}~...` sub-stores). A splat dab raises one material's weight and lowers the others,
   * so one stroke writes several stores - and must still be ONE undo step whose journal replay is
   * exact. These are the same funnel as the single-store APIs:
   *
   *   editor.beginMultiStroke(layerId, 'Paint Floor');          // like beginStroke
   *   editor.strokeStores((store) => {                          // like strokeEdit, any number of times
   *     store(splatRasterId(layerId, 2)).writeRegion(...);      // `store(rid)` opens a store lazily
   *   });
   *   await editor.endStroke();                                 // seals every touched store
   *
   *   await editor.editRasterMulti(layerId, 'Clear slot', (store) => {...});  // like editRaster
   *
   * Each touched store gets its own RasterCommand (its `beforeWrite` hook captures first touches,
   * so write only through the edit primitives - writeRegion / replaceTile / stampDab). At the end
   * every command is sealed (unchanged tiles dropped), deflated in the codec worker, journaled as
   * one `raster` record PER raster id, and pushed to history as ONE CompositeCommand (or the bare
   * command if only one store changed). Undo/redo go through writeRaster per id, so replaying the
   * journal reproduces every store byte for byte. `store(rid)` throws for a raster id the layer
   * doesn't own. Refused (notice + false) like a single-store stroke when the layer is missing,
   * locked, hidden or busy. */
  beginMultiStroke(layerId: string, label: string): boolean {
    if (this.stroking) void this.endStroke();
    const blocked = this.rasterEditBlocker(layerId);
    if (blocked) {
      this.notify(blocked, 'warning');
      return false;
    }
    this.multi = new MultiRasterEdit(layerId, label, (rid) => this.rasterFor(rid));
    return true;
  }

  /** Write inside the open multi-store stroke. No-op when none is open. */
  strokeStores(fn: (store: (rasterId: string) => SparseMaskTiles) => void): void {
    if (this.multi) fn(this.multi.open);
  }

  /** Raster ids the open multi-store stroke has touched so far (tests / tools). */
  get multiStrokeIds(): string[] {
    return this.multi ? this.multi.ids : [];
  }

  /** `editRaster` over several stores of one layer, as one undo step. Resolves true when
   * something changed. */
  editRasterMulti(layerId: string, label: string, edit: (store: (rasterId: string) => SparseMaskTiles) => void): Promise<boolean> {
    if (this.stroking) void this.endStroke();
    const blocked = this.rasterEditBlocker(layerId);
    if (blocked) {
      this.notify(blocked, 'warning');
      return Promise.resolve(false);
    }
    const m = new MultiRasterEdit(layerId, label, (rid) => this.rasterFor(rid));
    let failed: { e: unknown } | null = null;
    try {
      edit(m.open);
    } catch (e) {
      failed = { e };
    }
    // Whatever was written before a throw is recorded (so it can be undone), then it rejects.
    const work = this.commitMulti(m.close());
    if (failed) {
      const { e } = failed;
      return (work ?? Promise.resolve()).then(() => Promise.reject(e));
    }
    return work ? work.then(() => true) : Promise.resolve(false);
  }

  /** Seal, deflate, journal (one record per raster id) and push the parts as ONE step. */
  private commitMulti(m: { label: string; parts: Array<{ cmd: RasterCommand; store: SparseMaskTiles }> }): Promise<void> | null {
    const changed = m.parts.filter((p) => p.cmd.seal((k) => p.store.getTileByKey(k)));
    if (!changed.length) return null;
    this.writeSeq++;
    const deflate = (raws: Array<Uint8Array | null>) => this.deps.codec.deflate(raws);
    const work = Promise.all(changed.map((p) => p.cmd.compress(deflate))).then(async (all) => {
      all.forEach((writes, i) => void this.journal.append({ t: 'raster', layer: changed[i].cmd.layerId, tiles: writes.map((w) => ({ key: w.key, bytes: w.deflated })) }));
      await this.history.push(changed.length === 1 ? changed[0].cmd : new CompositeCommand(m.label, changed.map((p) => p.cmd)));
    });
    this.commits = this.commits.then(() => work).catch((e: unknown) => this.notify(`Could not record "${m.label}": ${String(e)}`, 'error'));
    this.touched();
    return work;
  }

  /** Where big region jobs run (worker in the browser). */
  get regionOps(): RegionOps {
    return this.deps.regionOps ?? syncRegionOps;
  }

  // ---------------------------------------------------------------------------- layers

  private locate(id: string): { gi: number; li: number; layer: Layer } | null {
    for (let gi = 0; gi < this.doc.groups.length; gi++) {
      const li = this.doc.groups[gi].layers.findIndex((l) => l.id === id);
      if (li >= 0) return { gi, li, layer: this.doc.groups[gi].layers[li] };
    }
    return null;
  }

  /** Phase 7: the shown / edited floor (the first one until set; always one that exists). */
  get activeFloorId(): string {
    const floors = docFloors(this.doc);
    return this.activeFloor && floors.some((f) => f.id === this.activeFloor) ? this.activeFloor : floors[0].id;
  }

  setActiveFloor(floorId: string): void {
    if (!docFloors(this.doc).some((f) => f.id === floorId) || floorId === this.activeFloorId) return;
    this.activeFloor = floorId;
    // The active layer must be on the shown floor.
    const active = this.activeLayerId ? findLayer(this.doc, this.activeLayerId) : undefined;
    if (active && layerFloor(this.doc, active) !== floorId) this.activeLayerId = null;
    for (const l of this.floorListeners) l(floorId);
    this.emit();
  }

  onFloor(listener: (floorId: string) => void): () => void {
    this.floorListeners.add(listener);
    return () => this.floorListeners.delete(listener);
  }

  addLayer(kind: LayerKind, name?: string, params: Record<string, unknown> = {}): Promise<string> {
    if (kind === 'land') return Promise.reject(new Error('A map has exactly one land layer'));
    if (kind === 'freshwater') return Promise.reject(new Error('A map has exactly one freshwater layer (ensureFreshwaterLayer)'));
    if (kind === 'unexplored') return Promise.reject(new Error('A map has at most one Unexplored layer (ensureUnexploredLayer)'));
    if (kind === 'elevation') return Promise.reject(new Error('A map has at most one elevation layer (ensureElevationLayer)'));
    const gi = this.doc.groups.findIndex((g) => g.id === KIND_GROUP[kind]);
    // Stamps layers Y-sort (WD default); drop shadows ON for battlemaps, OFF for atlas (2026-11-28).
    if (kind === 'stamps') params = { ySort: true, shadow: this.doc.mode === 'battlemap' ? { ...DEFAULT_SHADOW } : null, ...params };
    const layer = makeLayer(kind, name ?? defaultLayerName(kind, this.doc), params);
    // Phase 7: a multi-floor map files the layer on the shown floor.
    if (this.doc.floors?.length) layer.floor = this.activeFloorId;
    const layers = [...this.doc.groups[gi].layers, layer];
    // Plan/04 §3.4: texture paint (4) draws under colour paint (5) - a new one goes below the first
    // colour layer, so the tint still lies over it. The user can move it afterwards.
    const firstColour = kind === 'texturePaint' ? layers.findIndex((l) => l.kind === 'colourPaint') : -1;
    if (firstColour >= 0) layers.splice(firstColour, 0, layers.pop()!);
    this.activeLayerId = layer.id;
    return this.patch(`Add layer "${layer.name}"`, [{ path: ['groups', gi, 'layers'], value: layers }]).then(() => layer.id);
  }

  setLayer(id: string, changes: Partial<Omit<Layer, 'id' | 'kind'>>, label?: string): Promise<void> {
    const at = this.locate(id);
    if (!at) return Promise.resolve();
    const keys = Object.keys(changes) as Array<keyof typeof changes>;
    const ops = keys.filter((k) => at.layer[k] !== changes[k]).map((k) => ({ path: ['groups', at.gi, 'layers', at.li, k] as Path, value: changes[k] }));
    if (!ops.length) return Promise.resolve();
    return this.patch(label ?? describeLayerChange(at.layer, changes), ops);
  }

  /** Reorder within the layer's group (groups are fixed). */
  moveLayer(id: string, toIndex: number): Promise<void> {
    const at = this.locate(id);
    if (!at) return Promise.resolve();
    const layers = [...this.doc.groups[at.gi].layers];
    const to = Math.max(0, Math.min(layers.length - 1, toIndex));
    if (to === at.li) return Promise.resolve();
    layers.splice(at.li, 1);
    layers.splice(to, 0, at.layer);
    return this.patch(`Move layer "${at.layer.name}"`, [{ path: ['groups', at.gi, 'layers'], value: layers }]);
  }

  async deleteLayer(id: string): Promise<void> {
    const at = this.locate(id);
    if (!at) return;
    if (at.layer.kind === 'land') {
      this.notify('The land layer cannot be deleted - erase it instead.', 'warning');
      return;
    }
    if (at.layer.kind === 'freshwater') {
      this.notify('The freshwater layer cannot be deleted - erase it instead.', 'warning');
      return;
    }
    await this.commits;
    const parts = await this.layerContentRemoval(id);
    const layers = this.doc.groups[at.gi].layers.filter((l) => l.id !== id);
    const docCmd = DocPatchCommand.fromDoc('layer', this.doc, [{ path: ['groups', at.gi, 'layers'], value: layers }]);
    docCmd.redo(this);
    parts.push(docCmd);
    await this.history.push(new CompositeCommand(`Delete layer "${at.layer.name}"`, parts));
  }

  /** Phase 7 (a floor delete): remove several layers - their tiles, objects and vector items - and
   * apply `changes` (which must drop those layers from `groups`), as ONE undo step. */
  async deleteLayersWith(ids: readonly string[], label: string, changes: Array<{ path: Path; value: unknown }>): Promise<void> {
    await this.commits;
    const parts: Command<EditorWrites>[] = [];
    for (const id of ids) parts.push(...(await this.layerContentRemoval(id)));
    const docCmd = DocPatchCommand.fromDoc('layers', this.doc, changes);
    docCmd.redo(this);
    parts.push(docCmd);
    await this.history.push(new CompositeCommand(label, parts));
  }

  /** The commands (already applied + journaled) that empty a layer before it is removed. */
  private async layerContentRemoval(id: string): Promise<Command<EditorWrites>[]> {
    const parts: Command<EditorWrites>[] = [];
    // Every store the layer owns (a texture layer has one per material slot, rasterIds.ts).
    for (const [rid, store] of [...this.raster]) {
      if (!ownsRaster(id, rid) || !store.tileCount) continue;
      // Its tiles go with it, as part of the same undo step.
      const cmd = new RasterCommand('tiles', rid);
      for (const [key, tile] of [...store.entries()]) cmd.captureBefore(key, tile);
      for (const key of cmd.keys) store.deleteTile(key);
      cmd.seal(() => undefined);
      const writes = await cmd.compress((raws) => this.deps.codec.deflate(raws));
      void this.journal.append({ t: 'raster', layer: rid, tiles: writes.map((w) => ({ key: w.key, bytes: null })) });
      parts.push(cmd);
    }
    // A stamps layer's objects go with it, in the same undo step.
    const objs = this.doc.objects[id];
    if (objs?.length) {
      const cmd = ObjectCommand.fromState('objects', id, objs, { put: [], remove: objs.map((o) => o.id) });
      cmd.redo(this);
      parts.push(cmd);
    }
    // So do a paths / regions layer's items (Phase 5).
    for (const coll of VECTOR_COLLECTIONS) {
      const items = (this.doc[coll] as readonly VectorItem[]).filter((it) => it.layer === id);
      if (!items.length) continue;
      const cmd = VectorCommand.fromState(coll, coll, this.doc[coll] as readonly VectorItem[], { put: [], remove: items.map((it) => it.id) });
      cmd.redo(this);
      parts.push(cmd);
    }
    return parts;
  }

  setActiveLayer(id: string | null): void {
    if (this.activeLayerId === id) return;
    this.activeLayerId = id;
    this.emit();
  }

  get activeLayer(): Layer | undefined {
    return this.activeLayerId ? findLayer(this.doc, this.activeLayerId) : undefined;
  }

  // ---------------------------------------------------------------------------- tools

  registerTool(tool: Tool): void {
    this.tools.set(tool.id, tool);
    if (tool.options && !this.options[tool.id]) {
      this.options[tool.id] = {
        size: tool.options.size?.default ?? DEFAULT_OPTIONS.size,
        hardness: tool.options.hardness?.default ?? DEFAULT_OPTIONS.hardness,
        strength: tool.options.strength?.default ?? DEFAULT_OPTIONS.strength,
        ...Object.fromEntries((tool.options.extra ?? []).map((x) => [x.key, x.default])),
      };
    }
  }

  get activeTool(): Tool | undefined {
    return this.tools.get(this.activeToolId);
  }

  toolOptions(id = this.activeToolId): ToolOptionValues {
    return this.options[id] ?? DEFAULT_OPTIONS;
  }

  setToolOptions(id: string, values: Partial<ToolOptionValues>): void {
    const next: ToolOptionValues = { ...this.toolOptions(id) };
    for (const [k, v] of Object.entries(values)) if (typeof v === 'number') next[k] = v;
    this.options = { ...this.options, [id]: next };
    this.emit();
  }

  /** Switch tool. A tool that edits a kind of layer selects one if the active layer doesn't fit. */
  setTool(id: string): void {
    const tool = this.tools.get(id);
    if (!tool || id === this.activeToolId) return;
    this.activeTool?.onCancel?.(this);
    this.activeToolId = id;
    if (tool.layerKinds) {
      const active = this.activeLayer;
      if (!active || !tool.layerKinds.includes(active.kind)) {
        const fit = allLayers(this.doc).find((l) => tool.layerKinds!.includes(l.kind));
        if (fit) this.activeLayerId = fit.id;
      }
    }
    this.emit();
  }

  pointerDown(s: PointerSample): void {
    this.activeTool?.onDown?.(this, s);
  }
  pointerMove(s: PointerSample): void {
    this.activeTool?.onMove?.(this, s);
  }
  pointerUp(s: PointerSample): void {
    this.activeTool?.onUp?.(this, s);
  }
  pointerHover(s: PointerSample): void {
    this.activeTool?.onHover?.(this, s);
  }
  /** The pointer left the canvas with no button down: hover previews go away. */
  pointerLeave(): void {
    this.activeTool?.onLeave?.(this);
  }

  // ---------------------------------------------------------------------------- recovery

  /** Replay the crash journal onto the loaded revision. */
  async recover(): Promise<number> {
    const rec = this.recoverable;
    this.recoverable = null;
    await this.journal.reset(this.projectId, this.revision);
    if (!rec) return 0;
    for (const r of rec.records) {
      if (r.t === 'doc') this.writeDoc(r.writes);
      else if (r.t === 'objects') this.writeObjects(r.layer, r.delta);
      else if (r.t === 'vector') this.writeVector(r.coll, r.delta);
      else {
        const raws = await this.deps.codec.inflate(r.tiles.map((t) => t.bytes));
        this.writeRaster(r.layer, r.tiles.map((t, i) => ({ key: t.key, raw: raws[i], deflated: t.bytes })));
      }
    }
    this.emit();
    return rec.records.length;
  }

  async discardRecovery(): Promise<void> {
    this.recoverable = null;
    await this.journal.reset(this.projectId, this.revision);
    this.emit();
  }

  // ---------------------------------------------------------------------------- save

  get dirty(): boolean {
    return this.status === 'dirty' || this.status === 'error' || this.status === 'conflict' || this.saveAgain;
  }

  private scheduleAutosave(): void {
    const ms = this.deps.autosaveMs ?? 5000;
    if (!ms || this.status === 'conflict' || this.disposed) return;
    const now = Date.now();
    if (this.firstDirtyAt === null) this.firstDirtyAt = now;
    const maxWait = this.deps.autosaveMaxWaitMs ?? 30000;
    const wait = Math.max(0, Math.min(ms, this.firstDirtyAt + maxWait - now));
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.autosaveTimer = setTimeout(() => {
      this.autosaveTimer = null;
      if (this.stroking) return this.scheduleAutosave(); // never save half a stroke
      void this.save();
    }, wait);
  }

  private readonly savedListeners = new Set<(revision: number) => void>();

  /** Plan 12 S5: called after every successful save (with the new revision) - push-up to the
   * maps above runs from here, after the save, never inside it. */
  onSaved(listener: (revision: number) => void): () => void {
    this.savedListeners.add(listener);
    return () => this.savedListeners.delete(listener);
  }

  /** Upload changed tiles, then PATCH the document. Resolves true when saved. */
  save(): Promise<boolean> {
    if (this.saving) {
      this.saveAgain = true;
      return this.saving;
    }
    this.saving = this.doSave().finally(() => {
      this.saving = null;
      if (this.saveAgain && this.status !== 'conflict') {
        this.saveAgain = false;
        void this.save();
      }
    });
    return this.saving;
  }

  private async doSave(): Promise<boolean> {
    if (this.status === 'conflict') return false;
    await this.commits;
    const seqAtStart = this.writeSeq;
    const docAtStart = this.doc;
    this.status = 'saving';
    this.firstDirtyAt = null;
    this.emit();
    const drained: Array<[string, number[]]> = [];
    for (const [id, store] of this.raster) {
      const keys = store.drain('save');
      if (keys.length) drained.push([id, keys]);
    }
    try {
      const meta: Array<{ layer: string; key: number }> = [];
      const raws: Array<Uint8Array | null> = [];
      for (const [layer, keys] of drained) {
        const store = this.raster.get(layer)!;
        for (const key of keys) {
          meta.push({ layer, key });
          raws.push(store.getTileByKey(key) ?? null);
        }
      }
      const encoded = await this.deps.codec.encode(raws);
      const refs = new Map<string, TileRef>(docAtStart.raster.tiles.map((t) => [`${t.layer}:${t.key}`, t]));
      const uploads = new Map<string, Uint8Array>();
      encoded.forEach((e, i) => {
        const m = meta[i];
        const k = `${m.layer}:${m.key}`;
        if (e.hash && e.bytes) {
          refs.set(k, { layer: m.layer, key: m.key, hash: e.hash });
          uploads.set(e.hash, e.bytes);
        } else refs.delete(k);
      });
      const live = new Set(allLayers(docAtStart).map((l) => l.id));
      // A texture layer's sub-stores (`${id}~m3`) live as long as their layer (rasterIds.ts).
      const tiles = [...refs.values()].filter((t) => live.has(rasterOwner(t.layer))).sort((a, b) => (a.layer === b.layer ? a.key - b.key : a.layer < b.layer ? -1 : 1));
      if (uploads.size) {
        const missing = await this.deps.api.missingTiles(this.projectId, [...uploads.keys()]);
        await runPool(missing, 4, (h) => this.deps.api.putTile(this.projectId, h, uploads.get(h)!));
      }
      const document: MapProjectDoc = { ...docAtStart, raster: { ...docAtStart.raster, tiles } };
      const res = await this.deps.api.saveDocument(this.projectId, this.revision, document);
      this.revision = res.revision;
      // What the server now stores; not a user edit, so neither journaled nor undoable.
      this.doc = setIn(this.doc, ['raster', 'tiles'], tiles);
      this.lastSavedAt = Date.now();
      this.lastError = null;
      this.retryMs = 2000;
      if (this.writeSeq === seqAtStart && !this.stroking) {
        this.status = 'saved';
        await this.journal.reset(this.projectId, this.revision);
      } else {
        this.status = 'dirty';
        this.scheduleAutosave();
      }
      this.emit();
      for (const fn of this.savedListeners) {
        try {
          fn(this.revision);
        } catch {
          // A listener (Plan 12 S5 push-up) must never fail a save that already landed.
        }
      }
      return true;
    } catch (e) {
      for (const [layer, keys] of drained) this.raster.get(layer)?.requeue('save', keys);
      if (e instanceof ConflictError) {
        this.status = 'conflict';
        this.lastError = e.message;
      } else {
        this.status = 'error';
        this.lastError = e instanceof Error ? e.message : String(e);
        // Retry with backoff; the journal keeps the work safe meanwhile.
        if (!this.disposed && (this.deps.autosaveMs ?? 5000) > 0) {
          const wait = this.retryMs;
          this.retryMs = Math.min(60000, this.retryMs * 2);
          setTimeout(() => {
            if (this.status === 'error') void this.save();
          }, wait);
        }
      }
      this.emit();
      return false;
    }
  }

  /** Everything needed to recreate this map elsewhere ("Keep mine as a copy" after a 409). */
  async snapshotForCopy(): Promise<{ document: MapProjectDoc; tiles: Map<string, Uint8Array> }> {
    await this.commits;
    const meta: Array<{ layer: string; key: number }> = [];
    const raws: Array<Uint8Array | null> = [];
    const live = new Set(allLayers(this.doc).map((l) => l.id));
    for (const [layer, store] of this.raster) {
      if (!live.has(rasterOwner(layer))) continue;
      for (const [key, tile] of store.entries()) {
        meta.push({ layer, key });
        raws.push(tile);
      }
    }
    const encoded = await this.deps.codec.encode(raws);
    const tiles = new Map<string, Uint8Array>();
    const refs: TileRef[] = [];
    encoded.forEach((e, i) => {
      if (!e.hash || !e.bytes) return;
      tiles.set(e.hash, e.bytes);
      refs.push({ ...meta[i], hash: e.hash });
    });
    return { document: { ...this.doc, raster: { ...this.doc.raster, tiles: refs } }, tiles };
  }

  dispose(): void {
    this.disposed = true;
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.listeners.clear();
    // The vector index subscribes to the MODULE-level font registry (onFontsChanged); without this
    // every editor opened in the tab stayed alive - doc, rasters, undo - through that listener's
    // closure (~100+ MB per project switch in the Phase 9 soak). Editor.test pins it.
    this.vectorIndex.detach();
    this.objectIndex.detach();
  }
}

// ------------------------------------------------------------------------------ helpers

/** The layer a freshly opened map edits: the first raster layer, skipping the freshwater mask
 * (its group sorts first, but the freshwater tools pick it themselves). */
function defaultActiveLayer(doc: MapProjectDoc): string | null {
  const raster = allLayers(doc).filter((l) => RASTER_KINDS.has(l.kind));
  // Plan/10: nor the Unexplored mask (its brushes pick it themselves).
  // AU5: nor the elevation layer (its brushes pick it themselves).
  const own = (l: Layer) => l.kind === 'filter' || l.kind === 'unexplored' || l.kind === 'elevation';
  return (raster.find((l) => l.kind !== 'freshwater' && !own(l)) ?? raster.find((l) => !own(l)) ?? raster[0])?.id ?? null;
}

function defaultLayerName(kind: LayerKind, doc: MapProjectDoc): string {
  const base = kind === 'colourPaint' ? 'Colour' : kind === 'texturePaint' ? 'Texture' : kind[0].toUpperCase() + kind.slice(1);
  const names = new Set(allLayers(doc).map((l) => l.name));
  for (let i = 1; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

function describeLayerChange(layer: Layer, changes: Partial<Layer>): string {
  if ('visible' in changes) return `${changes.visible ? 'Show' : 'Hide'} "${layer.name}"`;
  if ('locked' in changes) return `${changes.locked ? 'Lock' : 'Unlock'} "${layer.name}"`;
  if ('name' in changes) return `Rename "${layer.name}" to "${changes.name}"`;
  if ('opacity' in changes) return `Opacity of "${layer.name}"`;
  return `Change "${layer.name}"`;
}

async function runPool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
}
