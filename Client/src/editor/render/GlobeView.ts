/** The editor's Globe view (Plan/10 §4.5, GLB5): the map wrapped on a sphere, in the SAME Pixi app
 * as the flat scene.
 *
 *   - Switching swaps `app.stage` between the flat scene's stage and this view's own stage (one
 *     full-screen globe quad + projected pins). The flat scene is kept, never torn down, and keeps
 *     updating (tiles, renderers), but it is not drawn while the globe shows: the flat render
 *     pauses, switching back is instant.
 *   - The globe samples a live GPU render texture of the whole map (8192 x 4096 on a high profile,
 *     4096 x 2048 otherwise; the Memory Governor's step 1 drops it to 4096 wide, step 3 to 2048).
 *     It is NOT `renderRegion` (that reads back to the CPU): EditorScene draws its world straight
 *     into the texture (`renderWorldPasses`). After edits only the dirty 1024² texture tiles are
 *     redrawn - nearest the view first, at most ~4 ms of CPU a frame, then one mipmap rebuild.
 *     Dirty sources: every raster store's 'globe' channel (land re-dirtied once its distance field
 *     catches up - coast rings reach 256 px out), object / vector deltas (old and new bounds,
 *     re-dirtied twice later for art and fonts that arrive asynchronously), and anything that
 *     changes the whole look (layers, theme, look preview, `invalidateWhen` sources) -> a full
 *     redraw, which is one draw of the whole world.
 *   - Left OUT of the texture: the canvas-space grade / vignette / paper, the frame / compass /
 *     rhumb lines / scale bar slot, the grid, trace images, measure line, pins (drawn projected
 *     here instead, at constant screen size, hidden on the far side) and tool chrome - the stamp
 *     ghost, lake / river previews and the label caret are drawn projected on this view's stage
 *     (GlobeOverlays, GLB-S3) so a pointer move never redraws texture tiles.
 *   - The editor's flat camera is kept on the globe's local tangent while it shows
 *     (`tangentCamera`), so tools' screen-px tolerances (pin hit tests, label handles, the pin
 *     picker's position) stay right near the centre; "Open flat view here" is that camera.
 *   - Context loss: teardown + build like every renderer; the texture is redrawn from the world
 *     (the CPU copy is the truth).
 * React never runs in here (S1). */
import { Container, Graphics, Matrix, Mesh, MeshGeometry, Rectangle, Shader, Sprite, Texture, TextureSource, type Application, type Renderer } from 'pixi.js';
import { GLOBE_GL_FRAGMENT, GLOBE_GL_VERTEX, GLOBE_SUN, GLOBE_WGSL } from '../../engine/shaders/globe';
import { tileCoords } from '../../engine/maskTiles';
import type { Editor } from '../core/Editor';
import { GlobeDirtyTiles, globeTextureCap, globeTextureSize, mippedRgbaBytes, unionRect, type DirtyRect } from '../core/globe/globeDirty';
import { lonLatToVec, imageToLonLat, tangentCamera } from '../core/globe/globeMath';
import { centreGlobeOnFlat, globeAvailable, globeShown, globeUi, setGlobeSurface, toolOnGlobe, type GlobeStats } from '../core/globe/globeState';
import { objectAABB } from '../core/objects/geometry';
import { anyItemBounds } from '../core/vector/VectorIndex';
import type { VectorCollection, VectorDelta } from '../core/document/vector';
import type { ObjectDelta } from '../core/document/objects';
import { PIN_MARKER_SCREEN_PX } from '../core/document/pins';
import { getLookPreview } from '../core/theme/lookPreview';
import { unexploredUi } from '../core/unexplored/unexploredActions';
import { labelUi } from '../core/labels/labelActions';
import type { LabelItem } from '../core/document/labels';
import { vectorDrafts } from '../core/vector/drafts';
import { sphereCircleImage } from '../core/globe/globeBrush';
import { seamShifts, widenOverhang } from '../core/globe/seamWrap';
import { MARKER_ANCHOR, MARKER_TEX_PX, MARKER_UNITS } from './pinMarkers';
import { createPinTag, paintPinTag, pinTagAbovePx } from './PinRenderer';
import { GlobeOverlays } from './GlobeOverlays';
import type { InputProjector } from './CanvasInput';
import type { EditorScene } from './EditorScene';

/** CPU ms of texture work per frame while editing (Plan/10 §4.5). The first tile always draws. */
export const GLOBE_UPDATE_BUDGET_MS = 4;
/** ... but never more than this share of the display's frame interval: at 240 Hz a 4 ms update is
 * the whole 4.2 ms frame and painting dropped ~5% of frames (perf, 2026-11-30). */
