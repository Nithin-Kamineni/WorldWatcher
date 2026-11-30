/** Placed objects on the GPU (Phase 4, Plan/04 §3.4 render order 10: "objects - batched,
 * Y-sorted, recolour, shadows"; budget §4.3: pan or zoom with 50,000 stamps >= 55 fps).
 *
 * Shape of the scene, per stamps layer (document order, inside the look root so the grade pass
 * still covers them):
 *
 *   layer container (visible / opacity / blend from the layer)
 *     shadows   - one container per distinct shadow (the layer's default, or a per-object one):
 *                 a silhouette Sprite per object, then ColorMatrix (colour x opacity, applied ONCE
 *                 so overlapping shadows don't stack darker) + Blur. Bands inside, unsorted.
 *     objects   - BANDS: one render group per (z, 512 px row of anchor y) when the layer Y-sorts,
 *                 per z otherwise, ordered (z, row). Inside a band, children are kept in
 *                 `compareDrawOrder` order, re-sorted lazily (dirty flag, at most once a frame).
 *                 Because Y-sort is (z, y, id), banding by (z, row) IS the global order.
 *
 * Why bands: a Pixi render group caches its instruction list, so a pan or zoom is one uniform
 * change for all 50k sprites (no per-sprite CPU work at all), and an edit rebuilds only the band
 * it touched, not 50k. Plain stamps are Sprites and batch (16 textures a batch); only objects
 * with custom colours / HSV / tint / outline are Meshes with the `recolour` shader
 * (engine/shaders/objectRecolour.ts) and pay their own draw call. No culling: it would mark the
 * groups' structure dirty on every pan, which costs more than drawing off-screen quads.
 *
 * Incremental: `editor.onObjects` deltas are applied as they arrive (a 20-object delta touches 20
 * nodes); a null delta (whole document replaced) rebuilds. Art loads lazily per atlas page / image
 * URL (objectTextures.ts); until it does an object draws as a faint box of its true size, and an
 * object whose asset the catalogue doesn't know yet draws as geometry's 64 px placeholder.
 * Everything is rebuilt from the editor (CPU truth) after a context loss.
 *
 * The ghost (core/objects/ghost.ts, order 14) is drawn into `ghost`, a world-space container the
 * scene puts above the grid. Select/transform hides the objects it is previewing with `setHidden`. */
import { BlurFilter, ColorMatrixFilter, Container, ImageSource, Mesh, MeshGeometry, Rectangle, Shader, Sprite, Texture, type Application, type TextureSource } from 'pixi.js';
import type { AssetCatalog, EditorAssetInfo } from '../core/assets/types';
import { allLayers } from '../core/document/createDocument';
import { compareDrawOrder, layerShadow, layerYSort, type ObjectDelta, type ObjectShadow, type PlacedObject } from '../core/document/objects';
import type { Layer, LayerGroup } from '../core/document/types';
import type { Editor } from '../core/Editor';
import { getObjectGhost } from '../core/objects/ghost';
import { PLACEHOLDER_SIZE, objectScale } from '../core/objects/geometry';
import { RECOLOUR_GL_FRAGMENT, RECOLOUR_GL_VERTEX, RECOLOUR_WGSL } from '../../engine/shaders/objectRecolour';
import { hexToRgb } from '../../engine/shaders/tint';
import { pixiBlendMode } from './blendModes';
import { chooseArtEvictions, type ArtPage } from './artLru';
import { loadObjectImage, releaseObjectImage, retainObjectImage } from './objectTextures';

/** Anchor-y rows per band (world px). */
export const OBJECT_BAND_PX = 512;
/** Stamp-art pages kept on the GPU beyond those in use (RGBA8 + mips), by default (ED4a 3). */
export const DEFAULT_ART_BUDGET = 512 << 20;
/** How often the art LRU looks for pages to drop. */
const ART_SWEEP_MS = 1000;
/** Shadow blur cap, screen px (cost grows with it). */
const MAX_BLUR = 48;

interface Band {
  lv: LayerView;
  key: string;
  z: number;
  row: number;
  c: Container;
  dirty: boolean;
}

interface ShadowGroup {
  key: string;
  spec: ObjectShadow;
  c: Container;
  colour: ColorMatrixFilter;
  blur: BlurFilter | null;
  bands: Map<number, Container>;
  count: number;
}

