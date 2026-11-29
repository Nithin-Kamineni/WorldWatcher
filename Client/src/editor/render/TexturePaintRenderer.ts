/** Texture-paint layers on the GPU (Plan/04 §3.4 step 4, the `splat` shader). EditorScene owns one
 * and calls it at four points: `build` / `teardown` with the scene, `sync` when the document's
 * structure changed, `upload` once per frame. Nothing in here is the truth - the weights are the
 * Editor's R8 slot stores, the material textures page-lifetime ImageBitmaps (materialTextures.ts) -
 * so a lost context just rebuilds.
 *
 * PER LAYER: one shared `splatUniforms` group (slot -> atlas cell, repeat x params.materialScale,
 * opacity, quality, params.target) and a Mesh per painted 512² tile. Each tile also binds the land
 * tile under it (same key: the weight stores use the document raster's tiling) so the shader can
 * clip to land / water at draw time, exactly on the drawn coastline (coastEdge.ts); `syncLand`
 * re-points them when the land changes, like ColourPaintRenderer. A tile binds up to four RGBA8 weight textures, set s packing slots
 * 4s..4s+3; a set none of whose slots has that tile binds a shared 1x1 zero texture, so a layer that
 * only paints 4 materials uploads and stores exactly what a 4-material layer would (lazy weights).
 * Each frame only the tiles a slot store marked dirty are repacked (one interleave pass over the
 * four R8 tiles, ~0.4 ms) and re-uploaded.
 *
 * MATERIAL ATLAS: every material any texture layer lists, one padded cell each, drawn on the GPU
 * (render-to-texture) - its flat colour first, the texture once its bitmap arrives - then
 * mipmapped. Rebuilt larger when a new material appears, and at half resolution while the Memory
 * Governor is at step 3. */
import { BufferImageSource, Container, Graphics, ImageSource, Mesh, RenderTexture, Shader, Texture, TilingSprite, UniformGroup, type Application, type MeshGeometry, type TextureSource } from 'pixi.js';
import type { Editor } from '../core/Editor';
import type { Layer } from '../core/document/types';
import { MATERIALS, flatRgb, getMaterial, layerMaterials, splatRasterId } from '../core/paint/materials';
import { SPLAT_TARGET_CODE, effectiveRepeat, materialScale, splatTarget } from '../core/paint/splat';
import { tileCoords } from '../../engine/maskTiles';
import { SPLAT_GL_FRAGMENT, SPLAT_GL_VERTEX, SPLAT_WGSL } from '../../engine/shaders/splat';
import { loadMaterialBitmap } from './materialTextures';

/** Edge noise amplitude and band (paint/splat.ts blendWeights). */
const EDGE = 0.55;
const BAND = 0.22;
const SET_SIZE = 4;
const MAX_SETS = 4;

interface WeightSet {
  buf: Uint8Array;
  words: Uint32Array;
  source: BufferImageSource;
}

interface TileGpu {
  mesh: Mesh<MeshGeometry, Shader>;
  shader: Shader;
  sets: Array<WeightSet | null>;
  /** The land tile bound as uLand (null = none there, the empty source is bound). */
  key: number;
  land: TextureSource | null;
}

/** What EditorScene hands `build` for the land clip (same shape as ColourPaintEnv). */
export interface TexturePaintEnv {
  /** The shared theme uniform group (TerrainLook.tileResources().lookUniforms). */
  lookUniforms: unknown;
  /** Bound where a tile has no land tile (all sea) - EditorScene's empty R8 source. */
  empty: TextureSource;
  /** The uploaded land tile at a land tile key, or null. */
  landSource: (key: number) => TextureSource | null;
}

interface LayerGpu {
  layer: Layer;
  materials: string[];
  root: Container;
  group: UniformGroup;
  tiles: Map<number, TileGpu>;
}

/** What EditorScene hands `sync`: its views (only the texture-paint ones are used). */
export interface PaintViewLike {
  layer: Layer;
  container: Container;
}

const v4 = () => ({ value: new Float32Array(4), type: 'vec4<f32>' as const });

export class TexturePaintRenderer {
  private readonly editor: Editor;
  private app: Application | null = null;
  private geometry: MeshGeometry | null = null;
  private zero: BufferImageSource | null = null;
  private env: TexturePaintEnv | null = null;
  private readonly layers = new Map<string, LayerGpu>();
  private readonly atlas = new MaterialAtlas();
  private quality = 1;
  private weightBytes = 0;
  /** Bumped when the atlas or a material texture changes (tests). */
  get atlasVersion(): number {
    return this.atlas.version;
  }

