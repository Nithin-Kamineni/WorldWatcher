/** The Phase 0 engine spike scene (Plan/07 "Phase 0"): an 8192² world with sparse 512² mask
 * tiles, a land brush + coast shader, up to 50k sprites, and pan/zoom 3-800%, on WebGPU or
 * WebGL2. Its job is to MEASURE, so it carries its own instrumentation (frame recorder, dab
 * latency, GPU byte accounting) and a Memory Governor.
 *
 * Shape that later phases keep:
 *   - React never sees a pointer move (S1). Input lands here, mutates the CPU document and marks
 *     tiles dirty; the next frame uploads dirty tiles only.
 *   - Everything is rebuilt from `SpikeDocument` after a context loss (S4) - see PixiHost.
 *   - The world is ONE render group, so a pan/zoom is a single transform on the GPU and costs
 *     the CPU nothing per sprite.
 *   - The distance field is computed in a worker (S2). */
import {
  BufferImageSource,
  CanvasSource,
  Container,
  Graphics,
  Mesh,
  MeshGeometry,
  Particle,
  ParticleContainer,
  Rectangle,
  Shader,
  Sprite,
  Texture,
  UPDATE_PRIORITY,
  type Application,
} from 'pixi.js';
import { wrap, transfer, type Remote } from 'comlink';
import { MemoryGovernor, readHeap, type GovernorChange } from '../../engine/MemoryGovernor';
import { FrameRecorder, type FrameSummary } from '../../engine/frameStats';
import { StrokeSampler, tileCoords, tileKey, type DabMode, type SparseMaskTiles } from '../../engine/maskTiles';
import { COAST_GL_FRAGMENT, COAST_GL_VERTEX, COAST_WGSL, FIELD_DECODE_R8 } from '../../engine/shaders/coast';
import type { DistanceFieldWorkerApi } from '../../engine/distanceField.worker';
import { FIELD_FACTOR, FIELD_SIZE, SPRITE_FRAMES, SPRITE_FRAME_SIZE, type SpikeDocument } from './spikeDocument';

export type SpikeTool = 'land' | 'erase' | 'paint' | 'pan';
export type SpriteMode = 'sprites' | 'particles';

export interface SpikeStats {
  renderer: string;
  fps: number;
  intervalP95: number;
  workP50: number;
  workP95: number;
  zoom: number;
  landTiles: number;
  paintTiles: number;
  gpuBytes: number;
  heapUsed: number | null;
  step: number;
  stepReason: string;
  fieldMs: number;
  dabLatencyMaxMs: number;
  rebuilds: number;
}

interface TileView {
  mesh: Mesh<MeshGeometry, Shader>;
  shader: Shader;
}

const TILE_BYTES = 512 * 512;
const FIELD_BYTES = FIELD_SIZE * FIELD_SIZE;
const FIELD_THROTTLE_MS = 300;

/** Mutable settings the React panel writes (not React state - the scene reads them per event). */
export interface SpikeSettings {
  tool: SpikeTool;
  /** Brush diameter in world px. */
  brushSize: number;
  hardness: number;
}

export class SpikeScene {
  readonly governor = new MemoryGovernor();
  readonly recorder = new FrameRecorder(4096);
  settings: SpikeSettings = { tool: 'land', brushSize: 256, hardness: 0.5 };
  gpuBudget: number;

  private app: Application | null = null;
  private world: Container | null = null;
  private cursor: Graphics | null = null;
  private tiles = new Map<number, TileView>();
  private landSources = new Map<number, BufferImageSource>();
  private paintSources = new Map<number, BufferImageSource>();
  private emptySource: BufferImageSource | null = null;
  private fieldSource: BufferImageSource | null = null;
  private geometry: MeshGeometry | null = null;
  private atlasBytes = 0;
  private quality = 1;
  private lastCameraVersion = -1;
  private evicting = false;

  // input
  private stroke: { sampler: StrokeSampler; mode: DabMode; target: SparseMaskTiles } | null = null;
  private panning: { x: number; y: number } | null = null;
  private spaceHeld = false;
  private lastWheelAt = -1e9;
  private inputMs = 0;
  /** When the oldest not-yet-uploaded dab was stamped, and in which frame. */
  private pendingDabAt: number | null = null;
  private pendingDabFrame = 0;
  private dabLatencyMaxMs = 0;
  /** Worst case of frames that ended between a dab and its upload. 0 = drawn in the very next frame. */
  private dabFramesLateMax = 0;
  private dabUploads = 0;
  private frameStart = 0;
  private lastFrameAt = 0;
  private framesRendered = 0;