interface Node {
  obj: PlacedObject;
  info: EditorAssetInfo | undefined;
  lv: LayerView;
  view: Container;
  /** The view shows the real art (not a placeholder). */
  textured: boolean;
  special: boolean;
  band: Band;
  shadow: Sprite | null;
  shadowGroup: ShadowGroup | null;
}

interface LayerView {
  layer: Layer;
  root: Container;
  shadows: Container;
  objects: Container;
  nodes: Map<string, Node>;
  bands: Map<string, Band>;
  shadowGroups: Map<string, ShadowGroup>;
  ySort: boolean;
  shadowDefault: ObjectShadow | null;
}

/** Per-asset art on this build: the texture plus what the recolour shader needs. */
interface AssetArt {
  info: EditorAssetInfo;
  texture: Texture;
  source: TextureSource;
  /** uFrame (page px), uMap (trim + local->page scale), page size. */
  frame: [number, number, number, number];
  map: [number, number, number, number];
  page: [number, number];
}

/** Whether an object needs the recolour shader. */
export function needsRecolour(o: PlacedObject): boolean {
  return !!(o.colours?.some((c) => c) || o.hsv || (o.tint && o.tint.amount > 0) || (o.outline && o.outline.width > 0));
}

function bandKeyOf(o: PlacedObject, ySort: boolean): { key: string; z: number; row: number } {
  const z = o.z ?? 0;
  const row = ySort ? Math.floor(o.y / OBJECT_BAND_PX) : 0;
  return { key: `${z}|${row}`, z, row };
}

function shadowKey(s: ObjectShadow): string {
  return `${s.dx}|${s.dy}|${s.blur}|${s.opacity}|${s.colour ?? '#000000'}`;
}

function applyTransform(c: Container, o: PlacedObject, s: number, dx = 0, dy = 0): void {
  c.position.set(o.x + dx, o.y + dy);
  c.rotation = o.rot ?? 0;
  c.scale.set(o.flipX ? -s : s, o.flipY ? -s : s);
}

export class ObjectRenderer {
  readonly editor: Editor;
  /** Render order 10: every stamps layer, in document order. The scene adds it to the look root. */
  container: Container = new Container({ label: 'ww-objects' });
  /** Render order 14: the ghost. The scene adds it to the world, above the grid. */
  ghost: Container = new Container({ label: 'ww-object-ghost' });
  /** Bytes of art on the GPU (RGBA8 + mips), for the Memory Governor. */
  gpuBytes = 0;

  private app: Application | null = null;
  private layers = new Map<string, LayerView>();
  private byAsset = new Map<string, Set<Node>>();
  private lastGroups: LayerGroup[] | null = null;
  private catalog: AssetCatalog | null = null;
  private unsubCatalog: (() => void) | null = null;
  private catalogDirty = false;
  private rebuildAll = false;
  private readonly unsubObjects: () => void;
  // art, per build
  private sources = new Map<string, TextureSource>();
  private art = new Map<string, AssetArt>();
  private placeholders = new Map<string, Texture>();
  private requested = new Set<string>();
  private arrived = new Set<string>();
  private readonly loading = new Set<Promise<unknown>>();
  private unknown = new Set<string>();
  private geometryCache = new Map<string, MeshGeometry>();
  /** Per page URL on the GPU: its bytes and when an object (or the ghost) last used it. */
  private pageUse = new Map<string, { bytes: number; lastUsed: number }>();
  private ghostUrls = new Set<string>();
  private artBudget = DEFAULT_ART_BUDGET;
  private step = 0;
  private lastSweep = 0;
  // ghost
  private ghostKey: unknown[] = [];
  private ghostNodes: Container[] = [];
  // shadows
  private lastZoom = -1;
  private blurOn = true;
  private hidden: ReadonlySet<string> = new Set();
  private dirtyBands = new Set<Band>();
  private nodeOf = new WeakMap<Container, Node>();

  constructor(editor: Editor) {
    this.editor = editor;
    this.unsubObjects = editor.onObjects((layerId, delta) => this.onDelta(layerId, delta));
  }

  // ---------------------------------------------------------------------------- lifecycle

  build(app: Application): void {
    this.app = app;
    this.container = new Container({ label: 'ww-objects' });
    this.ghost = new Container({ label: 'ww-object-ghost' });
    this.layers.clear();
    this.byAsset.clear();
    this.lastGroups = null;
    this.ghostKey = [];
    this.ghostNodes = [];
    this.lastZoom = -1;
    this.dirtyBands.clear();
    this.update();
  }

