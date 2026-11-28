/** Draws an Editor on the shared engine (Plan/04 §3.4, compositing steps 1-5 for Phase 1):
 * background -> land + coast (atlas) -> paint layers in document order -> grid overlay ->
 * brush cursor. Everything is rebuilt from the Editor's CPU state on a context loss (S4).
 *
 * Per frame it only: copies the camera onto the world render group, compares `editor.doc` by
 * identity to resync layer structure, uploads tiles drained from each layer's 'render' channel,
 * and feeds the governor and frame recorder. React never runs in here (S1).
 *
 * The land's distance field (coast rings/glow) is computed by the distance-field worker, whose
 * lifetime is the scene's, not one Application's - a rebuild re-uploads the CPU field copy. */
import { BufferImageSource, Container, Graphics, Matrix, Mesh, MeshGeometry, RenderTexture, Shader, UPDATE_PRIORITY, type Application } from 'pixi.js';
import { transfer, wrap, type Remote } from 'comlink';
import { MemoryGovernor, readHeap, type GovernorChange } from '../../engine/MemoryGovernor';
import { FrameRecorder } from '../../engine/frameStats';
import { tileCoords, type SparseMaskTiles } from '../../engine/maskTiles';
import { COAST_GL_FRAGMENT, COAST_GL_VERTEX, COAST_WGSL } from '../../engine/shaders/coast';
import { TINT_GL_FRAGMENT, TINT_GL_VERTEX, TINT_WGSL, hexToRgb } from '../../engine/shaders/tint';
import type { DistanceFieldWorkerApi } from '../../engine/distanceField.worker';
import type { Editor } from '../core/Editor';
import { allLayers } from '../core/document/createDocument';
import type { Layer, MapProjectDoc } from '../core/document/types';

const FIELD_THROTTLE_MS = 300;
/** World px per distance-field texel (1:4, Plan/04 §4.1). */
const FIELD_WORLD_PER_TEXEL = 4;

interface TileMesh {
  mesh: Mesh<MeshGeometry, Shader>;
  shader: Shader;
  source: BufferImageSource | null;
}

interface LayerView {
  layer: Layer;
  container: Container;
  tiles: Map<number, TileMesh>;
}

export class EditorScene {
  readonly editor: Editor;
  readonly governor = new MemoryGovernor();
  readonly recorder = new FrameRecorder(2048);
  gpuBudget: number;
  framesRendered = 0;

  private app: Application | null = null;
  private world: Container | null = null;
  private background: Graphics | null = null;
  private layersRoot: Container | null = null;
  private grid: Graphics | null = null;
  private cursor: Graphics | null = null;
  private views = new Map<string, LayerView>();
  private geometry: MeshGeometry | null = null;
  private emptySource: BufferImageSource | null = null;
  private fieldSource: BufferImageSource | null = null;
  private lastDoc: MapProjectDoc | null = null;
  private lastCameraVersion = -1;
  private quality = 1;
  private frameStart = 0;
  private lastFrameAt = 0;
  private gpuTileBytes = 0;
  interacting = () => false;

  // distance field (CPU copy survives rebuilds)
  readonly fieldWidth: number;
  readonly fieldHeight: number;
  readonly field: Uint8Array;
  private worker: Worker | null = null;
  private fieldApi: Remote<DistanceFieldWorkerApi> | null = null;
  private fieldBusy = false;
  private fieldPending = false;
  private lastFieldAt = 0;
  private fieldIdle: Promise<void> = Promise.resolve();
  fieldMs = 0;

  constructor(editor: Editor, gpuBudget: number) {
    this.editor = editor;
    this.gpuBudget = gpuBudget;
    const land = editor.doc.mode === 'atlas' ? editor.rasterFor('land') : null;
    this.fieldWidth = land ? (land.tilesX * land.tileSize) / 2 : 1;
    this.fieldHeight = land ? (land.tilesY * land.tileSize) / 2 : 1;
    this.field = new Uint8Array(this.fieldWidth * this.fieldHeight).fill(255);
    if (land) {
      this.worker = new Worker(new URL('../../engine/distanceField.worker.ts', import.meta.url), { type: 'module' });
      this.fieldApi = wrap<DistanceFieldWorkerApi>(this.worker);
      // Everything already painted needs a field before the first coast is drawn.
      land.requeue('field', [...land.keys()]);
      this.requestField(true);
    }
  }

