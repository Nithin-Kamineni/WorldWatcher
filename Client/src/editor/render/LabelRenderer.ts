/** Labels on the GPU (Phase 6, Plan/04 §3.4 render order 12: above the effects, so labels are never
 * graded or vignetted). MSDF text from the offline font atlases (render/labelFonts.ts), drawn with
 * the `msdf text` shader (engine/shaders/msdf.ts): fill, outline, glow and soft shadow are all
 * passes of that one shader - no Pixi filters.
 *
 * Shape of the scene (in EditorScene.overlaySlots.labels):
 *
 *   container
 *     one Container per `labels` layer (document order; the layer's visible / opacity / blend)
 *       chunks: consecutive labels in `compareZ` order, one mesh each (up to 8 font atlases)
 *       (core/labels/labelMesh.ts, content-defined boundaries: an edit rebuilds one chunk)
 *     draft   the tool's ghost / in-place edited copy (vectorDrafts().label), its own tiny mesh so
 *             typing never rebuilds a layer chunk; follows its layer's visibility and opacity
 *     extra   synthetic labels other renderers publish (core/labels/extraLabels.ts: the scale
 *             bar's numbers), never indexed or hit-tested
 *
 * Incremental: `onVector` deltas mark the layers they touch dirty (live strokes don't emit(), so
 * the renderer follows deltas, never `editor.version`); drafts / hidden ids and extra labels are
 * compared by `version` once per frame; `onFontsChanged` (an atlas arrived) re-lays the layers.
 * Nothing runs per frame when nothing changed except those compares.
 *
 * Fonts load on demand: a chunk whose family hasn't arrived isn't drawn yet (its labels still lay
 * out and hit-test with the approximate metrics); when it lands the layers rebuild.
 *
 * Context loss: `teardown` drops every GPU object; `build` makes them again from `editor.doc` and
 * the CPU atlas bitmaps (kept by labelFonts.ts for the page). */
import { BufferImageSource, Container, ImageSource, Mesh, MeshGeometry, Shader, type Application, type TextureSource } from 'pixi.js';
import { allLayers } from '../core/document/createDocument';
import type { LabelItem } from '../core/document/labels';
import type { Layer, LayerGroup } from '../core/document/types';
import type { VectorCollection, VectorDelta } from '../core/document/vector';
import type { Editor } from '../core/Editor';
import { allExtraLabels, extraLabels } from '../core/labels/extraLabels';
import { FALLBACK_FONT_ID, canonicalFamily, fontsVersion, hasRealMetrics, onFontsChanged } from '../core/labels/fonts';
import { LABEL_FONT_SLOTS, buildLabelBuffers, chunkLabels, sortLabels } from '../core/labels/labelMesh';
import { vectorDrafts } from '../core/vector/drafts';
import { MSDF_GL_FRAGMENT, MSDF_GL_VERTEX, MSDF_WGSL } from '../../engine/shaders/msdf';
import { pixiBlendMode } from './blendModes';
import { fallbackFontBitmap, labelFontBitmap, labelFontsSettled, labelFontsVersion } from './labelFonts';

type LabelMesh = Mesh<MeshGeometry, Shader>;

interface ChunkView {
  /** Atlas slot order (LabelChunk.fonts). */
  fonts: string[];
  items: LabelItem[];
  mesh: LabelMesh;
  /** fontsVersion() the mesh was built at: a font (or the fallback) arriving re-lays everything. */
  fontsVer: number;
  quads: number;
}

interface SetView {
  c: Container;
  chunks: ChunkView[];
}

interface LayerView {
  layer: Layer;
  /** The layer's container (visible / opacity / blend): `set.c` then `hot.c`. */
  root: Container;
  set: SetView;
  /** Labels under a live vector stroke (a drag), drawn on top of the layer in their own small
   * mesh so each move rebuilds one label, not a 32-label chunk and a re-sort of the layer. */
  hot: SetView;
}

export class LabelRenderer {
  readonly editor: Editor;
  /** Render order 12; the scene adds it to `overlaySlots.labels`. */
  container: Container = new Container({ label: 'ww-labels' });
  /** Bytes of atlas textures on the GPU, for the Memory Governor. */
  gpuBytes = 0;