  teardown(): void {
    for (const lv of this.layers.values()) this.destroyLayer(lv);
    this.layers.clear();
    this.byAsset.clear();
    this.clearGhost();
    this.container.destroy({ children: true });
    this.ghost.destroy({ children: true });
    for (const s of this.sources.values()) s.destroy();
    for (const url of this.sources.keys()) releaseObjectImage(url);
    this.sources.clear();
    this.pageUse.clear();
    this.ghostUrls.clear();
    for (const a of this.art.values()) a.texture.destroy(false);
    this.art.clear();
    for (const p of this.placeholders.values()) p.destroy(false);
    this.placeholders.clear();
    for (const g of this.geometryCache.values()) g.destroy();
    this.geometryCache.clear();
    this.requested.clear();
    this.arrived.clear();
    this.dirtyBands.clear();
    this.gpuBytes = 0;
    this.app = null;
  }

  dispose(): void {
    this.unsubObjects();
    this.unsubCatalog?.();
    this.unsubCatalog = null;
  }

  // ---------------------------------------------------------------------------- public API

  /** Resolves when every art load started so far has finished (pixel tests await it). */
  async settled(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      this.update();
      if (!this.loading.size) return;
      await Promise.all([...this.loading]);
    }
  }

  /** No art load in flight. */
  get texturesReady(): boolean {
    return this.loading.size === 0;
  }

  /** Objects with a view on this build (all layers). */
  get objectCount(): number {
    let n = 0;
    for (const lv of this.layers.values()) n += lv.nodes.size;
    return n;
  }

  /** Render groups (bands) on this build - a perf diagnostic. */
  get bandCount(): number {
    let n = 0;
    for (const lv of this.layers.values()) n += lv.bands.size;
    return n;
  }

  /** Hide these objects (any layer) - select/transform draws its live preview in the ghost and
   * hides the originals meanwhile. `null` / empty shows everything again. */
  setHidden(ids: Iterable<string> | null): void {
    const next = new Set(ids ?? []);
    const prev = this.hidden;
    this.hidden = next;
    for (const lv of this.layers.values()) {
      for (const id of prev) if (!next.has(id)) this.showNode(lv.nodes.get(id), true);
      for (const id of next) if (!prev.has(id)) this.showNode(lv.nodes.get(id), false);
    }
  }

  /** Export / eyedropper (`EditorScene.renderRegion` renders at 1:1): hide the ghost and blur
   * shadows for zoom 1. Returns the restore function. */
  /** Phase 8 player render: this layer's containers, for EditorScene.renderRegion to hide. */
  containersFor(layerId: string): Container[] {
    const lv = this.layers.get(layerId);
    return lv ? [lv.root] : [];
  }

  beginRegionRender(): () => void {
    const ghostVisible = this.ghost.visible;
    this.ghost.visible = false;
    this.applyAllShadowFilters(1);
    return () => {
      this.ghost.visible = ghostVisible;
      this.applyAllShadowFilters(this.editor.camera.zoom);
    };
  }

  private applyAllShadowFilters(zoom: number): void {
    for (const lv of this.layers.values()) for (const g of lv.shadowGroups.values()) this.applyShadowFilters(g, zoom);
  }

  /** Memory Governor: steps 2-3 drop the shadow blur (hard shadows), 0-1 restore it. */
  setQuality(step: number): void {
    this.step = step;
    // Pressure: drop unused art now rather than at the next sweep.
    if (step >= 1) this.sweepArt(performance.now());
    const on = step < 2;
    if (on === this.blurOn) return;
    this.blurOn = on;
    this.applyAllShadowFilters(this.editor.camera.zoom);
  }

  // ---------------------------------------------------------------------------- frame

  /** Once per frame (EditorScene.onFrameStart), after the camera: structure, art, sort, ghost. */
  update(): void {
    if (!this.app) return;
    const ed = this.editor;
    if (ed.assets !== this.catalog) {
      this.unsubCatalog?.();
      this.catalog = ed.assets;
      this.unsubCatalog = this.catalog.subscribe(() => {
        this.catalogDirty = true;
      });
      this.catalogDirty = true;
    }
    if (this.rebuildAll) {
      this.rebuildAll = false;
      for (const lv of this.layers.values()) this.destroyLayer(lv);
      this.layers.clear();
      this.byAsset.clear();
      this.lastGroups = null;
    }
    this.syncLayers();
    if (this.catalogDirty) {
      this.catalogDirty = false;
      this.refreshAssets(null);
    }
    if (this.arrived.size) {
      const urls = new Set(this.arrived);
      this.arrived.clear();
      this.refreshAssets(urls);
      this.ghostKey = []; // the ghost's art may be among them
    }
    for (const b of this.dirtyBands) this.sortBand(b);
    this.dirtyBands.clear();
    this.syncShadowZoom();
    this.syncGhost();
    const now = performance.now();
    if (now - this.lastSweep >= ART_SWEEP_MS) this.sweepArt(now);
    if (this.unknown.size) {
      const ids = [...this.unknown];
      this.unknown.clear();
      const job = this.catalog!.ensure(ids).catch(() => undefined);
      this.track(job);
    }
  }

  private track(p: Promise<unknown>): void {
    this.loading.add(p);
    void p.finally(() => this.loading.delete(p));
  }

  // ---------------------------------------------------------------------------- layers

  private syncLayers(): void {
    const doc = this.editor.doc;
    if (doc.groups === this.lastGroups) return;
    this.lastGroups = doc.groups;
    const layers = allLayers(doc).filter((l) => l.kind === 'stamps');
    const wanted = new Set(layers.map((l) => l.id));
    for (const [id, lv] of this.layers) {
      if (wanted.has(id)) continue;
      this.destroyLayer(lv);
      this.layers.delete(id);
    }
    layers.forEach((layer, index) => {
      let lv = this.layers.get(layer.id);
      if (lv && (layerYSort(layer.params) !== lv.ySort || shadowSig(layerShadow(layer.params)) !== shadowSig(lv.shadowDefault))) {
        // Sorting or the default shadow changed: rare, rebuild this layer.
        this.destroyLayer(lv);
        this.layers.delete(layer.id);
        lv = undefined;
      }
      if (!lv) {
        lv = this.makeLayer(layer);
        this.layers.set(layer.id, lv);
        this.container.addChild(lv.root);
        for (const o of this.editor.objectsOf(layer.id)) this.put(lv, o);
      }
      if (lv.layer !== layer) lv.layer = layer;
      lv.root.visible = layer.visible;
      lv.root.alpha = layer.opacity;
      lv.root.blendMode = pixiBlendMode(layer.blend);
      this.container.setChildIndex(lv.root, index);
    });
  }

  private makeLayer(layer: Layer): LayerView {
    const root = new Container({ label: `ww-objects-${layer.id}` });
    const shadows = new Container({ label: 'shadows' });
    const objects = new Container({ label: 'objects' });
    root.addChild(shadows, objects);
    return { layer, root, shadows, objects, nodes: new Map(), bands: new Map(), shadowGroups: new Map(), ySort: layerYSort(layer.params), shadowDefault: layerShadow(layer.params) };
  }

  private destroyLayer(lv: LayerView): void {
    for (const n of lv.nodes.values()) this.unindex(n);
    for (const b of lv.bands.values()) this.dirtyBands.delete(b);
    for (const n of lv.nodes.values()) if (n.special) destroyMesh(n.view as Mesh<MeshGeometry, Shader>);
    for (const g of lv.shadowGroups.values()) destroyShadowGroup(g);
    lv.shadowGroups.clear();
    lv.root.destroy({ children: true });
    lv.nodes.clear();
  }

  // ---------------------------------------------------------------------------- deltas

  private onDelta(layerId: string | null, delta: ObjectDelta | null): void {
    if (!this.app) return;
    if (layerId === null || delta === null) {
      this.rebuildAll = true;
      return;
    }
    const lv = this.layers.get(layerId);
    if (!lv) return; // a layer we haven't built yet: syncLayers builds it from doc.objects
    for (const id of delta.remove) this.remove(lv, id);
    for (const o of delta.put) this.put(lv, o);
  }

  private put(lv: LayerView, o: PlacedObject, force = false): void {
    const info = this.editor.assets.get(o.asset);
    if (!info) this.unknown.add(o.asset);
    const n = lv.nodes.get(o.id);
    const special = needsRecolour(o);
    if (!force && n && n.info === info && !special && !n.special && n.obj.asset === o.asset) {
      // Same art, plain: move / re-band in place.
      const prev = n.obj;
      n.obj = o;
      applyTransform(n.view, o, objectScale(o, info));
      this.placeInBand(n, prev);
      this.syncShadow(n);
      return;
    }
    if (n) this.remove(lv, o.id);
    const view = this.makeView(o, info);
    const node: Node = { obj: o, info, lv, view: view.c, textured: view.textured, special: view.special, band: null as unknown as Band, shadow: null, shadowGroup: null };
    lv.nodes.set(o.id, node);
    this.nodeOf.set(node.view, node);
    this.index(node);
    this.placeInBand(node, null);
    this.syncShadow(node);
    if (this.hidden.has(o.id)) this.showNode(node, false);
  }

  private remove(lv: LayerView, id: string): void {
    const n = lv.nodes.get(id);
    if (!n) return;
    lv.nodes.delete(id);
    this.unindex(n);
    n.band.c.removeChild(n.view);
    if (n.special) destroyMesh(n.view as Mesh<MeshGeometry, Shader>);
    else n.view.destroy();
    this.dropShadow(n);
  }

  private index(n: Node): void {
    let s = this.byAsset.get(n.obj.asset);
    if (!s) this.byAsset.set(n.obj.asset, (s = new Set()));
    s.add(n);
  }

  private unindex(n: Node): void {
    this.byAsset.get(n.obj.asset)?.delete(n);
  }

  private showNode(n: Node | undefined, visible: boolean): void {
    if (!n) return;
    n.view.visible = visible;
    if (n.shadow) n.shadow.visible = visible;
  }

  // ---------------------------------------------------------------------------- bands

  private placeInBand(n: Node, prev: PlacedObject | null): void {
    const lv = n.lv;
    const k = bandKeyOf(n.obj, lv.ySort);
    if (n.band && n.band.key === k.key) {
      if (prev && (prev.y !== n.obj.y || prev.z !== n.obj.z)) this.markDirty(n.band);
      return;
    }
    if (n.band) n.band.c.removeChild(n.view);
    let band = lv.bands.get(k.key);
    if (!band) {
      band = { lv, key: k.key, z: k.z, row: k.row, c: new Container({ isRenderGroup: true, label: `band ${k.key}` }), dirty: false };
      lv.bands.set(k.key, band);
      // Bands in (z, row) order; new ones are rare, so a linear insert is fine.
      const kids = lv.objects.children as Container[];
      let at = kids.length;
      const order = [...lv.bands.values()].sort((a, b) => a.z - b.z || a.row - b.row);
      const idx = order.indexOf(band);
      const after = order[idx + 1];
      if (after) at = Math.max(0, kids.indexOf(after.c));
      lv.objects.addChildAt(band.c, at);
    }
    n.band = band;
    band.c.addChild(n.view);
    this.markDirty(band);
  }

  private markDirty(b: Band): void {
    if (b.dirty) return;
    b.dirty = true;
    this.dirtyBands.add(b);
  }

  private sortBand(b: Band): void {
    b.dirty = false;
    const kids = b.c.children;
    if (kids.length < 2 || b.c.destroyed) return;
    const ySort = b.lv.ySort;
    const nodeOf = this.nodeOf;
    kids.sort((a, c) => {
      const na = nodeOf.get(a);
      const nc = nodeOf.get(c);
      return na && nc ? compareDrawOrder(na.obj, nc.obj, ySort) : 0;
    });
    const rg = (b.c as unknown as { renderGroup?: { structureDidChange: boolean } }).renderGroup;
    if (rg) rg.structureDidChange = true;
  }

  // ---------------------------------------------------------------------------- shadows

  private shadowSpecOf(n: Node): ObjectShadow | null {
    return n.obj.shadow === undefined ? n.lv.shadowDefault : n.obj.shadow;
  }

  private syncShadow(n: Node): void {
    const spec = this.shadowSpecOf(n);
    const art = n.info ? this.art.get(n.info.id) : undefined;
    if (!spec || !art || art.info !== n.info) {
      this.dropShadow(n);
      return;
    }
    const key = shadowKey(spec);
    const row = Math.floor(n.obj.y / OBJECT_BAND_PX);
    if (n.shadow && n.shadowGroup?.key === key) {
      applyTransform(n.shadow, n.obj, objectScale(n.obj, n.info), spec.dx, spec.dy);
      const band = this.shadowBand(n.shadowGroup, row);
      if (n.shadow.parent !== band) band.addChild(n.shadow);
      return;
    }
    this.dropShadow(n);
    const g = this.shadowGroup(n.lv, spec, key);
    const s = new Sprite(art.texture);
    s.anchor.set(n.info!.anchorX, n.info!.anchorY);
    applyTransform(s, n.obj, objectScale(n.obj, n.info), spec.dx, spec.dy);
    if (this.hidden.has(n.obj.id)) s.visible = false;
    this.shadowBand(g, row).addChild(s);
    g.count++;
    n.shadow = s;
    n.shadowGroup = g;
  }

  private dropShadow(n: Node): void {
    if (!n.shadow) return;
    n.shadow.destroy();
    n.shadow = null;
    const g = n.shadowGroup;
    n.shadowGroup = null;
    if (g && --g.count <= 0) {
      n.lv.shadowGroups.delete(g.key);
      destroyShadowGroup(g);
    }
  }

  private shadowGroup(lv: LayerView, spec: ObjectShadow, key: string): ShadowGroup {
    let g = lv.shadowGroups.get(key);
    if (g) return g;
    const c = new Container({ label: `shadow ${key}` });
    // A fixed filter area (the canvas plus a margin, world px): without it Pixi measures the
    // bounds of every shadow sprite each frame.
    const { width, height } = this.editor.doc.canvas;
    const pad = 1024;
    c.filterArea = new Rectangle(-pad, -pad, width + pad * 2, height + pad * 2);
    const colour = new ColorMatrixFilter();
    const [r, gg, b] = hexToRgb(spec.colour ?? '#000000');
    colour.matrix = [0, 0, 0, 0, r, 0, 0, 0, 0, gg, 0, 0, 0, 0, b, 0, 0, 0, spec.opacity, 0];
    g = { key, spec, c, colour, blur: spec.blur > 0 ? new BlurFilter({ strength: 1, quality: 2 }) : null, bands: new Map(), count: 0 };
    lv.shadowGroups.set(key, g);
    lv.shadows.addChild(c);
    this.applyShadowFilters(g);
    return g;
  }

  private shadowBand(g: ShadowGroup, row: number): Container {
    let b = g.bands.get(row);
    if (!b) {
      b = new Container({ isRenderGroup: true });
      g.bands.set(row, b);
      g.c.addChild(b);
    }
    return b;
  }

  private applyShadowFilters(g: ShadowGroup, zoom = this.editor.camera.zoom): void {
    if (g.blur) g.blur.strength = Math.min(MAX_BLUR, g.spec.blur * zoom);
    g.c.filters = g.blur && this.blurOn && g.spec.blur * zoom >= 0.5 ? [g.colour, g.blur] : [g.colour];
  }

  private syncShadowZoom(): void {
    const zoom = this.editor.camera.zoom;
    if (zoom === this.lastZoom) return;
    this.lastZoom = zoom;
    this.applyAllShadowFilters(zoom);
  }

  // ---------------------------------------------------------------------------- art

  /** Re-make the views of objects whose asset changed (`urls` null = check every asset against
   * the catalogue; else only assets whose art just arrived). */
  private refreshAssets(urls: Set<string> | null): void {
    for (const [assetId, nodes] of this.byAsset) {
      if (!nodes.size) continue;
      const info = this.editor.assets.get(assetId);
      if (urls) {
        if (!info || !urls.has(info.image.url)) continue;
      } else {
        const first = nodes.values().next().value as Node;
        if (first.info === info) continue;
      }
      for (const n of [...nodes]) this.put(n.lv, n.obj, true);
    }
  }

  /** The art for an asset on this build, or null (and a load started) while it isn't there. */
  private artFor(info: EditorAssetInfo): AssetArt | null {
    const have = this.art.get(info.id);
    if (have && have.info === info) return have;
    const url = info.image.url;
    if (!url) return null;
    const source = this.sources.get(url);
    if (!source) {
      if (!this.requested.has(url)) {
        this.requested.add(url);
        const app = this.app;
        const job = loadObjectImage(url).then((bitmap) => {
          if (!bitmap || this.app !== app || !this.app) {
            if (!bitmap) setTimeout(() => this.requested.delete(url), 30_000);
            return;
          }
          const src = new ImageSource({ resource: bitmap, scaleMode: 'linear', mipmapFilter: 'linear', autoGenerateMipmaps: true, maxAnisotropy: 4, addressMode: 'clamp-to-edge', label: 'ww-stamp-page' });
          this.sources.set(url, src);
          const bytes = Math.round(src.width * src.height * 4 * 1.34);
          this.gpuBytes += bytes;
          this.pageUse.set(url, { bytes, lastUsed: performance.now() });
          retainObjectImage(url);
          this.arrived.add(url);
        });
        this.track(job);
      }
      return null;
    }
    if (have) have.texture.destroy(false);
    const img = info.image;
    let frame: [number, number, number, number];
    let trim: [number, number, number, number];
    if (img.kind === 'atlas') {
      frame = [img.x, img.y, img.w, img.h];
      trim = [img.trimX, img.trimY, img.w, img.h];
    } else {
      frame = [0, 0, source.width, source.height];
      trim = [0, 0, info.width, info.height];
    }
    const texture = new Texture({
      source,
      frame: new Rectangle(...frame),
      orig: new Rectangle(0, 0, info.width, info.height),
      trim: new Rectangle(...trim),
    });
    const a: AssetArt = {
      info,
      texture,
      source,
      frame,
      map: [trim[0], trim[1], frame[2] / Math.max(1, trim[2]), frame[3] / Math.max(1, trim[3])],
      page: [source.width, source.height],
    };
    this.art.set(info.id, a);
    return a;
  }

  /** A faint box of the asset's true size (art loading) or the 64 px placeholder (unknown). */
  private placeholder(info: EditorAssetInfo | undefined): Texture {
    const w = info?.width ?? PLACEHOLDER_SIZE;
    const h = info?.height ?? PLACEHOLDER_SIZE;
    const key = `${w}x${h}`;
    let t = this.placeholders.get(key);
    if (!t) {
      t = new Texture({ source: Texture.WHITE.source, frame: new Rectangle(0, 0, 1, 1), orig: new Rectangle(0, 0, w, h), trim: new Rectangle(0, 0, w, h) });
      this.placeholders.set(key, t);
    }
    return t;
  }

  private makeView(o: PlacedObject, info: EditorAssetInfo | undefined): { c: Container; textured: boolean; special: boolean } {
    const s = objectScale(o, info);
    const art = info ? this.artFor(info) : null;
    if (!art) {
      const sp = new Sprite(this.placeholder(info));
      sp.anchor.set(info?.anchorX ?? 0.5, info?.anchorY ?? 1);
      sp.tint = 0x8a8a8a;
      sp.alpha = 0.3;
      applyTransform(sp, o, s);
      return { c: sp, textured: false, special: false };
    }
    if (!needsRecolour(o)) {
      const sp = new Sprite(art.texture);
      sp.anchor.set(art.info.anchorX, art.info.anchorY);
      applyTransform(sp, o, s);
      return { c: sp, textured: true, special: false };
    }
    const mesh = this.makeRecolourMesh(o, art, s);
    applyTransform(mesh, o, s);
    return { c: mesh, textured: true, special: true };
  }

  private makeRecolourMesh(o: PlacedObject, art: AssetArt, s: number): Mesh<MeshGeometry, Shader> {
    const info = art.info;
    const outline = o.outline && o.outline.width > 0 ? o.outline : null;
    const pad = outline ? outline.width / Math.max(1e-3, s) : 0;
    const w = info.width;
    const h = info.height;
    const ax = info.anchorX * w;
    const ay = info.anchorY * h;
    const l = -pad;
    const t = -pad;
    const r = w + pad;
    const b = h + pad;
    const geometry = new MeshGeometry({
      positions: new Float32Array([l - ax, t - ay, r - ax, t - ay, r - ax, b - ay, l - ax, b - ay]),
      uvs: new Float32Array([l, t, r, t, r, b, l, b]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    const slot = (i: number): Float32Array => {
      const c = o.colours?.[i];
      if (!c || info.customColours <= i) return new Float32Array([0, 0, 0, 0]);
      return new Float32Array([...hexToRgb(c), 1]);
    };
    const tint = o.tint && o.tint.amount > 0 ? o.tint : null;
    const shader = Shader.from({
      gl: { vertex: RECOLOUR_GL_VERTEX, fragment: RECOLOUR_GL_FRAGMENT, name: 'ww-recolour' },
      gpu: { vertex: { entryPoint: 'mainVert', source: RECOLOUR_WGSL }, fragment: { entryPoint: 'mainFrag', source: RECOLOUR_WGSL }, name: 'ww-recolour' },
      resources: {
        uTexture: art.source,
        uSampler: art.source.style,
        objUniforms: {
          uFrame: { value: new Float32Array(art.frame), type: 'vec4<f32>' },
          uMap: { value: new Float32Array(art.map), type: 'vec4<f32>' },
          uPage: { value: new Float32Array([art.page[0], art.page[1], pad, 0]), type: 'vec4<f32>' },
          uC0: { value: slot(0), type: 'vec4<f32>' },
          uC1: { value: slot(1), type: 'vec4<f32>' },
          uC2: { value: slot(2), type: 'vec4<f32>' },
          uHsv: { value: new Float32Array(o.hsv ? [o.hsv.h, o.hsv.s, o.hsv.v, 1] : [0, 1, 1, 0]), type: 'vec4<f32>' },
          uTint: { value: new Float32Array(tint ? [...hexToRgb(tint.colour), tint.amount] : [0, 0, 0, 0]), type: 'vec4<f32>' },
          uOutline: { value: new Float32Array(outline ? [...hexToRgb(outline.colour), 1] : [0, 0, 0, 0]), type: 'vec4<f32>' },
        },
      },
    });
    return new Mesh({ geometry, shader });
  }

  // ---------------------------------------------------------------------------- art LRU (ED4a 3)

  /** GPU bytes of stamp art kept beyond the pages in use (the scene sets a share of its budget). */
  setArtBudget(bytes: number): void {
    this.artBudget = Math.max(0, bytes);
  }

  /** Pages on the GPU right now (stats / tests). */
  get artPageCount(): number {
    return this.sources.size;
  }

  /** Mark the pages objects and the ghost draw with as used now, then drop what the policy
   * (artLru.ts) picks: only pages NO object or ghost uses, least recently used first - nothing
   * on screen pops. A dropped page re-uploads on demand (artFor), from the cached bitmap. */
  private sweepArt(now: number): void {
    this.lastSweep = now;
    if (!this.sources.size) return;
    const inUse = new Set(this.ghostUrls);
    for (const [assetId, nodes] of this.byAsset) {
      if (!nodes.size) continue;
      const url = this.editor.assets.get(assetId)?.image.url;
      if (url) inUse.add(url);
    }
    const pages: ArtPage[] = [];
    for (const [url, u] of this.pageUse) {
      const used = inUse.has(url);
      if (used) u.lastUsed = now;
      pages.push({ key: url, bytes: u.bytes, lastUsed: u.lastUsed, inUse: used });
    }
    for (const url of chooseArtEvictions(pages, this.artBudget, this.step, now)) this.dropPage(url);
  }

  private dropPage(url: string): void {
    const src = this.sources.get(url);
    if (!src) return;
    for (const [id, a] of this.art) {
      if (a.source !== src) continue;
      a.texture.destroy(false);
      this.art.delete(id);
    }
    src.destroy();
    this.sources.delete(url);
    this.requested.delete(url);
    this.gpuBytes -= this.pageUse.get(url)?.bytes ?? 0;
    this.pageUse.delete(url);
    releaseObjectImage(url);
  }

  // ---------------------------------------------------------------------------- ghost

  private syncGhost(): void {
    const g = getObjectGhost(this.editor);
    const key = [g.version, this.editor.toolOptions(), this.editor.palette.version, this.catalog];
    if (key.length === this.ghostKey.length && key.every((v, i) => v === this.ghostKey[i])) return;
    this.ghostKey = key;
    this.clearGhost();
    const objects = g.compute ? g.compute() : g.objects;
    this.ghost.alpha = g.alpha;
    this.ghostUrls.clear();
    for (const o of objects) {
      const info = this.editor.assets.get(o.asset);
      if (!info) this.unknown.add(o.asset);
      else if (info.image.url) this.ghostUrls.add(info.image.url);
      const v = this.makeView(o, info);
      this.ghostNodes.push(v.c);
      this.ghost.addChild(v.c);
    }
  }

  private clearGhost(): void {
    for (const c of this.ghostNodes) {
      if (c instanceof Mesh) destroyMesh(c as Mesh<MeshGeometry, Shader>);
      else c.destroy();
    }
    this.ghostNodes = [];
  }
}

function shadowSig(s: ObjectShadow | null): string {
  return s ? shadowKey(s) : '';
}

function destroyShadowGroup(g: ShadowGroup): void {
  g.c.filters = null;
  g.colour.destroy();
  g.blur?.destroy();
  g.c.destroy({ children: true });
}

function destroyMesh(m: Mesh<MeshGeometry, Shader>): void {
  const geometry = m.geometry;
  const shader = m.shader;
  m.destroy();
  geometry?.destroy();
  shader?.destroy();
}
