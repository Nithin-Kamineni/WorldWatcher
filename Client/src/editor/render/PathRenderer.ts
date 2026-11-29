/** Paths on the GPU (Phase 5, Plan/04 §3.4 render order 8 "paths", and 10.5 for Wonderdraft's
 * "Draw over symbols"; budget §4.3: 500 paths at 60 fps; Plan/03 §7).
 *
 * Shape of the scene, per `paths` layer (document order; the layer's visible / opacity / blend):
 *
 *   under  (in EditorScene.vectorSlots.paths)      chunks of the layer's ordinary paths
 *   over   (in EditorScene.vectorSlots.pathsOver)  chunks of its `overObjects` paths
 *
 * A CHUNK is a run of consecutive same-style paths (in `compareZ` order) merged into one mesh with
 * the `path stroke` shader (engine/shaders/pathStroke.ts): one draw call, the style's strip tiled
 * along each curve, tinted and faded per path through a vertex colour. Boundaries are
 * content-defined (core/vector/pathBatch.ts), so an edit rebuilds the one chunk it touched and
 * every other mesh is kept. Stroke geometry is cached per item identity; nothing runs per frame
 * except a few identity / version compares.
 *
 * Strips: WD's 10 path strips are fetched (render/vectorTextures.ts), the 5 textured styles are
 * generated here (core/vector/pathStripGen.ts, registered with `registerGeneratedStrip`). Until a
 * strip arrives a chunk draws the flat stand-in (`fallbackPathStrip`: white, dashes kept), and
 * swaps texture when `vectorTexturesVersion()` moves - no geometry rebuild.
 *
 * Drafts (core/vector/drafts.ts): the tool's ghost path draws exactly like an item (same chunking,
 * same layer, same order), and `hidden` ids are skipped - both compared by `version` per frame.
 *
 * Context loss: `teardown` drops every GPU object; `build` makes them again from `editor.doc` and
 * the CPU strip bitmaps (which live for the page). */
import { BufferImageSource, Container, ImageSource, Mesh, MeshGeometry, Shader, type Application, type TextureSource } from 'pixi.js';
import { allLayers } from '../core/document/createDocument';
import type { Layer, LayerGroup } from '../core/document/types';
import { PATH_STYLES, TEXTURED_PATH_STYLES, compareZ, type PathItem, type PathStyle, type TexturedPathStyle, type VectorCollection, type VectorDelta } from '../core/document/vector';
import type { Editor } from '../core/Editor';
import { vectorDrafts } from '../core/vector/drafts';
import { chunkPaths, mergePathStrokes, sameChunk } from '../core/vector/pathBatch';
import { fallbackPathStrip, generatePathStrip } from '../core/vector/pathStripGen';
import { PATH_GL_FRAGMENT, PATH_GL_VERTEX, PATH_WGSL } from '../../engine/shaders/pathStroke';
import { pixiBlendMode } from './blendModes';
import { pathStripBitmap, registerGeneratedStrip, vectorTexturesSettled, vectorTexturesVersion } from './vectorTextures';