  constructor(editor: Editor) {
    this.editor = editor;
  }

  // ---------------------------------------------------------------------------- lifetime

  build(app: Application, geometry: MeshGeometry, env: TexturePaintEnv): void {
    this.app = app;
    this.geometry = geometry;
    this.env = env;
    this.layers.clear();
    this.weightBytes = 0;
    this.zero = new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1, format: 'rgba8unorm', scaleMode: 'nearest', alphaMode: 'no-premultiply-alpha' });
    this.atlas.build(app, () => this.onAtlasChanged());
  }

  teardown(): void {
    for (const l of this.layers.values()) this.dropLayer(l);
    this.layers.clear();
    this.atlas.teardown();
    this.zero = null;
    this.env = null;
    this.app = null;
    this.geometry = null;
    this.weightBytes = 0;
  }

  /** Resolves once every material texture asked for so far is drawn into the atlas (export). */
  settled(): Promise<void> {
    return this.atlas.settled();
  }

  /** Every material texture the layers want is on the GPU. */
  get texturesReady(): boolean {
    return this.atlas.ready;
  }

  gpuBytes(): number {
    return this.weightBytes + this.atlas.bytes;
  }

  /** Memory Governor: quality 0 drops the per-cell cross-fade; step 3 halves the atlas. */
  setQuality(quality: number, step: number): void {
    if (quality !== this.quality) {
      this.quality = quality;
      for (const l of this.layers.values()) this.writeUniforms(l);
    }
    this.atlas.setLowRes(step >= 3);
  }

  // ---------------------------------------------------------------------------- structure

  /** Called when the document changed: add / update / drop texture layers. Cheap when the layer
   * objects are the same. */
  sync(views: ReadonlyMap<string, PaintViewLike>): void {
    if (!this.app) return;
    const mode = this.editor.doc.mode;
    const wanted = new Set<string>();
    const materials = new Set<string>();
    for (const [id, view] of views) {
      if (view.layer.kind !== 'texturePaint') continue;
      wanted.add(id);
      for (const m of layerMaterials(view.layer, mode)) materials.add(m);
    }
    for (const [id, l] of this.layers) {
      if (wanted.has(id) && views.get(id)!.container === l.root.parent) continue;
      this.dropLayer(l);
      this.layers.delete(id);
    }
    this.atlas.ensure(materials);
    for (const id of wanted) {
      const view = views.get(id)!;
      let l = this.layers.get(id);
      if (!l) {
        l = { layer: view.layer, materials: [], root: new Container(), group: this.makeGroup(), tiles: new Map() };
        view.container.addChild(l.root);
        this.layers.set(id, l);
        l.materials = layerMaterials(view.layer, mode);
        this.writeUniforms(l);
        // A layer that (re)appears needs every slot's tiles uploaded.
        for (let s = 0; s < 16; s++) this.editor.raster.get(splatRasterId(id, s))?.markAllDirty();
      } else if (l.layer !== view.layer) {
        l.layer = view.layer;
        l.materials = layerMaterials(view.layer, mode);
        this.writeUniforms(l);
      }
    }
  }

  private makeGroup(): UniformGroup {
    return new UniformGroup({
      uSlots0: v4(),
      uSlots1: v4(),
      uSlots2: v4(),
      uSlots3: v4(),
      uRepeat0: v4(),
      uRepeat1: v4(),
      uRepeat2: v4(),
      uRepeat3: v4(),
      uAtlas: v4(),
      uAtlasSize: v4(),
      uSplatParams: v4(),
      uSplatInfo: v4(),
    });
  }

  private writeUniforms(l: LayerGpu): void {
    const u = l.group.uniforms as Record<string, Float32Array>;
    const doc = this.editor.doc;
    const scale = materialScale(l.layer, doc);
    for (let s = 0; s < 16; s++) {
      const id = l.materials[s];
      const def = id ? getMaterial(id) : undefined;
      u[`uSlots${s >> 2}`][s & 3] = id ? this.atlas.cellOf(id) : -1;
      u[`uRepeat${s >> 2}`][s & 3] = effectiveRepeat(def?.repeatPx ?? 1024, scale);
    }
    const a = this.atlas;
    u.uAtlas.set([a.cols, a.rows, a.cellPx, a.pad]);
    u.uAtlasSize.set([a.width, a.height, a.content, a.maxLod]);
    u.uSplatParams.set([l.layer.opacity, EDGE, BAND, this.quality]);
    u.uSplatInfo.set([l.materials.length, SPLAT_TARGET_CODE[splatTarget(l.layer, doc)], 0, 0]);
    l.group.update();
  }

  private onAtlasChanged(): void {
    const src = this.atlas.source;
    for (const l of this.layers.values()) {
      this.writeUniforms(l);
      if (!src) continue;
      for (const t of l.tiles.values()) {
        t.shader.resources.uAtlasTex = src;
        t.shader.resources.uAtlasTexSampler = src.style;
      }
    }
  }

  private dropLayer(l: LayerGpu): void {
    for (const t of l.tiles.values()) this.dropTile(t);
    l.tiles.clear();
    if (!l.root.destroyed) l.root.destroy({ children: true });
  }

  private dropTile(t: TileGpu): void {
    for (const s of t.sets) {
      if (!s) continue;
      s.source.destroy();
      this.weightBytes -= s.buf.length;
    }
    t.sets.fill(null);
    if (!t.mesh.destroyed) t.mesh.destroy();
  }

  // ---------------------------------------------------------------------------- per frame

  /** Re-point tiles whose land tile was (re)uploaded or removed. One compare per tile; call after
   * the land uploads. */
  syncLand(): void {
    const env = this.env;
    if (!env) return;
    for (const l of this.layers.values())
      for (const t of l.tiles.values()) {
        const src = env.landSource(t.key);
        if (src === t.land) continue;
        t.land = src;
        const use = src ?? env.empty;
        t.shader.resources.uLand = use;
        t.shader.resources.uLandSampler = use.style;
      }
  }

  /** Repack and upload the weight tiles any slot store marked dirty since the last frame. */
  upload(): void {
    if (!this.app) return;
    for (const [id, l] of this.layers) {
      let dirty: Map<number, number> | null = null;
      const n = Math.min(16, l.materials.length);
      for (let s = 0; s < n; s++) {
        const store = this.editor.raster.get(splatRasterId(id, s));
        if (!store || !store.hasDirty('render')) continue;
        for (const key of store.drain('render')) {
          dirty ??= new Map();
          dirty.set(key, (dirty.get(key) ?? 0) | (1 << (s >> 2)));
        }
      }
      if (dirty) for (const [key, sets] of dirty) this.uploadTile(id, l, key, sets);
    }
  }

  private uploadTile(id: string, l: LayerGpu, key: number, setMask: number): void {
    const n = Math.min(16, l.materials.length);
    const tiles: Array<Uint8Array | undefined> = [];
    let any = false;
    for (let s = 0; s < n; s++) {
      const t = this.editor.raster.get(splatRasterId(id, s))?.getTileByKey(key);
      tiles.push(t);
      if (t) any = true;
    }
    let t = l.tiles.get(key);
    if (!any) {
      if (t) {
        this.dropTile(t);
        l.tiles.delete(key);
      }
      return;
    }
    if (!t) {
      t = this.makeTile(l, key);
      setMask = (1 << MAX_SETS) - 1;
    }
    for (let set = 0; set < MAX_SETS; set++) if (setMask & (1 << set)) this.packSet(t, set, tiles);
  }

  private makeTile(l: LayerGpu, key: number): TileGpu {
    const [tx, ty] = tileCoords(key);
    const store = this.editor.rasterFor(l.layer.id);
    const tws = store.tileWorldSize;
    const zero = this.zero!;
    const env = this.env!;
    const atlas = this.atlas.source ?? zero;
    const land = env.landSource(key);
    const landUse = land ?? env.empty;
    const shader = Shader.from({
      gl: { vertex: SPLAT_GL_VERTEX, fragment: SPLAT_GL_FRAGMENT, name: 'ww-splat' },
      gpu: { vertex: { entryPoint: 'mainVert', source: SPLAT_WGSL }, fragment: { entryPoint: 'mainFrag', source: SPLAT_WGSL }, name: 'ww-splat' },
      resources: {
        uW0: zero,
        uW0Sampler: zero.style,
        uW1: zero,
        uW1Sampler: zero.style,
        uW2: zero,
        uW2Sampler: zero.style,
        uW3: zero,
        uW3Sampler: zero.style,
        uAtlasTex: atlas,
        uAtlasTexSampler: atlas.style,
        splatUniforms: l.group,
        tileUniforms: { uTileOrigin: { value: new Float32Array([tx * tws, ty * tws, 0, 0]), type: 'vec4<f32>' } },
        uLand: landUse,
        uLandSampler: landUse.style,
        lookUniforms: env.lookUniforms,
      },
    });
    const mesh = new Mesh({ geometry: this.geometry!, shader });
    mesh.position.set(tx * tws, ty * tws);
    l.root.addChild(mesh);
    const t: TileGpu = { mesh, shader, sets: [null, null, null, null], key, land };
    l.tiles.set(key, t);
    return t;
  }

  /** Interleave slots 4s..4s+3 of one tile into RGBA8 and upload (dirty tiles only). */
  private packSet(t: TileGpu, set: number, tiles: Array<Uint8Array | undefined>): void {
    const a = tiles[set * SET_SIZE];
    const b = tiles[set * SET_SIZE + 1];
    const c = tiles[set * SET_SIZE + 2];
    const d = tiles[set * SET_SIZE + 3];
    const slot = `uW${set}`;
    let ws = t.sets[set];
    if (!a && !b && !c && !d) {
      if (ws) {
        ws.source.destroy();
        this.weightBytes -= ws.buf.length;
        t.sets[set] = null;
        t.shader.resources[slot] = this.zero!;
        t.shader.resources[`${slot}Sampler`] = this.zero!.style;
      }
      return;
    }
    const len = (a ?? b ?? c ?? d)!.length;
    if (!ws) {
      const buf = new Uint8Array(len * 4);
      const source = new BufferImageSource({ resource: buf, width: 512, height: len / 512, format: 'rgba8unorm', scaleMode: 'linear', addressMode: 'clamp-to-edge', alphaMode: 'no-premultiply-alpha' });
      ws = { buf, words: new Uint32Array(buf.buffer), source };
      t.sets[set] = ws;
      this.weightBytes += buf.length;
      try {
        t.shader.resources[slot] = source;
        t.shader.resources[`${slot}Sampler`] = source.style;
      } catch {
        /* the governor sees the allocation failure through gpuBytes */
      }
    }
    interleave(ws.words, a, b, c, d, len);
    ws.source.update();
  }
}