  // ---------------------------------------------------------------------------- build

  build(app: Application): void {
    this.app = app;
    this.views.clear();
    this.lastDoc = null;
    this.lastCameraVersion = -1;
    this.gpuTileBytes = 0;
    const doc = this.editor.doc;

    this.world = new Container({ isRenderGroup: true });
    app.stage.addChild(this.world);
    this.background = new Graphics();
    this.world.addChild(this.background);
    this.layersRoot = new Container();
    this.world.addChild(this.layersRoot);
    this.grid = new Graphics();
    this.world.addChild(this.grid);
    this.cursor = new Graphics();
    app.stage.addChild(this.cursor);

    const tws = this.editor.rasterFor(allLayers(doc).find((l) => l.kind !== 'land')?.id ?? 'land').tileWorldSize;
    this.geometry = new MeshGeometry({
      positions: new Float32Array([0, 0, tws, 0, tws, tws, 0, tws]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    this.emptySource = new BufferImageSource({ resource: new Uint8Array(4), width: 2, height: 2, format: 'r8unorm', scaleMode: 'linear' });
    this.fieldSource = new BufferImageSource({
      resource: this.field,
      width: this.fieldWidth,
      height: this.fieldHeight,
      format: 'r8unorm',
      scaleMode: 'linear',
      addressMode: 'clamp-to-edge',
    });

    // After a loss the GPU has nothing: every tile goes up again.
    for (const store of this.editor.raster.values()) store.markAllDirty();
    this.syncStructure();
    app.ticker.add(this.onFrameStart, this, UPDATE_PRIORITY.HIGH);
    app.ticker.add(this.onFrameEnd, this, UPDATE_PRIORITY.UTILITY);
  }

  teardown(app: Application): void {
    app.ticker.remove(this.onFrameStart, this);
    app.ticker.remove(this.onFrameEnd, this);
    this.app = null;
    this.world = null;
    this.cursor = null;
    this.views.clear();
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.fieldApi = null;
  }

  get viewSize(): { width: number; height: number } {
    return { width: this.app?.screen.width ?? 0, height: this.app?.screen.height ?? 0 };
  }

  // ---------------------------------------------------------------------------- structure

  /** Rebuild layer containers when the document's structure changed. Cheap when nothing did. */
  private syncStructure(): void {
    const doc = this.editor.doc;
    if (doc === this.lastDoc || !this.layersRoot || !this.background || !this.grid) return;
    const prev = this.lastDoc;
    this.lastDoc = doc;

    if (!prev || prev.background !== doc.background || prev.canvas !== doc.canvas) {
      this.background.clear();
      this.background.rect(0, 0, doc.canvas.width, doc.canvas.height).fill(doc.background.colour);
      this.drawGrid(doc);
    }

    const layers = allLayers(doc).filter((l) => l.kind === 'land' || l.kind === 'colourPaint' || l.kind === 'texturePaint');
    const wanted = new Set(layers.map((l) => l.id));
    for (const [id, view] of this.views) {
      if (wanted.has(id)) continue;
      view.container.destroy({ children: true });
      for (const t of view.tiles.values()) this.releaseTile(t);
      this.views.delete(id);
    }
    layers.forEach((layer, index) => {
      let view = this.views.get(layer.id);
      const isNew = !view;
      if (!view) {
        view = { layer, container: new Container(), tiles: new Map() };
        this.views.set(layer.id, view);
        this.layersRoot!.addChild(view.container);
        if (layer.kind === 'land') this.buildLandTiles(view);
        // A layer that (re)appears needs all its tiles uploaded.
        this.editor.rasterFor(layer.id).markAllDirty();
      }
      if (isNew || view.layer !== layer) this.applyLayerProps(view, layer);
      view.layer = layer;
      this.layersRoot!.setChildIndex(view.container, index);
    });
  }

  private applyLayerProps(view: LayerView, layer: Layer): void {
    view.container.visible = layer.visible;
    // Paint opacity goes through the tint uniform (one pass, no container alpha buffer).
    if (layer.kind !== 'land') {
      const [r, g, b] = hexToRgb(layer.params.colour);
      for (const t of view.tiles.values()) setTint(t.shader, r, g, b, layer.opacity);
    }
  }

  private drawGrid(doc: MapProjectDoc): void {
    const g = this.grid!;
    g.clear();
    const grid = doc.canvas.grid;
    if (grid.kind !== 'square' || !grid.visible || grid.pxPerSquare < 4) return;
    const { width, height } = doc.canvas;
    for (let x = 0; x <= width + 0.5; x += grid.pxPerSquare) g.moveTo(x, 0).lineTo(x, height);
    for (let y = 0; y <= height + 0.5; y += grid.pxPerSquare) g.moveTo(0, y).lineTo(width, y);
    g.stroke({ width: Math.max(1, grid.pxPerSquare / 70), color: grid.colour, alpha: grid.opacity, pixelLine: false });
  }

  /** Land is drawn on EVERY tile (the coast shader paints the sea too). */
  private buildLandTiles(view: LayerView): void {
    const land = this.editor.rasterFor('land');
    const tws = land.tileWorldSize;
    const doc = this.editor.doc;
    for (let ty = 0; ty < land.tilesY; ty++) {
      for (let tx = 0; tx < land.tilesX; tx++) {
        const shader = Shader.from({
          gl: { vertex: COAST_GL_VERTEX, fragment: COAST_GL_FRAGMENT, name: 'ww-coast' },
          gpu: { vertex: { entryPoint: 'mainVert', source: COAST_WGSL }, fragment: { entryPoint: 'mainFrag', source: COAST_WGSL }, name: 'ww-coast' },
          resources: {
            uLand: this.emptySource!,
            uLandSampler: this.emptySource!.style,
            uPaint: this.emptySource!,
            uPaintSampler: this.emptySource!.style,
            uField: this.fieldSource!,
            uFieldSampler: this.fieldSource!.style,
            coastUniforms: {
              // The field texture covers whole tiles, which can overhang the canvas edge.
              uWorldSize: { value: new Float32Array([this.fieldWidth * FIELD_WORLD_PER_TEXEL, this.fieldHeight * FIELD_WORLD_PER_TEXEL]), type: 'vec2<f32>' },
              uTileOrigin: { value: new Float32Array([tx * tws, ty * tws]), type: 'vec2<f32>' },
              uQuality: { value: this.quality, type: 'f32' },
            },
          },
        });
        const mesh = new Mesh({ geometry: this.geometry!, shader });
        mesh.position.set(tx * tws, ty * tws);
        view.container.addChild(mesh);
        view.tiles.set(ty * 65536 + tx, { mesh, shader, source: null });
      }
    }
    // Edge tiles overhang a canvas that isn't a whole number of tiles: clip to the canvas.
    if (land.tilesX * tws > doc.canvas.width || land.tilesY * tws > doc.canvas.height) {
      const mask = new Graphics().rect(0, 0, doc.canvas.width, doc.canvas.height).fill(0xffffff);
      view.container.addChild(mask);
      view.container.mask = mask;
    }
  }

  private makePaintTile(view: LayerView, key: number): TileMesh {
    const [tx, ty] = tileCoords(key);
    const store = this.editor.rasterFor(view.layer.id);
    const tws = store.tileWorldSize;
    const [r, g, b] = hexToRgb(view.layer.params.colour);
    const shader = Shader.from({
      gl: { vertex: TINT_GL_VERTEX, fragment: TINT_GL_FRAGMENT, name: 'ww-tint' },
      gpu: { vertex: { entryPoint: 'mainVert', source: TINT_WGSL }, fragment: { entryPoint: 'mainFrag', source: TINT_WGSL }, name: 'ww-tint' },
      resources: {
        uMask: this.emptySource!,
        uMaskSampler: this.emptySource!.style,
        tintUniforms: {
          uTint: { value: new Float32Array([r, g, b, view.layer.opacity]), type: 'vec4<f32>' },
          uTileOrigin: { value: new Float32Array([tx * tws, ty * tws]), type: 'vec2<f32>' },
        },
      },
    });
    const mesh = new Mesh({ geometry: this.geometry!, shader });
    mesh.position.set(tx * tws, ty * tws);
    view.container.addChild(mesh);
    const t = { mesh, shader, source: null };
    view.tiles.set(key, t);
    return t;
  }

  private releaseTile(t: TileMesh): void {
    if (t.source) {
      this.gpuTileBytes -= 512 * 512;
      t.source.destroy();
      t.source = null;
    }
  }

  // ---------------------------------------------------------------------------- frame

  private onFrameStart(): void {
    this.frameStart = performance.now();
    this.syncStructure();
    this.applyCamera();
    this.uploadDirty();
  }

  private onFrameEnd(): void {
    const now = performance.now();
    const interval = this.lastFrameAt ? now - this.lastFrameAt : 16.7;
    this.lastFrameAt = now;
    this.framesRendered++;
    this.recorder.push(interval, now - this.frameStart);
    const heap = readHeap();
    this.governor.sample({
      now,
      gpuBytes: this.gpuBytes(),
      gpuBudget: this.gpuBudget,
      frameMs: interval,
      interacting: this.interacting(),
      heapUsed: heap?.used ?? null,
      heapLimit: heap?.limit ?? null,
    });
  }

  private applyCamera(): void {
    const cam = this.editor.camera;
    if (!this.world || cam.version === this.lastCameraVersion) return;
    this.lastCameraVersion = cam.version;
    this.world.position.set(cam.x, cam.y);
    this.world.scale.set(cam.zoom);
  }

  /** Upload what changed since the last frame - and only that. */
  uploadDirty(): void {
    if (!this.app) return;
    for (const view of this.views.values()) {
      const store = this.editor.rasterFor(view.layer.id);
      const keys = store.drain('render');
      if (!keys.length) continue;
      for (const key of keys) this.uploadTile(view, store, key);
    }
    const land = this.editor.raster.get('land');
    if (land && land.hasDirty('field')) this.requestField();
  }

  private uploadTile(view: LayerView, store: SparseMaskTiles, key: number): void {
    const data = store.getTileByKey(key);
    let t = view.tiles.get(key);
    if (!data) {
      // Tile removed (erased away by undo, layer cleared).
      if (t) {
        const slot = view.layer.kind === 'land' ? 'uLand' : 'uMask';
        t.shader.resources[slot] = this.emptySource!;
        this.releaseTile(t);
        if (view.layer.kind !== 'land') {
          t.mesh.destroy();
          view.tiles.delete(key);
        }
      }
      return;
    }
    if (!t) {
      if (view.layer.kind === 'land') return; // outside the canvas
      t = this.makePaintTile(view, key);
    }
    if (t.source && t.source.resource !== data) {
      // The store replaced the array (undo/load): point at the new one.
      this.releaseTile(t);
    }
    if (!t.source) {
      t.source = new BufferImageSource({ resource: data, width: 512, height: 512, format: 'r8unorm', scaleMode: 'linear', addressMode: 'clamp-to-edge' });
      this.gpuTileBytes += 512 * 512;
      const slot = view.layer.kind === 'land' ? 'uLand' : 'uMask';
      try {
        t.shader.resources[slot] = t.source;
        t.shader.resources[`${slot}Sampler`] = t.source.style;
      } catch {
        this.governor.reportAllocationFailure(performance.now());
      }
    } else t.source.update();
  }

  gpuBytes(): number {
    return this.gpuTileBytes + this.field.length;
  }

  onGovernorChange(change: GovernorChange): void {
    const quality = change.step === 2 || change.step === 3 ? 0 : 1;
    if (quality === this.quality) return;
    this.quality = quality;
    const land = this.views.get('land');
    if (land) for (const t of land.tiles.values()) (t.shader.resources.coastUniforms as { uniforms: { uQuality: number } }).uniforms.uQuality = quality;
  }

  // ---------------------------------------------------------------------------- field

  private requestField(force = false): void {
    if (!this.fieldApi) return;
    if (!force && performance.now() - this.lastFieldAt < FIELD_THROTTLE_MS) return;
    if (this.fieldBusy) {
      this.fieldPending = true;
      return;
    }
    this.fieldIdle = this.runField();
  }

  private async runField(): Promise<void> {
    const api = this.fieldApi;
    if (!api) return;
    this.fieldBusy = true;
    this.fieldPending = false;
    this.lastFieldAt = performance.now();
    const land = this.editor.rasterFor('land');
    const entries: Array<[number, Uint8Array | null]> = land.drain('field').map((k) => [k, land.getTileByKey(k)?.slice() ?? null]);
    try {
      if (entries.length) await api.putTiles(transfer(entries, entries.flatMap(([, d]) => (d ? [d.buffer as ArrayBuffer] : []))));
      const r = await api.compute(land.tilesX, land.tilesY, land.tileSize, 2, FIELD_WORLD_PER_TEXEL);
      this.fieldMs = r.ms;
      if (r.rows) {
        const [first, end] = r.rows;
        this.field.set(r.field, first * r.width);
        this.fieldSource?.update(first * r.width, end * r.width);
      }
    } catch {
      /* worker gone */
    } finally {
      this.fieldBusy = false;
      if (this.fieldPending || land.hasDirty('field')) this.fieldIdle = this.runField();
    }
  }

  /** Resolves once the coast field reflects every land edit so far (export waits on it). */
  async fieldSettled(): Promise<void> {
    for (let i = 0; i < 20; i++) {
      await this.fieldIdle;
      const land = this.editor.raster.get('land');
      if (!this.fieldBusy && !(land && land.hasDirty('field'))) return;
      if (land && land.hasDirty('field') && !this.fieldBusy) this.fieldIdle = this.runField();
    }
  }

  // ---------------------------------------------------------------------------- cursor & export

  drawCursor(p: { x: number; y: number } | null, worldRadius: number): void {
    const g = this.cursor;
    if (!g) return;
    g.clear();
    if (!p) return;
    const r = Math.max(1, worldRadius * this.editor.camera.zoom);
    g.circle(p.x, p.y, r).stroke({ width: 1.5, color: 0xffffff, alpha: 0.95 });
    g.circle(p.x, p.y, r + 1.5).stroke({ width: 1, color: 0x000000, alpha: 0.55 });
  }

  /** Render one region of the map at 1:1 and read it back (export, Plan/04 §4.4). The on-screen
   * camera is untouched: the world renders through an explicit transform into a texture. */
  renderRegion(x: number, y: number, w: number, h: number): Uint8Array {
    const app = this.app;
    const world = this.world;
    if (!app || !world) throw new Error('Graphics are restarting - try the export again in a moment.');
    this.uploadDirty();
    const rt = RenderTexture.create({ width: w, height: h, resolution: 1 });
    const savedPos = { x: world.position.x, y: world.position.y };
    const savedScale = world.scale.x;
    try {
      world.position.set(-x, -y);
      world.scale.set(1);
      app.renderer.render({ container: world, target: rt, clear: true, transform: new Matrix() });
      const { pixels } = app.renderer.extract.pixels(rt);
      return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
    } finally {
      world.position.set(savedPos.x, savedPos.y);
      world.scale.set(savedScale);
      this.lastCameraVersion = -1;
      rt.destroy(true);
    }
  }
}

function setTint(shader: Shader, r: number, g: number, b: number, a: number): void {
  const group = shader.resources.tintUniforms as { uniforms: { uTint: Float32Array } };
  group.uniforms.uTint[0] = r;
  group.uniforms.uTint[1] = g;
  group.uniforms.uTint[2] = b;
  group.uniforms.uTint[3] = a;
  (group as unknown as { update(): void }).update();
}