const GLOBE_UPDATE_FRAME_SHARE = 0.4;
const GLOBE_UPDATE_MIN_MS = 1.5;
/** Coast effects read the distance field up to 256 world px from the shore. */
const COAST_PAD = 260;
/** Objects: shadows and art whose real size arrives late. */
const OBJECT_PAD = 24;
const VECTOR_PAD = 16;
/** Re-draw an edit's rect again this long after it (stamp art / font atlases arrive async). */
const LATE_REDIRTY_MS = [450, 1600];
const MB = 1024 * 1024;
/** Collections the texture draws (pins are projected; walls / doors / lights are battlemap only). */
const TEXTURE_COLLECTIONS = new Set<VectorCollection>(['paths', 'regions', 'shapes', 'labels', 'overlays']);
/** Screen px of the whole marker texture (PinRenderer's SPRITE_SCREEN_PX). */
const PIN_SPRITE_PX = (MARKER_UNITS / 24) * PIN_MARKER_SCREEN_PX;

interface GlobeUniformGroup {
  uniforms: { uView: Float32Array; uEast: Float32Array; uNorth: Float32Array; uForward: Float32Array; uSun: Float32Array; uOpts: Float32Array };
  update(): void;
}

interface WatchedDoc {
  groups: unknown;
  themeId: unknown;
  themeOverrides: unknown;
  background: unknown;
  labelPresets: unknown;
  canvasW: number;
  canvasH: number;
  preview: unknown;
}

export class GlobeView {
  readonly editor: Editor;
  private readonly scene: EditorScene;
  private app: Application | null = null;
  private flatStage: Container | null = null;
  private stage: Container | null = null;
  private quad: Mesh<MeshGeometry, Shader> | null = null;
  private shader: Shader | null = null;
  private geometry: MeshGeometry | null = null;
  private pinLayer: Container | null = null;
  /** GLB6: the brush cursor - the sphere circle under the pointer, projected (one Graphics). */
  private brushRing: Graphics | null = null;
  private brushAt: { p: { x: number; y: number }; r: number } | null = null;
  private brushDrawn = '';
  /** The hovered pin's name tag (GLB-S1), above every marker. */
  private pinTag: ReturnType<typeof createPinTag> | null = null;
  private pinTagLook = '';
  private pinPool: Sprite[] = [];
  /** GLB-S3: the stamp ghost, lake / river previews and the label caret / gizmo, projected. */
  private overlays: GlobeOverlays | null = null;
  private geomKey = '';
  private uniformKey = '';

  private source: TextureSource | null = null;
  private texture: Texture | null = null;
  private tileTextures = new Map<number, Texture>();
  private tiles: GlobeDirtyTiles | null = null;
  /** The globe is on screen (app.stage is ours). */
  active = false;
  private governorStep = 0;
  private lastFrame = 0;
  /** Smoothed frame interval (ms), for the texture update budget. */
  private frameMs = 16.7;
  private lastTangentVersion = -1;
  private watched: WatchedDoc | null = null;
  private readonly watches: Array<{ read: () => unknown; last: unknown }> = [];

  // dirty tracking for edits
  private tracking = false;
  private readonly objBounds = new Map<string, DirtyRect>();
  private readonly vecBounds = new Map<string, DirtyRect>();
  private pendingRects: DirtyRect[] = [];
  private lastLabelDraft: LabelItem | null = null;
  private late: Array<{ at: number; rect: DirtyRect }> = [];
  private fieldWait: Array<{ version: number; rect: DirtyRect }> = [];
  private readonly unsubs: Array<() => void> = [];

  // stats
  private stat = { tilesDrawn: 0, fullDraws: 0, lastUpdateMs: 0, maxUpdateMs: 0, lastFullMs: 0, pinsShown: 0, pinsUnexplored: 0 };
  private settleRuns = 0;

  /** CanvasInput's point mapping while the globe shows (Plan/10 §4.6). */
  readonly projector: InputProjector;

  constructor(editor: Editor, scene: EditorScene) {
    this.editor = editor;
    this.scene = scene;
    const cam = () => globeUi(editor).camera;
    const size = () => editor.doc.canvas;
    const navigates = () => {
      const t = editor.activeTool;
      return !t || !toolOnGlobe(t) || t.id === 'pan';
    };
    this.projector = {
      toWorld: (p) => cam().screenToImage(p.x, p.y, size().width, size().height),
      zoomAt: (p, factor) => cam().zoomAt(p.x, p.y, factor),
      dragBy: (dx, dy, time) => cam().dragBy(dx, dy, time),
      dragEnd: (time) => cam().release(time),
      leftNavigates: navigates,
      doubleClick: (p) => (navigates() ? cam().centreOn(p.x, p.y) : false),
      home: () => cam().home(),
      brushCursor: false,
      drawBrushCursor: (p, r) => {
        this.brushAt = p ? { p: { x: p.x, y: p.y }, r } : null;
        this.syncBrushCursor();
      },
    };
    this.unsubs.push(editor.onObjects((layerId, delta) => this.onObjects(layerId, delta)));
    this.unsubs.push(editor.onVector((coll, delta) => this.onVector(coll, delta)));
    // The Unexplored layer (GLB1) draws in the world in whichever mode "Preview as players" says
    // (GM veil / opaque), so the globe texture follows it; a flip redraws the texture whole. Its
    // mask edits arrive through the raster 'globe' channel like any layer.
    this.invalidateWhen(() => unexploredUi(editor).preview);
    setGlobeSurface(editor, {
      settled: () => this.settled(),
      screenshot: () => this.screenshot(),
      stats: () => this.stats(),
    });
  }