/** Little-endian RGBA8 words from four R8 planes (missing = 0). */
export function interleave(out: Uint32Array, a: Uint8Array | undefined, b: Uint8Array | undefined, c: Uint8Array | undefined, d: Uint8Array | undefined, len: number): void {
  if (a && !b && !c && !d) {
    for (let i = 0; i < len; i++) out[i] = a[i];
    return;
  }
  if (a && b && !c && !d) {
    for (let i = 0; i < len; i++) out[i] = a[i] | (b[i] << 8);
    return;
  }
  for (let i = 0; i < len; i++) out[i] = (a ? a[i] : 0) | ((b ? b[i] : 0) << 8) | ((c ? c[i] : 0) << 16) | ((d ? d[i] : 0) << 24);
}

// ------------------------------------------------------------------------------ atlas

/** The material atlas: one padded, mipmapped cell per material (render-to-texture). */
class MaterialAtlas {
  ids: string[] = [];
  cols = 1;
  rows = 1;
  content = 1024;
  pad = 32;
  cellPx = 1088;
  width = 1;
  height = 1;
  maxLod = 5;
  bytes = 0;
  version = 0;
  private lowRes = false;
  private rt: RenderTexture | null = null;
  private app: Application | null = null;
  private onChange: () => void = () => undefined;
  private drawn = new Set<string>();
  private loading = new Set<Promise<void>>();
  private maxTex = 8192;