// The textured styles' generator: integer-hash noise, ~1-3 ms per strip, so no worker.
registerGeneratedStrip(async (style) => {
  if (!(TEXTURED_PATH_STYLES as readonly string[]).includes(style)) return null;
  const s = generatePathStrip(style as TexturedPathStyle);
  return createImageBitmap(new ImageData(s.data, s.width, s.height), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
});

type PathMesh = Mesh<MeshGeometry, Shader>;

interface ChunkView {
  style: PathStyle;
  items: PathItem[];
  mesh: PathMesh;
  /** The source the mesh samples (real strip or the fallback). */
  source: TextureSource;
}

interface SideView {
  c: Container;
  chunks: ChunkView[];
}

interface LayerView {
  layer: Layer;
  under: SideView;
  over: SideView;
}

export class PathRenderer {
  readonly editor: Editor;
  /** Render order 8: every paths layer's ordinary paths. The scene adds it to `vectorSlots.paths`. */
  under: Container = new Container({ label: 'ww-paths' });
  /** Render order 10.5: every paths layer's "draw over symbols" paths (`vectorSlots.pathsOver`). */
  over: Container = new Container({ label: 'ww-paths-over' });
  /** Bytes of strip textures on the GPU, for the Memory Governor. */
  gpuBytes = 0;

  private app: Application | null = null;
  private layers = new Map<string, LayerView>();
  private dirty = new Set<string>();
  private lastGroups: LayerGroup[] | null = null;
  private lastDraftVersion = -1;
  /** Layers the draft / hidden ids touched last time (so clearing them redraws those layers). */
  private draftLayers = new Set<string>();
  private lastTexVersion = -1;
  private rebuildAll = false;
  private strips = new Map<PathStyle, TextureSource>();
  private fallbacks = new Map<PathStyle, TextureSource>();
  private readonly unsubVector: () => void;

  constructor(editor: Editor) {
    this.editor = editor;
    this.unsubVector = editor.onVector((coll, delta) => this.onDelta(coll, delta));
  }

  // ---------------------------------------------------------------------------- lifecycle

  build(app: Application): void {
    this.app = app;
    this.under = new Container({ label: 'ww-paths' });
    this.over = new Container({ label: 'ww-paths-over' });
    this.layers.clear();
    this.dirty.clear();
    this.lastGroups = null;
    this.lastDraftVersion = -1;
    this.draftLayers.clear();
    this.lastTexVersion = -1;
    this.rebuildAll = false;
    this.update();
  }

  teardown(): void {
    for (const lv of this.layers.values()) destroyLayer(lv);
    this.layers.clear();
    this.under.destroy({ children: true });
    this.over.destroy({ children: true });
    for (const s of this.strips.values()) s.destroy();
    for (const s of this.fallbacks.values()) s.destroy();
    this.strips.clear();
    this.fallbacks.clear();
    this.gpuBytes = 0;
    this.app = null;
  }

  dispose(): void {
    this.unsubVector();
  }

  // ---------------------------------------------------------------------------- public API

  /** Resolves when every strip asked for has loaded (or failed) and the meshes are current - for
   * pixel tests. Asks for every style's strip, so a later path never draws the fallback. */
  async settled(): Promise<void> {
    for (const s of PATH_STYLES) pathStripBitmap(s);
    for (let i = 0; i < 50; i++) {
      await vectorTexturesSettled();
      this.update();
      if (vectorTexturesVersion() === this.lastTexVersion && !this.dirty.size) return;
    }
  }

  /** Paths with a mesh on this build (drafts included). */
  get pathCount(): number {
    let n = 0;
    for (const lv of this.layers.values()) for (const side of [lv.under, lv.over]) for (const c of side.chunks) n += c.items.length;
    return n;
  }

  /** Meshes (= draw calls) on this build - a perf diagnostic. */
  get chunkCount(): number {
    let n = 0;
    for (const lv of this.layers.values()) n += lv.under.chunks.length + lv.over.chunks.length;
    return n;
  }

  /** Chunks still drawing the flat stand-in (their strip hasn't arrived). */
  get fallbackCount(): number {
    let n = 0;
    for (const lv of this.layers.values()) for (const side of [lv.under, lv.over]) for (const c of side.chunks) if (c.source === this.fallbacks.get(c.style)) n++;
    return n;
  }

  // ---------------------------------------------------------------------------- frame

  /** Once per frame (EditorScene.onFrameStart): layers, drafts, strips, dirty layers. */
  /** Phase 8 player render: this layer's containers, for EditorScene.renderRegion to hide. */
  containersFor(layerId: string): Container[] {
    const lv = this.layers.get(layerId);
    return lv ? [lv.under.c, lv.over.c] : [];
  }

  update(): void {
    if (!this.app) return;
    if (this.rebuildAll) {
      this.rebuildAll = false;
      for (const lv of this.layers.values()) destroyLayer(lv);
      this.layers.clear();
      this.lastGroups = null;
    }
    this.syncLayers();
    this.syncDrafts();
    const tv = vectorTexturesVersion();
    if (tv !== this.lastTexVersion) {
      this.lastTexVersion = tv;
      for (const lv of this.layers.values()) for (const side of [lv.under, lv.over]) for (const c of side.chunks) this.bindStrip(c);
    }
    if (this.dirty.size) {
      for (const id of this.dirty) {
        const lv = this.layers.get(id);
        if (lv) this.rebuildLayer(lv);
      }
      this.dirty.clear();
    }
  }

  private onDelta(coll: VectorCollection | null, delta: VectorDelta | null): void {
    if (!this.app) return;
    if (coll === null || delta === null) {
      this.rebuildAll = true;
      return;
    }
    if (coll !== 'paths') return;
    // The layers a delta touches: its items' layers, and the layer each replaced / removed item
    // was on (read from the meshes - the doc already holds the new state).
    for (const it of delta.put) this.dirty.add(it.layer);
    const ids = new Set(delta.remove);
    for (const it of delta.put) ids.add(it.id);
    for (const [layerId, lv] of this.layers) {
      if (this.dirty.has(layerId)) continue;
      if (hasAny(lv, ids)) this.dirty.add(layerId);
    }
  }

  private syncLayers(): void {
    const doc = this.editor.doc;
    if (doc.groups === this.lastGroups) return;
    this.lastGroups = doc.groups;
    const layers = allLayers(doc).filter((l) => l.kind === 'paths');
    const wanted = new Set(layers.map((l) => l.id));
    for (const [id, lv] of this.layers) {
      if (wanted.has(id)) continue;
      destroyLayer(lv);
      this.layers.delete(id);
    }
    layers.forEach((layer, index) => {
      let lv = this.layers.get(layer.id);
      if (!lv) {
        lv = {
          layer,
          under: { c: new Container({ label: `ww-paths-${layer.id}` }), chunks: [] },
          over: { c: new Container({ label: `ww-paths-over-${layer.id}` }), chunks: [] },
        };
        this.layers.set(layer.id, lv);
        this.under.addChild(lv.under.c);
        this.over.addChild(lv.over.c);
        this.dirty.add(layer.id);
      }
      lv.layer = layer;
      for (const side of [lv.under, lv.over]) {
        side.c.visible = layer.visible;
        side.c.alpha = layer.opacity;
        side.c.blendMode = pixiBlendMode(layer.blend);
      }
      this.under.setChildIndex(lv.under.c, index);
      this.over.setChildIndex(lv.over.c, index);
    });
  }

  private syncDrafts(): void {
    const d = vectorDrafts(this.editor);
    if (d.version === this.lastDraftVersion) return;
    this.lastDraftVersion = d.version;
    const now = new Set<string>();
    if (d.path) now.add(d.path.layer);
    if (d.hidden.size) {
      for (const [layerId, lv] of this.layers) if (hasAny(lv, d.hidden)) now.add(layerId);
      for (const p of this.editor.doc.paths) if (d.hidden.has(p.id)) now.add(p.layer);
    }
    for (const id of this.draftLayers) this.dirty.add(id);
    for (const id of now) this.dirty.add(id);
    this.draftLayers = now;
  }

  // ---------------------------------------------------------------------------- chunks

  /** Re-chunk one layer; meshes whose items are unchanged (by identity, same order) are kept. */
  private rebuildLayer(lv: LayerView): void {
    const d = vectorDrafts(this.editor);
    const draft = d.path && d.path.layer === lv.layer.id ? d.path : null;
    const items: PathItem[] = [];
    for (const p of this.editor.doc.paths) {
      if (p.layer !== lv.layer.id || d.hidden.has(p.id) || (draft && p.id === draft.id)) continue;
      items.push(p);
    }
    if (draft) items.push(draft);
    items.sort(compareZ);
    this.syncSide(lv.under, items.filter((p) => !p.overObjects));
    this.syncSide(lv.over, items.filter((p) => p.overObjects));
  }

  private syncSide(side: SideView, sorted: PathItem[]): void {
    const wanted = chunkPaths(sorted);
    const old = side.chunks;
    // Keep the old meshes whose item list survives exactly; index them by their first item.
    const byFirst = new Map<PathItem, ChunkView[]>();
    for (const c of old) {
      const k = c.items[0];
      const list = byFirst.get(k);
      if (list) list.push(c);
      else byFirst.set(k, [c]);
    }
    const kept = new Set<ChunkView>();
    const next: ChunkView[] = [];
    for (const w of wanted) {
      const cands = byFirst.get(w.items[0]);
      const hit = cands?.find((c) => !kept.has(c) && c.style === w.style && sameChunk(c.items, w.items));
      if (hit) {
        kept.add(hit);
        next.push(hit);
      } else next.push(this.makeChunk(w.style, w.items));
    }
    for (const c of old) if (!kept.has(c)) destroyChunk(c);
    side.chunks = next;
    side.c.removeChildren();
    for (const c of next) side.c.addChild(c.mesh);
  }

  private makeChunk(style: PathStyle, items: PathItem[]): ChunkView {
    const m = mergePathStrokes(items);
    const geometry = new MeshGeometry({ positions: m.positions, uvs: m.uvs, indices: m.indices });
    geometry.addAttribute('aColor', { buffer: m.colours, format: 'float32x4', stride: 16, offset: 0 });
    const source = this.stripFor(style);
    const shader = Shader.from({
      gl: { vertex: PATH_GL_VERTEX, fragment: PATH_GL_FRAGMENT, name: 'ww-path-stroke' },
      gpu: { vertex: { entryPoint: 'mainVert', source: PATH_WGSL }, fragment: { entryPoint: 'mainFrag', source: PATH_WGSL }, name: 'ww-path-stroke' },
      resources: { uTexture: source, uSampler: source.style },
    });
    const mesh = new Mesh({ geometry, shader }) as PathMesh;
    return { style, items, mesh, source };
  }

  /** Point a chunk at its style's real strip once it has arrived. */
  private bindStrip(c: ChunkView): void {
    const src = this.stripFor(c.style);
    if (src === c.source) return;
    c.source = src;
    c.mesh.shader!.resources.uTexture = src;
    c.mesh.shader!.resources.uSampler = src.style;
  }

  /** The style's strip on this build, or its fallback while it loads. */
  private stripFor(style: PathStyle): TextureSource {
    const have = this.strips.get(style);
    if (have) return have;
    const bmp = pathStripBitmap(style);
    if (bmp) {
      const src = new ImageSource({
        resource: bmp,
        scaleMode: 'linear',
        mipmapFilter: 'linear',
        autoGenerateMipmaps: true,
        maxAnisotropy: 4,
        addressModeU: 'repeat',
        addressModeV: 'clamp-to-edge',
        label: `ww-path-${style}`,
      });
      this.strips.set(style, src);
      this.gpuBytes += Math.round(bmp.width * bmp.height * 4 * 1.34);
      return src;
    }
    let fb = this.fallbacks.get(style);
    if (!fb) {
      const s = fallbackPathStrip(style);
      // Premultiply (white x alpha) for a BufferImageSource.
      const data = new Uint8Array(s.data.length);
      for (let i = 0; i < data.length; i += 4) {
        const a = s.data[i + 3];
        data[i] = data[i + 1] = data[i + 2] = Math.round((s.data[i] * a) / 255);
        data[i + 3] = a;
      }
      fb = new BufferImageSource({
        resource: data,
        width: s.width,
        height: s.height,
        format: 'rgba8unorm',
        alphaMode: 'premultiplied-alpha',
        scaleMode: 'linear',
        mipmapFilter: 'linear',
        autoGenerateMipmaps: true,
        addressModeU: 'repeat',
        addressModeV: 'clamp-to-edge',
        label: `ww-path-fallback-${style}`,
      });
      this.fallbacks.set(style, fb);
      this.gpuBytes += s.width * s.height * 4;
    }
    return fb;
  }
}

function hasAny(lv: LayerView, ids: ReadonlySet<string>): boolean {
  if (!ids.size) return false;
  for (const side of [lv.under, lv.over]) for (const c of side.chunks) for (const it of c.items) if (ids.has(it.id)) return true;
  return false;
}

function destroyChunk(c: ChunkView): void {
  const geometry = c.mesh.geometry;
  const shader = c.mesh.shader;
  c.mesh.destroy();
  geometry?.destroy();
  shader?.destroy();
}

function destroyLayer(lv: LayerView): void {
  for (const side of [lv.under, lv.over]) {
    for (const c of side.chunks) destroyChunk(c);
    side.chunks = [];
    side.c.destroy({ children: true });
  }
}