  // ---------------------------------------------------------------------------- lifecycle

  build(app: Application): void {
    this.app = app;
    this.active = false;
    this.flatStage = app.stage;
    this.stage = new Container({ label: 'ww-globe' });
    this.geometry = new MeshGeometry({
      positions: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    this.geomKey = '';
    this.uniformKey = '';
    this.shader = Shader.from({
      gl: { vertex: GLOBE_GL_VERTEX, fragment: GLOBE_GL_FRAGMENT, name: 'ww-globe' },
      gpu: { vertex: { entryPoint: 'mainVert', source: GLOBE_WGSL }, fragment: { entryPoint: 'mainFrag', source: GLOBE_WGSL }, name: 'ww-globe' },
      resources: {
        uMap: Texture.EMPTY.source,
        uMapSampler: Texture.EMPTY.source.style,
        globeUniforms: {
          uView: { value: new Float32Array([0, 0, 1, 1]), type: 'vec4<f32>' },
          uEast: { value: new Float32Array(4), type: 'vec4<f32>' },
          uNorth: { value: new Float32Array(4), type: 'vec4<f32>' },
          uForward: { value: new Float32Array(4), type: 'vec4<f32>' },
          uSun: { value: new Float32Array([...GLOBE_SUN, 1]), type: 'vec4<f32>' },
          uOpts: { value: new Float32Array([1, 15, 1, 1]), type: 'vec4<f32>' },
        },
      },
    });
    this.quad = new Mesh({ geometry: this.geometry, shader: this.shader });
    this.quad.label = 'globe';
    this.pinLayer = new Container({ label: 'globe-pins', sortableChildren: true });
    this.pinPool = [];
    this.pinTag = createPinTag();
    this.pinTagLook = '';
    this.overlays = new GlobeOverlays(this.editor, this.scene);
    this.stage.addChild(this.quad, this.overlays.under, this.pinLayer, this.overlays.over, this.pinTag.c);
    this.brushRing = new Graphics({ label: 'globe-brush' });
    this.brushDrawn = '';
    this.stage.addChild(this.brushRing);
    // A new device has nothing: the texture is made again on the first globe frame.
    this.dropTexture();
  }

  teardown(app: Application): void {
    if (this.flatStage && app.stage !== this.flatStage) app.stage = this.flatStage;
    this.active = false;
    this.dropTexture();
    this.overlays?.destroy();
    this.overlays = null;
    this.stage?.destroy({ children: true });
    this.stage = null;
    this.quad = null;
    this.pinLayer = null;
    this.pinTag = null;
    this.brushRing = null;
    this.pinPool = [];
    this.shader?.destroy();
    this.shader = null;
    this.geometry?.destroy();
    this.geometry = null;
    this.flatStage = null;
    this.app = null;
  }

  dispose(): void {
    for (const u of this.unsubs) u();
    this.unsubs.length = 0;
    setGlobeSurface(this.editor, null);
    this.objBounds.clear();
    this.vecBounds.clear();
  }

  /** Bytes of the globe texture (mip chain included) - counted in EditorScene.gpuBytes(). */
  get gpuBytes(): number {
    return this.source ? mippedRgbaBytes(this.source.width, this.source.height) : 0;
  }

  /** Memory Governor (EditorScene.onGovernorChange). */
  setGovernorStep(step: number): void {
    // Step 2 ("while interacting") comes and goes with every drag; a texture reallocation (and full
    // redraw) each time would be the stutter it is meant to prevent. Keep the size through it.
    if (step === 2) return;
    this.governorStep = step;
    // Hidden and under pressure: give the texture back now; it is redrawn on the next show.
    if (!this.active && step >= 1) this.dropTexture();
  }

  /** Session 1 seam for layers whose look depends on UI state outside the document (the Unexplored
   * layer's "Preview as players"): when `read()` changes, the globe texture is redrawn whole. */
  invalidateWhen(read: () => unknown): () => void {
    const w = { read, last: read() };
    this.watches.push(w);
    return () => {
      const i = this.watches.indexOf(w);
      if (i >= 0) this.watches.splice(i, 1);
    };
  }

  /** Redraw the whole globe texture on the next globe frame. */
  invalidate(rect?: DirtyRect): void {
    if (!this.tiles) return;
    if (rect) this.tiles.markImageRect(rect, VECTOR_PAD);
    else this.tiles.markAll();
  }

  // ---------------------------------------------------------------------------- frame

  /** Once per frame, after every flat renderer's update (EditorScene.onFrameStart). */
  frame(now: number): void {
    const app = this.app;
    if (!app || !this.stage) return;
    const ed = this.editor;
    const dt = this.lastFrame ? now - this.lastFrame : 16;
    this.lastFrame = now;
    // The display's frame interval, smoothed; hitches (> 50 ms) don't count.
    if (dt > 0 && dt < 50) this.frameMs += (dt - this.frameMs) * 0.1;
    this.collectDirty(now);
    const want = globeShown(ed);
    if (want !== this.active) {
      if (want) this.enter(app);
      else this.leave(app);
    }
    if (!this.active) return;
    const ui = globeUi(ed);
    const cam = ui.camera;
    cam.setViewport(app.screen.width, app.screen.height);
    cam.step(dt);
    this.syncTangent();
    this.ensureTexture(app);
    this.updateTexture();
    this.syncGeometry(app.screen.width, app.screen.height);
    this.syncUniforms(app);
    this.syncPins();
    this.overlays?.update(app, now);
    this.syncBrushCursor();
  }

  /** Redraw the brush ring when the pointer, the size or the globe's rotation / zoom changed: the
   * outline of the sphere circle (radius = brush radius in image px) projected to the screen, its
   * far-side part left out. ~65 points, only when something moved. */
  private syncBrushCursor(): void {
    const g = this.brushRing;
    if (!g) return;
    const at = this.active ? this.brushAt : null;
    const cam = globeUi(this.editor).camera;
    const key = at ? `${at.p.x},${at.p.y},${at.r},${cam.version}` : '';
    if (key === this.brushDrawn) return;
    this.brushDrawn = key;
    g.clear();
    if (!at) return;
    const { width: W, height: H } = this.editor.doc.canvas;
    const c = cam.screenToImage(at.p.x, at.p.y, W, H);
    if (!c) return;
    const ring = sphereCircleImage(c.x, c.y, Math.max(1, at.r), W, H, 64);
    let pen = false;
    for (const q of ring) {
      const s = cam.imageToScreen(q.x, q.y, W, H);
      if (s.depth <= 0) {
        pen = false;
        continue;
      }
      if (pen) g.lineTo(s.x, s.y);
      else g.moveTo(s.x, s.y);
      pen = true;
    }
    g.stroke({ width: 3, color: 0x000000, alpha: 0.5 });
    g.stroke({ width: 1.5, color: 0xffffff, alpha: 0.95 });
  }

  private enter(app: Application): void {
    if (!this.stage) return;
    this.flatStage = app.stage === this.stage ? this.flatStage : app.stage;
    if (globeUi(this.editor).pendingCentre) centreGlobeOnFlat(this.editor, { width: app.screen.width, height: app.screen.height });
    this.ensureTexture(app);
    app.stage = this.stage;
    this.active = true;
    this.lastTangentVersion = -1;
    void this.afterContentSettles();
  }

  private leave(app: Application): void {
    if (this.flatStage) app.stage = this.flatStage;
    this.active = false;
    this.brushAt = null;
    this.syncBrushCursor();
    this.overlays?.leave();
    globeUi(this.editor).camera.stop();
    this.scene.drawCursor(null, 0);
  }

  /** Keep the flat camera on the globe's tangent (tools' screen tolerances read it). */
  private syncTangent(): void {
    const cam = globeUi(this.editor).camera;
    if (cam.version === this.lastTangentVersion) return;
    this.lastTangentVersion = cam.version;
    const { width, height } = this.editor.doc.canvas;
    const t = tangentCamera(cam, width, height);
    this.editor.camera.set(t.x, t.y, t.zoom);
  }

  // ---------------------------------------------------------------------------- texture

  private ensureTexture(app: Application): void {
    const { width: W, height: H } = this.editor.doc.canvas;
    const cap = globeTextureCap(this.scene.gpuBudget >= 1024 * MB, this.governorStep);
    const size = globeTextureSize(W, H, cap, maxTextureSize(app.renderer));
    const src = this.source;
    if (src && src.width === size.width && src.height === size.height && this.tiles && this.tiles.imageWidth === W && this.tiles.imageHeight === H) return;
    this.dropTexture();
    const mips = Math.floor(Math.log2(Math.max(size.width, size.height))) + 1;
    this.source = new TextureSource({
      width: size.width,
      height: size.height,
      resolution: 1,
      format: 'rgba8unorm',
      autoGenerateMipmaps: true,
      mipLevelCount: mips,
      scaleMode: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'clamp-to-edge',
      maxAnisotropy: 8,
      label: 'ww-globe-map',
    });
    this.texture = new Texture({ source: this.source, label: 'ww-globe-map' });
    this.tiles = new GlobeDirtyTiles(size.width, size.height, W, H);
    this.tiles.wrapX = true; // GLB7: an edit at one edge redraws the other (the seam copies)
    if (this.shader) {
      this.shader.resources.uMap = this.source;
      this.shader.resources.uMapSampler = this.source.style;
    }
    this.startTracking();
  }

  private dropTexture(): void {
    if (this.shader) {
      this.shader.resources.uMap = Texture.EMPTY.source;
      this.shader.resources.uMapSampler = Texture.EMPTY.source.style;
    }
    for (const t of this.tileTextures.values()) t.destroy(false);
    this.tileTextures.clear();
    this.texture?.destroy(false);
    this.texture = null;
    this.source?.destroy();
    this.source = null;
    this.tiles = null;
  }

  /** A view of the globe texture over a texture-px box (one tile up to 2x2), kept per box. */
  private boxTexture(r: { x: number; y: number; width: number; height: number }): Texture {
    const key = r.y * 65536 * 4 + r.x * 4 + (r.width > (this.tiles?.tile ?? 1024) ? 2 : 0) + (r.height > (this.tiles?.tile ?? 1024) ? 1 : 0);
    let t = this.tileTextures.get(key);
    if (!t) {
      t = new Texture({ source: this.source!, frame: new Rectangle(r.x, r.y, r.width, r.height) });
      this.tileTextures.set(key, t);
    }
    return t;
  }

  /** Draw what is dirty: everything at once after a full invalidation, else tiles nearest the
   * view first until the budget is spent. One mipmap rebuild after. */
  private updateTexture(): void {
    const tiles = this.tiles;
    const texture = this.texture;
    if (!tiles || !texture || !this.source) return;
    if (!tiles.pending) {
      this.stat.lastUpdateMs = 0;
      return;
    }
    const t0 = performance.now();
    const s = tiles.scale;
    // GLB7: what crosses the seam is drawn a second time one period over (EditorScene.drawWrapped).
    const imageW = this.editor.doc.canvas.width;
    let overhang = this.scene.seamOverhang();
    // A label typed in place is drawn from its draft, which the indexes behind seamOverhang don't
    // hold: on the date line its text was cut off at the seam until Enter.
    const draft = this.labelEditing() ? vectorDrafts(this.editor).label : null;
    if (draft && overhang) {
      try {
        const b = anyItemBounds('labels', draft as never, this.editor.vectorIndex.overlayContext);
        if (Number.isFinite(b.minX + b.maxX)) overhang = widenOverhang(overhang, b, imageW);
      } catch {
        // no layout yet (font loading): nothing to widen by
      }
    }
    const restore = this.beginPass();
    let drew = false;
    let full = false;
    try {
      if (tiles.full) {
        if (this.scene.renderWorldPasses([{ target: texture, transform: new Matrix(s, 0, 0, s, 0, 0), clear: true, shifts: seamShifts(0, imageW, imageW, overhang) }])) {
          tiles.doneAll();
          drew = full = true;
          this.stat.fullDraws++;
          this.stat.maxUpdateMs = 0;
        }
      } else {
        const cam = globeUi(this.editor).camera;
        const fwd = cam.basis().forward;
        const { width: W, height: H } = this.editor.doc.canvas;
        const facing = (key: number) => {
          const c = tiles.tileCentreImage(key);
          const ll = imageToLonLat(c.x, c.y, W, H);
          const v = lonLatToVec(ll.lon, ll.lat);
          return v[0] * fwd[0] + v[1] * fwd[1] + v[2] * fwd[2];
        };
        // PERF-GLOBE-PAINT: neighbouring dirty tiles are drawn as ONE box (up to 2x2 tiles) - a world
        // render costs ~1 ms of CPU whatever its target's size, and a brush stroke dirties tiles in
        // clumps, so this replaces two to four renders with one.
        for (let r = tiles.nextBatch(facing); r; r = tiles.nextBatch(facing)) {
          const shifts = seamShifts(r.x / s, (r.x + r.width) / s, imageW, overhang);
          if (!this.scene.renderWorldPasses([{ target: this.boxTexture(r), transform: new Matrix(s, 0, 0, s, -r.x, -r.y), clear: false, shifts }])) break;
          for (const k of r.keys) tiles.done(k);
          drew = true;
          this.stat.tilesDrawn += r.keys.length;
          if (performance.now() - t0 > this.updateBudgetMs()) break;
        }
      }
    } finally {
      restore();
    }
    if (drew) this.source.updateMipmaps();
    const ms = performance.now() - t0;
    this.stat.lastUpdateMs = ms;
    if (full) this.stat.lastFullMs = ms;
    else if (drew && ms > this.stat.maxUpdateMs) this.stat.maxUpdateMs = ms;
  }

  /** An in-place label edit or a label style preview is showing its draft (drawn into the texture);
   * the X tool's placement ghost is not (it would redraw tiles on every pointer move). */
  private labelEditing(): boolean {
    const u = labelUi(this.editor);
    return !!(u.edit || u.preview);
  }

  /** CPU ms the dirty-tile update may take this frame (the first tile always draws). */
  private updateBudgetMs(): number {
    return Math.max(GLOBE_UPDATE_MIN_MS, Math.min(GLOBE_UPDATE_BUDGET_MS, this.frameMs * GLOBE_UPDATE_FRAME_SHARE));
  }

  /** Hide what the globe texture must not show; returns the restore. */
  private beginPass(): () => void {
    const sc = this.scene;
    const os = sc.overlaySlots;
    // Flat-map furniture and UI: trace images, measure line, pins (projected instead), the grid,
    // and the frame / compass / rhumb lines / scale bar slot (Plan/10 §4.7).
    const slots = [os.traceUnder, os.traceOver, os.measure, os.pins, os.gridUnder, os.gridOver, os.overlays];
    const saved = slots.map((c) => c.visible);
    for (const c of slots) c.visible = false;
    const restores = [sc.objects.beginRegionRender(), sc.regions.beginRegionRender(), sc.overlays.beginRegionRender(), sc.labels.beginRegionRender({ keepDraft: this.labelEditing() })];
    return () => {
      slots.forEach((c, i) => {
        if (!c.destroyed) c.visible = saved[i];
      });
      for (const r of restores) r();
    };
  }

  // ---------------------------------------------------------------------------- dirty sources

  private collectDirty(now: number): void {
    const ed = this.editor;
    const tiles = this.tiles;
    // Raster tiles: every store's 'globe' channel (drained even with no texture, so it never grows).
    for (const [id, store] of ed.raster) {
      if (!store.hasDirty('globe')) continue;
      const keys = store.drain('globe');
      if (!tiles || tiles.full) continue;
      const tws = store.tileWorldSize;
      const land = id === 'land';
      let union: DirtyRect | null = null;
      for (const k of keys) {
        const [tx, ty] = tileCoords(k);
        const r = { x: tx * tws, y: ty * tws, width: tws, height: tws };
        tiles.markImageRect(r, land ? COAST_PAD : 4);
        if (land) union = unionRect(union, r);
      }
      // The coast's rings and glow follow once the distance field has caught up.
      if (union) this.fieldWait.push({ version: store.version, rect: union });
    }
    if (this.fieldWait.length && tiles) {
      const fv = this.scene.fieldVersion;
      this.fieldWait = this.fieldWait.filter((w) => {
        if (fv < w.version && this.scene.fieldMode !== 'none') return true;
        tiles.markImageRect(w.rect, COAST_PAD);
        return false;
      });
    }
    // A label typed in place (or a style slider's preview) is a draft until Enter: follow it into
    // the texture, where it was and where it is (GLB-S1).
    const draft = this.labelEditing() ? vectorDrafts(ed).label : null;
    if (draft !== this.lastLabelDraft) {
      const prev = this.lastLabelDraft;
      this.lastLabelDraft = draft;
      for (const it of [prev, draft]) {
        const r = it ? this.vectorRect('labels', it) : null;
        if (r) this.pendingRects.push(r);
      }
      // Once more after a new font's atlas lands (the draft's layout changes with it).
      const r = draft ? this.vectorRect('labels', draft) : null;
      if (r) this.late.push({ at: now + LATE_REDIRTY_MS[0], rect: r });
    }
    if (this.pendingRects.length) {
      if (tiles) for (const r of this.pendingRects) tiles.markImageRect(r, 0);
      this.pendingRects = [];
    }
    if (this.late.length && tiles) {
      this.late = this.late.filter((l) => {
        if (l.at > now) return true;
        tiles.markImageRect(l.rect, 0);
        return false;
      });
    }
    // Whole-look changes: layers (visibility, order, params), theme, the Look panel's live
    // preview, the canvas size, and registered UI sources.
    const doc = ed.doc;
    const w = this.watched;
    const preview = getLookPreview(ed);
    if (
      !w ||
      w.groups !== doc.groups ||
      w.themeId !== doc.themeId ||
      w.themeOverrides !== doc.themeOverrides ||
      w.background !== doc.background ||
      w.labelPresets !== doc.labelPresets ||
      w.canvasW !== doc.canvas.width ||
      w.canvasH !== doc.canvas.height ||
      w.preview !== preview
    ) {
      this.watched = { groups: doc.groups, themeId: doc.themeId, themeOverrides: doc.themeOverrides, background: doc.background, labelPresets: doc.labelPresets, canvasW: doc.canvas.width, canvasH: doc.canvas.height, preview };
      if (w) tiles?.markAll();
    }
    for (const x of this.watches) {
      const v = x.read();
      if (v !== x.last) {
        x.last = v;
        tiles?.markAll();
      }
    }
  }

  /** Start keeping old bounds of objects and vector items (moves and deletes dirty where the item
   * WAS too). Only once a globe texture exists - flat-only maps pay nothing. */
  private startTracking(): void {
    if (this.tracking) return;
    this.tracking = true;
    const ed = this.editor;
    for (const [layerId, list] of Object.entries(ed.doc.objects)) for (const o of list) this.objBounds.set(`${layerId}/${o.id}`, this.objectRect(o));
    for (const coll of TEXTURE_COLLECTIONS) {
      const items = (ed.doc[coll] ?? []) as Array<{ id: string }>;
      for (const it of items) {
        const r = this.vectorRect(coll, it);
        if (r) this.vecBounds.set(`${coll}:${it.id}`, r);
      }
    }
  }

  private objectRect(o: ObjectDelta['put'][number]): DirtyRect {
    const b = objectAABB(o, this.editor.assets.get(o.asset));
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    const pad = OBJECT_PAD + 0.25 * Math.max(w, h);
    return { x: b.minX - pad, y: b.minY - pad, width: w + 2 * pad, height: h + 2 * pad };
  }

  private vectorRect(coll: VectorCollection, item: unknown): DirtyRect | null {
    try {
      const b = anyItemBounds(coll, item as never, this.editor.vectorIndex.overlayContext);
      if (!Number.isFinite(b.minX + b.minY + b.maxX + b.maxY)) return null;
      return { x: b.minX - VECTOR_PAD, y: b.minY - VECTOR_PAD, width: b.maxX - b.minX + 2 * VECTOR_PAD, height: b.maxY - b.minY + 2 * VECTOR_PAD };
    } catch {
      return null;
    }
  }

  private pushRect(r: DirtyRect): void {
    this.pendingRects.push(r);
    const now = performance.now();
    for (const ms of LATE_REDIRTY_MS) this.late.push({ at: now + ms, rect: r });
    // A long stroke must not grow the late queue without bound.
    if (this.late.length > 4096) this.late.splice(0, this.late.length - 4096);
  }

  private onObjects(layerId: string | null, delta: ObjectDelta | null): void {
    if (!this.tracking) return;
    if (layerId === null || delta === null) {
      this.objBounds.clear();
      this.tracking = false;
      this.startTracking();
      this.tiles?.markAll();
      return;
    }
    if (!globeAvailable(this.editor)) return;
    for (const id of delta.remove) {
      const k = `${layerId}/${id}`;
      const old = this.objBounds.get(k);
      if (old) this.pushRect(old);
      this.objBounds.delete(k);
    }
    for (const o of delta.put) {
      const k = `${layerId}/${o.id}`;
      const old = this.objBounds.get(k);
      if (old) this.pushRect(old);
      const r = this.objectRect(o);
      this.objBounds.set(k, r);
      this.pushRect(r);
    }
  }

  private onVector(coll: VectorCollection | null, delta: VectorDelta | null): void {
    if (!this.tracking) return;
    if (coll === null || delta === null) {
      this.vecBounds.clear();
      this.tracking = false;
      this.startTracking();
      this.tiles?.markAll();
      return;
    }
    if (!TEXTURE_COLLECTIONS.has(coll) || !globeAvailable(this.editor)) return;
    for (const id of delta.remove) {
      const k = `${coll}:${id}`;
      const old = this.vecBounds.get(k);
      if (old) this.pushRect(old);
      this.vecBounds.delete(k);
    }
    for (const it of delta.put) {
      const k = `${coll}:${it.id}`;
      const old = this.vecBounds.get(k);
      if (old) this.pushRect(old);
      const r = this.vectorRect(coll, it);
      if (r) {
        this.vecBounds.set(k, r);
        this.pushRect(r);
      } else this.tiles?.markAll();
    }
  }

  // ---------------------------------------------------------------------------- drawing

  private syncGeometry(w: number, h: number): void {
    const key = `${w}x${h}`;
    if (key === this.geomKey || !this.geometry) return;
    this.geomKey = key;
    const buf = this.geometry.getBuffer('aPosition');
    buf.data = new Float32Array([0, 0, w, 0, w, h, 0, h]);
    buf.update();
  }

  private syncUniforms(app: Application): void {
    const shader = this.shader;
    if (!shader) return;
    const ui = globeUi(this.editor);
    const cam = ui.camera;
    const res = app.renderer.resolution;
    const key = `${cam.version}|${cam.width}x${cam.height}|${res}|${ui.graticule}|${ui.lighting}`;
    if (key === this.uniformKey) return;
    this.uniformKey = key;
    const group = shader.resources.globeUniforms as GlobeUniformGroup;
    const u = group.uniforms;
    const b = cam.basis();
    u.uView[0] = cam.width / 2;
    u.uView[1] = cam.height / 2;
    u.uView[2] = cam.radius();
    u.uView[3] = res;
    u.uEast.set([b.east[0], b.east[1], b.east[2], 0]);
    u.uNorth.set([b.north[0], b.north[1], b.north[2], 0]);
    u.uForward.set([b.forward[0], b.forward[1], b.forward[2], 0]);
    u.uSun[3] = ui.lighting ? 1 : 0;
    u.uOpts[0] = ui.graticule ? 1 : 0;
    group.update();
  }

  /** Pins at their projected tip, constant screen size, faded at the horizon, hidden behind. */
  private syncPins(): void {
    const layer = this.pinLayer;
    if (!layer) return;
    const cam = globeUi(this.editor).camera;
    const { width: W, height: H } = this.editor.doc.canvas;
    const base = PIN_SPRITE_PX / MARKER_TEX_PX;
    let i = 0;
    let faded = 0;
    this.scene.pins.forEachMarker((x, y, src, k, alpha, unexplored) => {
      const hit = cam.imageToScreen(x, y, W, H);
      if (hit.depth <= 0.01) return;
      if (unexplored) faded++;
      let s = this.pinPool[i];
      if (!s) {
        s = new Sprite();
        s.anchor.set(MARKER_ANCHOR.x, MARKER_ANCHOR.y);
        layer.addChild(s);
        this.pinPool.push(s);
      }
      i++;
      if (s.texture !== src.texture) s.texture = src.texture;
      s.position.set(hit.x, hit.y);
      s.scale.set(base * k);
      s.alpha = alpha * Math.min(1, hit.depth / 0.12);
      s.zIndex = hit.y;
      s.visible = true;
    });
    for (let j = i; j < this.pinPool.length; j++) this.pinPool[j].visible = false;
    this.stat.pinsShown = i;
    this.stat.pinsUnexplored = faded;
    // The hovered pin's name, above its marker (the flat view's tag, at the projected tip).
    const tag = this.pinTag;
    if (!tag) return;
    const t = this.scene.pins.tagTarget();
    const hit = t ? cam.imageToScreen(t.x, t.y, W, H) : null;
    if (!t || !hit || hit.depth <= 0.01) {
      tag.c.visible = false;
      return;
    }
    this.pinTagLook = paintPinTag(tag, t.display, this.pinTagLook);
    tag.c.position.set(Math.round(hit.x), Math.round(hit.y - pinTagAbovePx(t.k)));
    tag.c.alpha = Math.min(1, hit.depth / 0.12);
    tag.c.visible = true;
  }

  // ---------------------------------------------------------------------------- surface

  /** After switching, wait for content still loading (art, fonts, textures) and redraw once more
   * when anything was in flight. */
  private async afterContentSettles(): Promise<void> {
    const run = ++this.settleRuns;
    const t0 = performance.now();
    await this.contentSettled();
    if (run !== this.settleRuns || !this.active) return;
    if (performance.now() - t0 > 60) this.tiles?.markAll();
  }

  private async contentSettled(): Promise<void> {
    const sc = this.scene;
    await Promise.all([sc.objects.settled(), sc.labels.settled(), sc.texturePaint.settled(), sc.regions.settled(), sc.paths.settled(), sc.look?.settled()].map((p) => Promise.resolve(p).catch(() => undefined)));
  }

  /** Resolves once the globe shows and its texture reflects everything (tests, automation). */
  async settled(): Promise<void> {
    await this.contentSettled();
    this.tiles?.markAll();
    for (let i = 0; i < 300; i++) {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      if (!globeShown(this.editor)) return;
      if (this.active && this.tiles && !this.tiles.pending) return;
    }
  }

  async screenshot(): Promise<string> {
    const app = this.app;
    if (!app || !this.stage || !this.active) throw new Error('The globe is not showing - run globe.show first.');
    return app.renderer.extract.base64({ target: this.stage, frame: new Rectangle(0, 0, app.screen.width, app.screen.height) });
  }

  stats(): GlobeStats {
    return {
      shown: this.active,
      textureWidth: this.source?.width ?? 0,
      textureHeight: this.source?.height ?? 0,
      dirtyTiles: this.tiles?.size ?? 0,
      tilesDrawn: this.stat.tilesDrawn,
      fullDraws: this.stat.fullDraws,
      lastUpdateMs: this.stat.lastUpdateMs,
      maxUpdateMs: this.stat.maxUpdateMs,
      lastFullMs: this.stat.lastFullMs,
      pinsShown: this.stat.pinsShown,
      pinsUnexplored: this.stat.pinsUnexplored,
      bytes: this.gpuBytes,
      overlays: this.overlays?.stats() ?? null,
    };
  }
}

/** The renderer's largest 2D texture side (8192 when it can't tell). */
function maxTextureSize(renderer: Renderer): number {
  try {
    const gl = (renderer as unknown as { gl?: WebGL2RenderingContext }).gl;
    if (gl) return Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 8192;
    const dev = (renderer as unknown as { gpu?: { device?: { limits?: { maxTextureDimension2D?: number } } } }).gpu?.device;
    return dev?.limits?.maxTextureDimension2D ?? 8192;
  } catch {
    return 8192;
  }
}