  get source() {
    return this.rt?.source ?? null;
  }

  get ready(): boolean {
    return this.ids.every((id) => this.drawn.has(id));
  }

  build(app: Application, onChange: () => void): void {
    this.app = app;
    this.onChange = onChange;
    this.maxTex = maxTextureSize(app);
    const keep = this.ids;
    this.ids = [];
    this.rt = null;
    this.bytes = 0;
    this.drawn.clear();
    if (keep.length) this.ensure(new Set(keep));
  }

  teardown(): void {
    this.rt?.destroy(true);
    this.rt = null;
    this.bytes = 0;
    this.app = null;
    this.drawn.clear();
  }

  async settled(): Promise<void> {
    while (this.loading.size) await Promise.all([...this.loading]);
  }

  cellOf(id: string): number {
    return this.ids.indexOf(id);
  }

  setLowRes(low: boolean): void {
    if (low === this.lowRes) return;
    this.lowRes = low;
    if (this.app && this.ids.length) this.rebuild(this.ids);
  }

  /** Make sure every material in `want` has a cell; grows (rebuilds) the atlas when one is new. */
  ensure(want: Set<string>): void {
    if (!this.app) return;
    const missing = [...want].some((id) => !this.ids.includes(id));
    if (!missing && this.rt) return;
    const all = new Set([...this.ids, ...want]);
    // Library order, so the same set always packs the same way.
    const ordered = MATERIALS.map((m) => m.id).filter((id) => all.has(id));
    for (const id of all) if (!ordered.includes(id)) ordered.push(id);
    this.rebuild(ordered.length ? ordered : ['grass']);
  }