  private app: Application | null = null;
  private layers = new Map<string, LayerView>();
  private draft: SetView | null = null;
  private extra: SetView | null = null;
  private layersRoot: Container = new Container();
  private dirty = new Set<string>();
  private lastGroups: LayerGroup[] | null = null;
  private lastDraftVersion = -1;
  private lastDraft: LabelItem | null = null;
  /** Layers the hidden ids touched last time (so clearing them redraws those layers). */
  private hiddenLayers = new Set<string>();
  private lastHidden: ReadonlySet<string> | null = null;
  private lastExtraVersion = -1;
  private extraDirty = false;
  private draftDirty = false;
  private rebuildAll = false;
  /** Families some label wanted but whose atlas hasn't arrived. */
  private waiting = new Set<string>();
  private families = new Map<string, string>();
  private atlases = new Map<string, TextureSource>();
  /** One Shader per atlas set (slot order), shared by every chunk binding those atlases. */
  private shaders = new Map<string, Shader>();
  /** id -> layer of labels pulled out of their chunk while a vector stroke moves them. */
  private hot = new Map<string, string>();
  private hotDirty = new Set<string>();
  private empty: TextureSource | null = null;
  private readonly unsubVector: () => void;
  private readonly unsubFonts: () => void;

  constructor(editor: Editor) {
    this.editor = editor;
    this.unsubVector = editor.onVector((coll, delta) => this.onDelta(coll, delta));
    this.unsubFonts = onFontsChanged(() => {
      // Rare (once per family per page): re-lay everything that could use the new metrics.
      this.rebuildAll = true;
    });
  }

  // ---------------------------------------------------------------------------- lifecycle

  build(app: Application): void {
    this.app = app;
    this.container = new Container({ label: 'ww-labels' });
    this.layersRoot = new Container({ label: 'ww-labels-layers' });
    this.container.addChild(this.layersRoot);
    this.draft = { c: new Container({ label: 'ww-labels-draft' }), chunks: [] };
    this.extra = { c: new Container({ label: 'ww-labels-extra' }), chunks: [] };
    this.container.addChild(this.draft.c, this.extra.c);
    this.layers.clear();
    this.dirty.clear();
    this.hot.clear();
    this.hotDirty.clear();
    this.lastGroups = null;
    this.lastDraftVersion = -1;
    this.lastDraft = null;
    this.hiddenLayers.clear();
    this.lastHidden = null;
    this.lastExtraVersion = -1;
    this.extraDirty = true;
    this.draftDirty = true;
    this.rebuildAll = false;
    this.update();
  }

  teardown(): void {
    for (const lv of this.layers.values()) destroyLayer(lv);
    this.layers.clear();
    for (const sh of this.shaders.values()) sh.destroy();
    this.shaders.clear();
    if (this.draft) destroySet(this.draft);
    if (this.extra) destroySet(this.extra);
    this.draft = this.extra = null;
    this.container.destroy({ children: true });
    for (const s of this.atlases.values()) s.destroy();
    this.atlases.clear();
    this.empty?.destroy();
    this.empty = null;
    this.gpuBytes = 0;
    this.app = null;
  }

  dispose(): void {
    this.unsubVector();
    this.unsubFonts();
  }

  // ---------------------------------------------------------------------------- public API