  // distance field worker
  private worker: Worker | null = null;
  private fieldApi: Remote<DistanceFieldWorkerApi> | null = null;
  private fieldBusy = false;
  private fieldPending = false;
  private lastFieldAt = 0;
  private fieldMs = 0;

  private statsListeners = new Set<(s: SpikeStats) => void>();
  private lastStatsAt = 0;
  private detachInput: (() => void) | null = null;

  readonly doc: SpikeDocument;
  readonly spriteMode: SpriteMode;

  constructor(doc: SpikeDocument, spriteMode: SpriteMode, gpuBudget: number) {
    this.doc = doc;
    this.spriteMode = spriteMode;
    this.gpuBudget = gpuBudget;
    this.worker = new Worker(new URL('../../engine/distanceField.worker.ts', import.meta.url), { type: 'module' });
    this.fieldApi = wrap<DistanceFieldWorkerApi>(this.worker);
  }

  // ------------------------------------------------------------------------------ build

  /** Build the whole scene from the document. Called for the first Application and again for
   * each one after a context loss. */
  build(app: Application): void {
    this.app = app;
    this.tiles.clear();
    this.landSources.clear();
    this.paintSources.clear();
    this.lastCameraVersion = -1;

    const doc = this.doc;
    const world = new Container({ isRenderGroup: true });
    this.world = world;
    app.stage.addChild(world);

    this.emptySource = new BufferImageSource({ resource: new Uint8Array(4), width: 2, height: 2, format: 'r8unorm', scaleMode: 'linear' });
    this.fieldSource = new BufferImageSource({
      resource: doc.field,
      width: FIELD_SIZE,
      height: FIELD_SIZE,
      format: 'r8unorm',
      scaleMode: 'linear',
      addressMode: 'clamp-to-edge',
    });

    // Terrain: one quad per 1024² world tile, all tiles, each with its own shader (its own mask
    // textures). Tiles with nothing painted point at the shared 2x2 empty texture.
    const side = doc.land.tilesPerSide;
    const tws = doc.land.tileWorldSize;
    this.geometry = new MeshGeometry({
      positions: new Float32Array([0, 0, tws, 0, tws, tws, 0, tws]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    const terrain = new Container();
    world.addChild(terrain);
    for (let ty = 0; ty < side; ty++) {
      for (let tx = 0; tx < side; tx++) {
        const shader = Shader.from({
          gl: { vertex: COAST_GL_VERTEX, fragment: COAST_GL_FRAGMENT, name: 'ww-coast' },
          gpu: {
            vertex: { entryPoint: 'mainVert', source: COAST_WGSL },
            fragment: { entryPoint: 'mainFrag', source: COAST_WGSL },
            name: 'ww-coast',
          },
          resources: {
            uLand: this.emptySource,
            uLandSampler: this.emptySource.style,
            uPaint: this.emptySource,
            uPaintSampler: this.emptySource.style,
            uField: this.fieldSource,
            uFieldSampler: this.fieldSource.style,
            coastUniforms: {
              uWorldSize: { value: new Float32Array([doc.worldSize, doc.worldSize]), type: 'vec2<f32>' },
              uTileOrigin: { value: new Float32Array([tx * tws, ty * tws]), type: 'vec2<f32>' },
              // The spike keeps the CPU worker's R8 field (the editor has the GPU one).
              uFieldDecode: { value: new Float32Array(FIELD_DECODE_R8), type: 'vec2<f32>' },
              uQuality: { value: this.quality, type: 'f32' },
            },
          },
        });
        const mesh = new Mesh({ geometry: this.geometry, shader });
        mesh.position.set(tx * tws, ty * tws);
        terrain.addChild(mesh);
        this.tiles.set(tileKey(tx, ty), { mesh, shader });
      }
    }
    doc.land.markAllDirty();
    doc.paint.markAllDirty();
    this.uploadDirty();

    world.addChild(this.buildSprites());

    this.cursor = new Graphics();
    app.stage.addChild(this.cursor);

    app.ticker.add(this.onFrameStart, this, UPDATE_PRIORITY.HIGH);
    app.ticker.add(this.onFrameEnd, this, UPDATE_PRIORITY.UTILITY);
    this.attachInput(app.canvas);
    this.applyCamera();
  }

  private buildSprites(): Container {
    const doc = this.doc;
    const canvas = drawSpriteAtlas();
    const source = new CanvasSource({ resource: canvas, autoGenerateMipmaps: true, scaleMode: 'linear', mipmapFilter: 'linear' });
    this.atlasBytes = Math.round(canvas.width * canvas.height * 4 * 1.34);
    const frames: Texture[] = [];
    for (let i = 0; i < SPRITE_FRAMES; i++) {
      frames.push(new Texture({ source, frame: new Rectangle(i * SPRITE_FRAME_SIZE, 0, SPRITE_FRAME_SIZE, SPRITE_FRAME_SIZE) }));
    }
    const data = doc.sprites;
    if (this.spriteMode === 'particles') {
      const pc = new ParticleContainer({ texture: frames[0], dynamicProperties: { position: false, scale: false, rotation: false, color: false } });
      for (let i = 0; i < doc.spriteCount; i++) {
        const o = i * 4;
        pc.addParticle(
          new Particle({ texture: frames[data[o + 2]], x: data[o], y: data[o + 1], scaleX: data[o + 3], scaleY: data[o + 3], anchorX: 0.5, anchorY: 1 }),
        );
      }
      return pc;
    }
    const layer = new Container();
    for (let i = 0; i < doc.spriteCount; i++) {
      const o = i * 4;
      const s = new Sprite(frames[data[o + 2]]);
      s.anchor.set(0.5, 1);
      s.position.set(data[o], data[o + 1]);
      s.scale.set(data[o + 3]);
      layer.addChild(s);
    }
    return layer;
  }

  /** PixiHost teardown: the Application is about to be destroyed. */
  teardown(app: Application): void {
    app.ticker.remove(this.onFrameStart, this);
    app.ticker.remove(this.onFrameEnd, this);
    this.detachInput?.();
    this.detachInput = null;
    this.app = null;
    this.world = null;
    this.cursor = null;
    this.tiles.clear();
    // The sources reference the document's own arrays; destroying them frees GPU memory only.
    this.landSources.clear();
    this.paintSources.clear();
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.fieldApi = null;
    this.statsListeners.clear();
  }

  // ------------------------------------------------------------------------------ frame

  private onFrameStart(): void {
    this.frameStart = performance.now();
    this.applyCamera();
    this.uploadDirty();
    if (this.governor.step >= 3) this.updateResidency();
  }

  private onFrameEnd(): void {
    const now = performance.now();
    const work = now - this.frameStart + this.inputMs;
    this.inputMs = 0;
    const interval = this.lastFrameAt ? now - this.lastFrameAt : 16.7;
    this.lastFrameAt = now;
    this.framesRendered++;
    this.recorder.push(interval, work);

    const heap = readHeap();
    const interacting = !!this.stroke || !!this.panning || now - this.lastWheelAt < 200;
    this.governor.sample({
      now,
      gpuBytes: this.gpuBytes(),
      gpuBudget: this.gpuBudget,
      frameMs: interval,
      interacting,
      heapUsed: heap?.used ?? null,
      heapLimit: heap?.limit ?? null,
    });

    if (now - this.lastStatsAt > 250 && this.statsListeners.size) {
      this.lastStatsAt = now;
      const stats = this.stats();
      for (const l of this.statsListeners) l(stats);
    }
  }

  private applyCamera(): void {
    const cam = this.doc.camera;
    if (!this.world || cam.version === this.lastCameraVersion) return;
    this.lastCameraVersion = cam.version;
    this.world.position.set(cam.x, cam.y);
    this.world.scale.set(cam.zoom);
  }

  private sourceFor(key: number, data: Uint8Array, map: Map<number, BufferImageSource>): { source: BufferImageSource; created: boolean } {
    const existing = map.get(key);
    if (existing) return { source: existing, created: false };
    const source = new BufferImageSource({ resource: data, width: 512, height: 512, format: 'r8unorm', scaleMode: 'linear', addressMode: 'clamp-to-edge' });
    map.set(key, source);
    return { source, created: true };
  }

  /** Upload the tiles touched since the last frame - and only those. */
  private uploadDirty(): void {
    if (!this.app) return;
    const upload = (masks: SparseMaskTiles, map: Map<number, BufferImageSource>, slot: 'uLand' | 'uPaint') => {
      for (const key of masks.drainDirty()) {
        const view = this.tiles.get(key);
        const data = masks.getTileByKey(key);
        if (!view || !data) continue;
        if (this.evicting && !this.isTileVisible(key)) continue; // stays dirty-free; re-marked on residency
        const { source, created } = this.sourceFor(key, data, map);
        if (created) {
          try {
            view.shader.resources[slot] = source;
            view.shader.resources[`${slot}Sampler`] = source.style;
          } catch {
            this.governor.reportAllocationFailure(performance.now());
          }
        } else source.update();
      }
    };
    upload(this.doc.land, this.landSources, 'uLand');
    upload(this.doc.paint, this.paintSources, 'uPaint');
    if (this.pendingDabAt !== null) {
      this.dabLatencyMaxMs = Math.max(this.dabLatencyMaxMs, performance.now() - this.pendingDabAt);
      this.dabFramesLateMax = Math.max(this.dabFramesLateMax, this.framesRendered - this.pendingDabFrame);
      this.dabUploads++;
      this.pendingDabAt = null;
    }
  }

  private isTileVisible(key: number): boolean {
    const app = this.app;
    if (!app) return false;
    const [tx, ty] = tileCoords(key);
    const tws = this.doc.land.tileWorldSize;
    const r = this.doc.camera.visibleWorldRect(app.screen.width, app.screen.height);
    return tx * tws < r.x + r.width + tws && (tx + 1) * tws > r.x - tws && ty * tws < r.y + r.height + tws && (ty + 1) * tws > r.y - tws;
  }

  /** Governor step 3: keep only visible tiles (plus a one-tile ring) on the GPU. */
  private updateResidency(): void {
    for (const [map, masks, slot] of [
      [this.landSources, this.doc.land, 'uLand'],
      [this.paintSources, this.doc.paint, 'uPaint'],
    ] as const) {
      for (const key of [...map.keys()]) {
        if (this.isTileVisible(key)) continue;
        const view = this.tiles.get(key);
        if (view && this.emptySource) {
          view.shader.resources[slot] = this.emptySource;
          view.shader.resources[`${slot}Sampler`] = this.emptySource.style;
        }
        map.get(key)?.destroy();
        map.delete(key);
      }
      for (const key of masks.keys()) {
        if (!map.has(key) && this.isTileVisible(key)) masks.setTile(...tileCoords(key), masks.getTileByKey(key)!);
      }
    }
  }

  gpuBytes(): number {
    return (this.landSources.size + this.paintSources.size) * TILE_BYTES + FIELD_BYTES + this.atlasBytes;
  }

  // ------------------------------------------------------------------------------ governor

  onGovernorChange(change: GovernorChange): void {
    const quality = change.step === 2 || change.step === 3 ? 0 : 1;
    this.evicting = change.step >= 3;
    if (quality !== this.quality) {
      this.quality = quality;
      for (const { shader } of this.tiles.values()) {
        const group = shader.resources.coastUniforms as { uniforms: { uQuality: number } };
        group.uniforms.uQuality = quality;
      }
    }
  }

  // ------------------------------------------------------------------------------ field

  private requestField(force = false): void {
    const now = performance.now();
    if (!force && now - this.lastFieldAt < FIELD_THROTTLE_MS) return;
    if (this.fieldBusy) {
      this.fieldPending = true;
      return;
    }
    void this.runField();
  }

  private async runField(): Promise<void> {
    const api = this.fieldApi;
    if (!api) return;
    this.fieldBusy = true;
    this.fieldPending = false;
    this.lastFieldAt = performance.now();
    const land = this.doc.land;
    const entries: Array<[number, Uint8Array | null]> = land.drainDirtyForField().map((k) => [k, land.getTileByKey(k)?.slice() ?? null]);
    try {
      if (entries.length) await api.putTiles(transfer(entries, entries.flatMap(([, d]) => (d ? [d.buffer as ArrayBuffer] : []))));
      const result = await api.compute(land.tilesX, land.tilesY, land.tileSize, FIELD_FACTOR, 4);
      this.fieldMs = result.ms;
      if (result.rows) {
        // Only the strip of rows that changed: a copy and an upload of kB, not the whole 4 MB.
        const [first, end] = result.rows;
        this.doc.field.set(result.field, first * result.width);
        this.doc.fieldVersion++;
        this.fieldSource?.update(first * result.width, end * result.width);
      }
    } catch {
      /* worker gone (page leaving) */
    } finally {
      this.fieldBusy = false;
      if (this.fieldPending) void this.runField();
    }
  }

  /** First field for a document painted before the scene existed. */
  primeField(): void {
    void this.runField();
  }

  // ------------------------------------------------------------------------------ input

  private attachInput(canvas: HTMLCanvasElement): void {
    const cam = this.doc.camera;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const t0 = performance.now();
      cam.zoomAt(local(e), Math.exp(-e.deltaY * 0.0015));
      this.lastWheelAt = t0;
      this.drawCursor(local(e));
      this.inputMs += performance.now() - t0;
    };

    const onDown = (e: PointerEvent) => {
      const t0 = performance.now();
      canvas.setPointerCapture(e.pointerId);
      const p = local(e);
      const tool = this.settings.tool;
      if (e.button === 1 || e.button === 2 || this.spaceHeld || tool === 'pan') {
        this.panning = p;
      } else if (e.button === 0) {
        const target = tool === 'paint' ? this.doc.paint : this.doc.land;
        const mode: DabMode = tool === 'erase' ? 'erase' : 'add';
        const radius = this.settings.brushSize / 2;
        const sampler = new StrokeSampler(radius, 0.25);
        this.stroke = { sampler, mode, target };
        const w = cam.screenToWorld(p);
        this.stamp(sampler.begin(w.x, w.y), e.timeStamp);
      }
      this.inputMs += performance.now() - t0;
    };

    const onMove = (e: PointerEvent) => {
      const t0 = performance.now();
      const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
      const samples = events.length ? events : [e];
      if (this.panning) {
        const p = local(e);
        cam.panBy(p.x - this.panning.x, p.y - this.panning.y);
        this.panning = p;
      } else if (this.stroke) {
        const sampler = this.stroke.sampler;
        for (const ev of samples) {
          const w = cam.screenToWorld(local(ev));
          this.stamp(sampler.move(w.x, w.y), ev.timeStamp);
        }
      }
      this.drawCursor(local(e));
      this.inputMs += performance.now() - t0;
    };

    const onUp = (e: PointerEvent) => {
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (this.stroke) {
        this.stroke.sampler.end();
        this.stroke = null;
        if (this.doc.land.version) this.requestField(true);
      }
      this.panning = null;
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space') this.spaceHeld = e.type === 'keydown';
    };
    const onContext = (e: Event) => e.preventDefault();

    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('contextmenu', onContext);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    this.detachInput = () => {
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('contextmenu', onContext);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }

  private stamp(points: Array<{ x: number; y: number }>, eventTime: number): void {
    const stroke = this.stroke;
    if (!stroke || !points.length) return;
    const radius = this.settings.brushSize / 2;
    for (const p of points) {
      stroke.target.stampDab({ x: p.x, y: p.y, radius, hardness: this.settings.hardness, mode: stroke.mode, strength: 1 });
    }
    // Measured from when WE stamped it, not event.timeStamp: input-pipeline latency before the
    // event reaches the page is the browser's, and not what "dab on the next frame" is about.
    void eventTime;
    if (this.pendingDabAt === null) {
      this.pendingDabAt = performance.now();
      this.pendingDabFrame = this.framesRendered;
    }
    if (stroke.target === this.doc.land) this.requestField();
  }

  private drawCursor(p: { x: number; y: number }): void {
    const g = this.cursor;
    if (!g) return;
    g.clear();
    if (this.settings.tool === 'pan') return;
    const r = (this.settings.brushSize / 2) * this.doc.camera.zoom;
    g.circle(p.x, p.y, r).stroke({ width: 1.5, color: 0xffffff, alpha: 0.9 });
    g.circle(p.x, p.y, r + 1.5).stroke({ width: 1, color: 0x000000, alpha: 0.5 });
  }

  // ------------------------------------------------------------------------------ queries

  onStats(listener: (s: SpikeStats) => void): () => void {
    this.statsListeners.add(listener);
    return () => this.statsListeners.delete(listener);
  }

  stats(): SpikeStats {
    const s: FrameSummary = this.recorder.summary(120);
    const heap = readHeap();
    return {
      renderer: this.app?.renderer.name ?? 'none',
      fps: s.fps,
      intervalP95: s.intervalP95,
      workP50: s.workP50,
      workP95: s.workP95,
      zoom: this.doc.camera.zoom,
      landTiles: this.doc.land.tileCount,
      paintTiles: this.doc.paint.tileCount,
      gpuBytes: this.gpuBytes(),
      heapUsed: heap?.used ?? null,
      step: this.governor.step,
      stepReason: this.governor.reason,
      fieldMs: this.fieldMs,
      dabLatencyMaxMs: this.dabLatencyMaxMs,
      rebuilds: this.governor.stats.rebuilds,
    };
  }

  get frames(): number {
    return this.framesRendered;
  }

  resetMeasurements(): void {
    this.recorder.reset();
    this.dabLatencyMaxMs = 0;
    this.dabFramesLateMax = 0;
    this.dabUploads = 0;
    this.lastFrameAt = 0;
  }

  get dabLatency(): { maxMs: number; framesLateMax: number; uploads: number } {
    return { maxMs: this.dabLatencyMaxMs, framesLateMax: this.dabFramesLateMax, uploads: this.dabUploads };
  }

  get viewSize(): { width: number; height: number } {
    return { width: this.app?.screen.width ?? 0, height: this.app?.screen.height ?? 0 };
  }
}

/** Eight stamp silhouettes (trees, mountains, a house) on one 512x64 canvas, so all 50k sprites
 * share one texture and batch into a handful of draw calls. Placeholder art until 0A's
 * Wonderdraft atlases land. */
function drawSpriteAtlas(): HTMLCanvasElement {
  const S = SPRITE_FRAME_SIZE;
  const canvas = document.createElement('canvas');
  canvas.width = S * SPRITE_FRAMES;
  canvas.height = S;
  const g = canvas.getContext('2d')!;
  g.lineWidth = 2;
  g.strokeStyle = '#2b2118';
  for (let i = 0; i < SPRITE_FRAMES; i++) {
    const ox = i * S;
    g.save();
    g.translate(ox, 0);
    if (i < 4) {
      // tree
      const greens = ['#5c7a3a', '#4e6e34', '#6b8a45', '#3f5e2c'];
      g.fillStyle = '#6b4a2b';
      g.fillRect(S / 2 - 3, S - 18, 6, 16);
      g.fillStyle = greens[i];
      g.beginPath();
      if (i % 2) {
        g.moveTo(S / 2, 6);
        g.lineTo(S - 12, S - 16);
        g.lineTo(12, S - 16);
        g.closePath();
      } else g.arc(S / 2, S / 2 - 4, 20 - i, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    } else if (i < 7) {
      // mountain
      g.fillStyle = ['#b9ab90', '#a89a80', '#c4b79c'][i - 4];
      g.beginPath();
      g.moveTo(4, S - 4);
      g.lineTo(S / 2 + (i - 5) * 6, 8);
      g.lineTo(S - 4, S - 4);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = 'rgba(0,0,0,0.18)';
      g.beginPath();
      g.moveTo(S / 2 + (i - 5) * 6, 8);
      g.lineTo(S - 4, S - 4);
      g.lineTo(S / 2 + 4, S - 4);
      g.closePath();
      g.fill();
    } else {
      // house
      g.fillStyle = '#d9c7a3';
      g.fillRect(16, 30, 32, 28);
      g.strokeRect(16, 30, 32, 28);
      g.fillStyle = '#8a3b2a';
      g.beginPath();
      g.moveTo(10, 32);
      g.lineTo(32, 10);
      g.lineTo(54, 32);
      g.closePath();
      g.fill();
      g.stroke();
    }
    g.restore();
  }
  return canvas;
}