  private rebuild(ids: string[]): void {
    const app = this.app!;
    this.ids = ids;
    this.cols = Math.min(4, ids.length);
    this.rows = Math.ceil(ids.length / this.cols);
    let content = this.lowRes ? 512 : 1024;
    while (content > 128 && Math.max(this.cols, this.rows) * (content + content / 16) > this.maxTex) content /= 2;
    this.content = content;
    this.pad = content / 32;
    this.cellPx = content + 2 * this.pad;
    this.maxLod = 5; // pad / 2^5 = 1 texel at the last level the shader will use
    this.width = this.cols * this.cellPx;
    this.height = this.rows * this.cellPx;
    this.rt?.destroy(true);
    this.rt = RenderTexture.create({
      width: this.width,
      height: this.height,
      format: 'rgba8unorm',
      autoGenerateMipmaps: true,
      scaleMode: 'linear',
      mipmapFilter: 'linear',
      addressMode: 'clamp-to-edge',
      maxAnisotropy: 4,
      label: 'ww-material-atlas',
    });
    this.bytes = Math.round(this.width * this.height * 4 * 1.34);
    this.drawn.clear();
    // Flat colours first (so nothing ever samples garbage), then each texture as it arrives.
    const flat = new Graphics();
    ids.forEach((id, i) => {
      const [x, y] = this.cellOrigin(i);
      const [r, g, b] = flatRgb(getMaterial(id)?.flat ?? '#808080');
      flat.rect(x, y, this.cellPx, this.cellPx).fill({ color: (r << 16) | (g << 8) | b });
    });
    const root = new Container();
    root.addChild(flat);
    app.renderer.render({ container: root, target: this.rt, clear: true, clearColor: [0, 0, 0, 0] });
    root.destroy({ children: true });
    this.rt.source.updateMipmaps();
    this.version++;
    this.onChange();
    for (const id of ids) this.load(id);
  }

  private cellOrigin(i: number): [number, number] {
    return [(i % this.cols) * this.cellPx, Math.floor(i / this.cols) * this.cellPx];
  }

  private load(id: string): void {
    const app = this.app;
    const rt = this.rt;
    const job = loadMaterialBitmap(id).then((bitmap) => {
      if (!bitmap || this.app !== app || this.rt !== rt || !rt) return;
      const i = this.ids.indexOf(id);
      if (i < 0) return;
      this.drawCell(i, bitmap);
      this.drawn.add(id);
      this.version++;
    });
    this.loading.add(job);
    void job.finally(() => this.loading.delete(job));
  }

  /** Tile the bitmap into cell i, wrap padding included, then refresh the mip chain. */
  private drawCell(i: number, bitmap: ImageBitmap): void {
    const app = this.app!;
    const rt = this.rt!;
    const [x, y] = this.cellOrigin(i);
    const source = new ImageSource({ resource: bitmap, addressMode: 'repeat', scaleMode: 'linear', mipmapFilter: 'linear', autoGenerateMipmaps: true, alphaMode: 'no-premultiply-alpha' });
    const texture = new Texture({ source });
    const sprite = new TilingSprite({ texture, width: this.cellPx, height: this.cellPx });
    sprite.tileScale.set(this.content / bitmap.width, this.content / bitmap.height);
    // The texture's origin sits at the content's top-left; the pad shows its wrap-around.
    sprite.tilePosition.set(this.pad, this.pad);
    sprite.position.set(x, y);
    const root = new Container();
    root.addChild(sprite);
    app.renderer.render({ container: root, target: rt, clear: false });
    root.destroy({ children: true });
    texture.destroy(false);
    source.destroy();
    rt.source.updateMipmaps();
  }
}

function maxTextureSize(app: Application): number {
  try {
    const r = app.renderer as unknown as { gpu?: { device?: GPUDevice }; gl?: WebGL2RenderingContext };
    const n = r.gpu?.device?.limits.maxTextureDimension2D ?? r.gl?.getParameter(r.gl.MAX_TEXTURE_SIZE);
    return typeof n === 'number' && n > 0 ? n : 8192;
  } catch {
    return 8192;
  }
}