  /** Resolves when every font atlas the labels use has loaded (or failed) and every mesh is
   * current - for pixel tests and export. */
  async settled(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      this.update();
      await labelFontsSettled();
      this.update();
      if (!this.dirty.size && !this.rebuildAll && !this.pendingFonts()) return;
      await new Promise((r) => setTimeout(r, 16));
    }
  }

  /** Labels with a mesh on this build (draft and extra labels included). */
  get labelCount(): number {
    let n = 0;
    for (const set of this.sets()) for (const c of set.chunks) n += c.items.length;
    return n;
  }

  /** Meshes (= draw calls) on this build - a perf diagnostic. */
  get chunkCount(): number {
    let n = 0;
    for (const set of this.sets()) n += set.chunks.length;
    return n;
  }

  /** Glyph-pass quads on the GPU - a perf diagnostic. */
  get quadCount(): number {
    let n = 0;
    for (const set of this.sets()) for (const c of set.chunks) n += c.quads;
    return n;
  }

  /** Families wanted but not drawn yet (atlas loading, or not built on this machine). */
  get waitingFonts(): string[] {
    return [...this.waiting];
  }

  /** Export hook (EditorScene.regionRenderHooks): bring every mesh up to date and hide the tool's
   * ghost; returns the restore. */
  /** Phase 8 player render: this layer's containers, for EditorScene.renderRegion to hide. */
  containersFor(layerId: string): Container[] {
    const lv = this.layers.get(layerId);
    return lv ? [lv.root] : [];
  }

  beginRegionRender(opts: { keepDraft?: boolean } = {}): () => void {
    this.update();
    // The globe texture keeps an in-place edit's draft (GLB-S1: typing shows on the globe before
    // Enter); exports never do.
    const d = opts.keepDraft ? undefined : this.draft?.c;
    const was = d?.visible ?? false;
    if (d) d.visible = false;
    return () => {
      if (d && !d.destroyed) d.visible = was;
    };
  }

  // ---------------------------------------------------------------------------- frame

  /** Once per frame (EditorScene.onFrameStart). */
  update(): void {
    if (!this.app) return;
    if (this.rebuildAll) {
      this.rebuildAll = false;
      for (const lv of this.layers.values()) this.dirty.add(lv.layer.id);
      this.draftDirty = true;
      this.extraDirty = true;
    }
    this.syncLayers();
    this.syncDrafts();
    // The stroke ended: fold its labels back into their chunks (one rebuild, at pointer-up).
    if (this.hot.size && !this.editor.vectorStroking) {
      for (const layer of this.hot.values()) {
        this.dirty.add(layer);
        this.hotDirty.add(layer);
      }
      this.hot.clear();
    }
    const ev = extraLabels(this.editor).version;
    if (ev !== this.lastExtraVersion) {
      this.lastExtraVersion = ev;
      this.extraDirty = true;
    }
    if (this.dirty.size) {
      for (const id of this.dirty) {
        const lv = this.layers.get(id);
        if (lv) this.syncSet(lv.set, this.layerItems(lv.layer.id));
      }
      this.dirty.clear();
    }
    if (this.hotDirty.size) {
      for (const id of this.hotDirty) {
        const lv = this.layers.get(id);
        if (lv) this.syncSet(lv.hot, this.hotItems(id));
      }
      this.hotDirty.clear();
    }
    if (this.draftDirty && this.draft) {
      this.draftDirty = false;
      const d = vectorDrafts(this.editor).label;
      this.syncSet(this.draft, d ? [d] : []);
      const lv = d ? this.layers.get(d.layer) : null;
      // ED6a 5: the label tool's ghost shows before the map has a labels layer (layer '' - the
      // first click makes one); otherwise the draft follows its layer's visibility.
      this.draft.c.visible = !!d && (d.layer === '' || (!!lv && lv.layer.visible));
      this.draft.c.alpha = lv?.layer.opacity ?? 1;
    }
    if (this.extraDirty && this.extra) {
      this.extraDirty = false;
      this.syncSet(this.extra, allExtraLabels(this.editor));
    }
  }

  private *sets(): Iterable<SetView> {
    for (const lv of this.layers.values()) {
      yield lv.set;
      yield lv.hot;
    }
    if (this.draft) yield this.draft;
    if (this.extra) yield this.extra;
  }

  private pendingFonts(): boolean {
    for (const fam of this.waiting) if (labelFontBitmap(fam)) return true; // arrived, not drawn yet
    return false;
  }

  private onDelta(coll: VectorCollection | null, delta: VectorDelta | null): void {
    if (!this.app) return;
    if (coll === null || delta === null) {
      this.rebuildAll = true;
      return;
    }
    if (coll !== 'labels') return;
    if (this.editor.vectorStroking) {
      // A drag: the first move pulls the label out of its chunk (one layer rebuild); every later
      // move only rebuilds the layer's hot mesh.
      let rest = false;
      for (const it of delta.put) {
        const was = this.hot.get(it.id);
        if (was === it.layer) {
          this.hotDirty.add(it.layer);
          continue;
        }
        if (was !== undefined) this.hotDirty.add(was);
        this.hot.set(it.id, it.layer);
        this.hotDirty.add(it.layer);
        rest = true;
      }
      for (const id of delta.remove) {
        const was = this.hot.get(id);
        if (was !== undefined) {
          this.hot.delete(id);
          this.hotDirty.add(was);
        } else rest = true;
      }
      if (!rest) return;
    }
    for (const it of delta.put) this.dirty.add(it.layer);
    const ids = new Set(delta.remove);
    for (const it of delta.put) ids.add(it.id);
    for (const [layerId, lv] of this.layers) {
      if (this.dirty.has(layerId)) continue;
      if (hasAny(lv.set, ids)) this.dirty.add(layerId);
    }
  }

  private syncLayers(): void {
    const doc = this.editor.doc;
    if (doc.groups === this.lastGroups) return;
    this.lastGroups = doc.groups;
    const layers = allLayers(doc).filter((l) => l.kind === 'labels');
    const wanted = new Set(layers.map((l) => l.id));
    for (const [id, lv] of this.layers) {
      if (wanted.has(id)) continue;
      destroyLayer(lv);
      this.layers.delete(id);
    }
    layers.forEach((layer, index) => {
      let lv = this.layers.get(layer.id);
      if (!lv) {
        const root = new Container({ label: `ww-labels-${layer.id}` });
        lv = { layer, root, set: { c: new Container(), chunks: [] }, hot: { c: new Container({ label: 'hot' }), chunks: [] } };
        root.addChild(lv.set.c, lv.hot.c);
        this.layers.set(layer.id, lv);
        this.layersRoot.addChild(root);
        this.dirty.add(layer.id);
      }
      lv.layer = layer;
      lv.root.visible = layer.visible;
      lv.root.alpha = layer.opacity;
      lv.root.blendMode = pixiBlendMode(layer.blend);
      this.layersRoot.setChildIndex(lv.root, index);
    });
    this.draftDirty = true; // the draft follows its layer's visibility / opacity
  }

  private syncDrafts(): void {
    const d = vectorDrafts(this.editor);
    if (d.version === this.lastDraftVersion) return;
    this.lastDraftVersion = d.version;
    if (d.label !== this.lastDraft) {
      this.lastDraft = d.label;
      this.draftDirty = true;
    }
    // Hidden ids (a new set on every change): redraw the layers they are on now and were on.
    if (d.hidden !== this.lastHidden) {
      this.lastHidden = d.hidden;
      const now = new Set<string>();
      if (d.hidden.size) for (const l of this.editor.doc.labels ?? []) if (d.hidden.has(l.id)) now.add(l.layer);
      for (const id of this.hiddenLayers) this.dirty.add(id);
      for (const id of now) this.dirty.add(id);
      this.hiddenLayers = now;
    }
  }

  private layerItems(layerId: string): LabelItem[] {
    const d = vectorDrafts(this.editor);
    const out: LabelItem[] = [];
    const hot = this.hot;
    for (const l of this.editor.doc.labels ?? []) if (l.layer === layerId && !d.hidden.has(l.id) && !hot.has(l.id)) out.push(l);
    return out;
  }

  private hotItems(layerId: string): LabelItem[] {
    const d = vectorDrafts(this.editor);
    const out: LabelItem[] = [];
    for (const [id, layer] of this.hot) {
      if (layer !== layerId || d.hidden.has(id)) continue;
      const it = this.editor.vectorItem('labels', id) as LabelItem | undefined;
      if (it && it.layer === layerId) out.push(it);
    }
    return out;
  }

  // ---------------------------------------------------------------------------- chunks

  /** Re-chunk one set; meshes whose items (by identity, same order) and fonts are unchanged are kept. */
  private syncSet(set: SetView, items: LabelItem[]): void {
    // Ask for every family in use: until its atlas lands, its labels lay out with the stand-in
    // (which has no atlas rects, so they make no quads and no chunk would ever ask).
    for (const it of items) {
      const fam = this.family(it.font);
      if (hasRealMetrics(fam)) continue;
      labelFontBitmap(fam);
      this.waiting.add(fam);
    }
    for (const fam of this.waiting) if (hasRealMetrics(fam)) this.waiting.delete(fam);
    const wanted = chunkLabels(sortLabels(items));
    const old = set.chunks;
    const byFirst = new Map<LabelItem, ChunkView[]>();
    for (const c of old) {
      const list = byFirst.get(c.items[0]);
      if (list) list.push(c);
      else byFirst.set(c.items[0], [c]);
    }
    const kept = new Set<ChunkView>();
    const next: ChunkView[] = [];
    const fv = fontsVersion();
    for (const w of wanted) {
      const cands = byFirst.get(w.items[0]);
      const hit = cands?.find((c) => !kept.has(c) && c.fontsVer === fv && sameItems(c.items, w.items));
      if (hit) {
        kept.add(hit);
        next.push(hit);
        continue;
      }
      const made = this.makeChunk(w.fonts, w.items);
      if (made) next.push(made);
    }
    for (const c of old) if (!kept.has(c)) destroyChunk(c);
    set.chunks = next;
    set.c.removeChildren();
    for (const c of next) set.c.addChild(c.mesh);
  }

  private makeChunk(fonts: string[], items: LabelItem[]): ChunkView | null {
    const b = buildLabelBuffers(items, fonts);
    if (!b.quads) return null;
    const geometry = new MeshGeometry({ positions: b.positions, uvs: b.uvs, indices: b.indices });
    geometry.addAttribute('aColor', { buffer: b.colours, format: 'float32x4', stride: 16, offset: 0 });
    geometry.addAttribute('aStyle', { buffer: b.styles, format: 'float32x4', stride: 16, offset: 0 });
    const key = fonts.join('|');
    let shader = this.shaders.get(key);
    if (!shader) {
      // Only real (loaded) fonts make quads, so every slot's atlas is on the page.
      const resources: Record<string, unknown> = {};
      for (let i = 0; i < LABEL_FONT_SLOTS; i++) {
        const src = (i < fonts.length ? this.atlasFor(fonts[i]) : null) ?? this.emptySource();
        resources[`uFont${i}`] = src;
        resources[`uFont${i}Sampler`] = src.style;
      }
      shader = Shader.from({
        gl: { vertex: MSDF_GL_VERTEX, fragment: MSDF_GL_FRAGMENT, name: 'ww-msdf-text' },
        gpu: { vertex: { entryPoint: 'mainVert', source: MSDF_WGSL }, fragment: { entryPoint: 'mainFrag', source: MSDF_WGSL }, name: 'ww-msdf-text' },
        resources,
      });
      this.shaders.set(key, shader);
    }
    const mesh = new Mesh({ geometry, shader }) as LabelMesh;
    return { fonts, items, mesh, fontsVer: fontsVersion(), quads: b.quads };
  }

  /** The atlas of a family (or `FALLBACK_FONT_ID`) on this build, or null while it loads (a load
   * is started). */
  private atlasFor(font: string): TextureSource | null {
    const key = font === FALLBACK_FONT_ID ? font : canonicalFamily(font);
    const have = this.atlases.get(key);
    if (have) return have;
    const bmp = key === FALLBACK_FONT_ID ? fallbackFontBitmap() : labelFontBitmap(key);
    return bmp ? this.makeAtlas(key, bmp) : null;
  }

  private emptySource(): TextureSource {
    this.empty ??= new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1, format: 'rgba8unorm', alphaMode: 'no-premultiply-alpha', label: 'ww-msdf-empty' });
    return this.empty;
  }

  private makeAtlas(key: string, bmp: ImageBitmap): TextureSource {
    // Distance data: linear, no mipmaps (they would blur the field's edges), no premultiply.
    const src = new ImageSource({
      resource: bmp,
      scaleMode: 'linear',
      addressMode: 'clamp-to-edge',
      alphaMode: 'no-premultiply-alpha',
      autoGenerateMipmaps: false,
      label: `ww-msdf-${key}`,
    });
    this.atlases.set(key, src);
    this.gpuBytes += bmp.width * bmp.height * 4;
    return src;
  }

  /** canonicalFamily, memoised per spelling (it runs for every label on a layer rebuild). */
  private family(name: string): string {
    let f = this.families.get(name);
    if (!f) {
      f = canonicalFamily(name);
      this.families.set(name, f);
    }
    return f;
  }

  /** Diagnostics: the atlases version the loader is at (perf harness). */
  get fontsVersion(): number {
    return labelFontsVersion();
  }
}

function sameItems(a: readonly LabelItem[], b: readonly LabelItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function hasAny(set: SetView, ids: ReadonlySet<string>): boolean {
  if (!ids.size) return false;
  for (const c of set.chunks) for (const it of c.items) if (ids.has(it.id)) return true;
  return false;
}

/** The shader is shared (LabelRenderer.shaders) and outlives the chunk. */
function destroyChunk(c: ChunkView): void {
  const geometry = c.mesh.geometry;
  c.mesh.destroy();
  geometry?.destroy();
}

function destroyLayer(lv: LayerView): void {
  destroySet(lv.set);
  destroySet(lv.hot);
  lv.root.destroy({ children: true });
}

function destroySet(set: SetView): void {
  for (const c of set.chunks) destroyChunk(c);
  set.chunks = [];
  set.c.destroy({ children: true });
}
