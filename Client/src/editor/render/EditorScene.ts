/** Draws an Editor on the shared engine (Plan/04 §3.4, compositing steps 1-5 for Phase 1):
 * background -> land + coast (atlas) -> paint layers in document order -> grid overlay ->
 * brush cursor. Everything is rebuilt from the Editor's CPU state on a context loss (S4).
 *
 * Per frame it only: copies the camera onto the world render group, compares `editor.doc` by
 * identity to resync layer structure, uploads tiles drained from each layer's 'render' channel,
 * and feeds the governor and frame recorder. React never runs in here (S1).
 *
 * The land's distance field (coast rings/glow) is GPU jump flooding (engine/GpuDistanceField.ts):
 * recomputed in full on the frame a land tile changes, from a CPU coverage grid the scene keeps,
 * so a rebuild just makes a new one and recomputes. If the GPU path is unavailable or fails its
 * startup self-test, the exact CPU worker (distanceField.worker.ts) takes over; its lifetime is
 * the scene's, not one Application's, and a rebuild re-uploads its CPU field copy. */
import { BufferImageSource, Container, Graphics, Matrix, Mesh, MeshGeometry, Rectangle, RenderTexture, Shader, Sprite, TextureSource, UPDATE_PRIORITY, type Application } from 'pixi.js';
import { transfer, wrap, type Remote } from 'comlink';
import { MemoryGovernor, readHeap, type GovernorChange } from '../../engine/MemoryGovernor';
import { FrameRecorder } from '../../engine/frameStats';
import { forceRendererContextLoss } from '../../engine/PixiHost';
import { tileCoords, type SparseMaskTiles } from '../../engine/maskTiles';
import { FIELD_DECODE_FLOAT, FIELD_DECODE_R8 } from '../../engine/shaders/coast';
import { TINT_GL_FRAGMENT, TINT_GL_VERTEX, TINT_WGSL, hexToRgb } from '../../engine/shaders/tint';
import type { DistanceFieldWorkerApi } from '../../engine/distanceField.worker';
import { FIELD_RANGE_WORLD, decodeFieldByte, encodeSignedField, landGridFromTiles } from '../../engine/distanceField';
import { createGpuDistanceField, selfTestGpuField, type FieldBackend, type GpuDistanceField } from '../../engine/GpuDistanceField';
import { coverageFromTiles, jfaField, type Rect } from '../../engine/jfa';
import type { Editor } from '../core/Editor';
import { allLayers } from '../core/document/createDocument';
import type { Layer, MapProjectDoc } from '../core/document/types';
import { SelectionOverlay } from './selectionOverlay';
import { RiverOverlay } from './riverOverlay';
import { ObjectSelectionOverlay } from './objectSelectionOverlay';
import { SubstituteOverlay } from './substituteOverlay';
import { PathEditOverlay } from './pathEditOverlay';
import { LabelToolOverlay } from './labelToolOverlay';
import { TERRAIN_GL_FRAGMENT, TERRAIN_GL_VERTEX, TERRAIN_WGSL } from '../../engine/shaders/terrain';
import { getLookPreview } from '../core/theme/lookPreview';
import { TerrainLook } from './TerrainLook';
import { FreshwaterRenderer } from './FreshwaterRenderer';
import { ElevationRenderer } from './ElevationRenderer';
import { ColourPaintRenderer } from './ColourPaintRenderer';
import { TexturePaintRenderer } from './TexturePaintRenderer';
import { ObjectRenderer } from './ObjectRenderer';
import { PathRenderer } from './PathRenderer';
import { ShapeRenderer } from './ShapeRenderer';
import { OverlayRenderer } from './OverlayRenderer';
import { RegionRenderer } from './RegionRenderer';
import { LabelRenderer } from './LabelRenderer';
import { GridRenderer } from './GridRenderer';
import { TraceRenderer } from './TraceRenderer';
import { MeasureRenderer } from './MeasureRenderer';
import { RevealDraftRenderer } from './RevealDraftRenderer';
import { PinRenderer } from './PinRenderer';
import { WallRenderer } from './WallRenderer';
import { LightRenderer } from './LightRenderer';
import { FilterRenderer } from './FilterRenderer';
import { UnexploredRenderer, type UnexploredExportMode } from './UnexploredRenderer';
import { installWallDetect } from '../io/wallDetect';
import { setCoastFieldProvider } from '../core/vector/coastProvider';
import { suspendVectorDrafts } from '../core/vector/drafts';
import { setScenePicker } from '../core/paint/colourActions';
// Plan/11 UI4 (W14): the tip-shaped and density cursors.
import { CUSTOM_TIP_TOOLS, customDab } from '../core/paint/customBrush';
import { tipContour } from '../core/paint/tipContour';
import { scatterCursorKey, scatterCursorPoints } from '../core/scatter/scatterCursor';
import { SCATTER_TOOL_ID } from '../core/tools/scatterTool';
import { pixiBlendMode, syncBackBuffer } from './blendModes';
import { FloorHider } from './floorHider';
import { ViewHider } from './viewHider';
import { ZoomHider } from './zoomHider';
import { ClimateOverlayRenderer } from './ClimateOverlayRenderer';
import { MagicOverlayRenderer } from './MagicOverlayRenderer';
import { mapViewState } from '../core/view/mapView';
import { GlobeView } from './GlobeView';
import { seamOverhang, seamShifts, type SeamOverhang } from '../core/globe/seamWrap';
import type { Texture as GlobeTexture } from 'pixi.js';

const FIELD_THROTTLE_MS = 300;
/** Land mask px per field texel; the mask is 1:2, so 2 = a 1:4 field (Plan/04 §4.1). Both the
 * GPU field and the CPU fallback use it. 1 (a 1:2 field) would be 4x the texels - ~4x the GPU
 * time (a full 8K pass is already 14-18 ms on the Iris Xe at 1:4) and 4x the seed VRAM - for
 * rings the sub-texel seeds already make smooth at 1:4. Not measured; that arithmetic decided it. */
const FIELD_FACTOR = 2;
/** World px per distance-field texel. */
const FIELD_WORLD_PER_TEXEL = 2 * FIELD_FACTOR;
/** Self-test results per renderer kind, for the page's lifetime: a rebuild doesn't re-test. */
const selfTested = new Map<string, Promise<boolean>>();

export type FieldMode = FieldBackend | 'cpu' | 'none';

/** Dev / e2e switch: localStorage `worldwatcher-field` = 'cpu' forces the worker fallback. */
function readFieldOverride(): string | null {
  try {
    return localStorage.getItem('worldwatcher-field');
  } catch {
    return null;
  }
}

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
  /** Background + layers: what the theme's grade pass (vignette, grading, paper) filters. */
  private lookRoot: Container | null = null;
  /** Theme look on the GPU (Phase 2): shared terrain uniforms, theme textures, grade filter.
   * Survives rebuilds (its bitmaps are the CPU copy); created on the first build. */
  look: TerrainLook | null = null;
  /** Phase 6: the map grid (one shader quad, editor/render/GridRenderer.ts) in gridUnder / gridOver. */
  readonly grid: GridRenderer;
  /** Phase 6: trace images in traceUnder / traceOver (never exported). */
  readonly trace: TraceRenderer;
  /** Phase 6: the measure tool's line in overlaySlots.measure (view-only). */
  readonly measure: MeasureRenderer;
  /** Plan 12 S10 R8: the Reveal / Hide tools' path draft, also in overlaySlots.measure (view-only). */
  readonly revealDraft: RevealDraftRenderer;
  /** Phase 8: atlas pins in overlaySlots.pins (constant screen size; never exported). */
  readonly pins: PinRenderer;
  /** Phase 7: walls + doors and the wall / door tools' chrome (editor-only; never exported). */
  readonly walls: WallRenderer;
  /** Phase 7: live lighting preview (light map) + the light tool's chrome (editor-only; never exported). */
  readonly lights: LightRenderer;
  /** Phase 7: filter layers (night, mist, underwater, vignette, grade) in the look root's effects slot. */
  readonly filters: FilterRenderer;
  /** Plan/10 GLB1: the Unexplored blackout (atlas) in overlaySlots.unexplored - GM veil on screen,
   * opaque when previewing as players; exports pick the mode through `exportUnexplored`. */
  readonly unexplored: UnexploredRenderer;
  /** Plan 12 S4: the climate data maps and the seasons look in overlaySlots.climate (editor-only;
   * never exported - the globe texture does draw it). */
  readonly climate: ClimateOverlayRenderer;
  /** Plan 12 S8: the Magic view's glow (same slot, editor-only, never exported). */
  readonly magic: MagicOverlayRenderer;
  /** Plan/10 GLB2: how a region render draws the Unexplored layer - 'hidden' (default: the GM
   * render and every plain export) or 'player' (the player render, opaque). Set only for the
   * length of a pass, like `exportHiddenLayers` (editor/io/exporter.ts). */
  exportUnexplored: UnexploredExportMode = 'hidden';
  /** Plan/10 GLB5: the Globe view (equirect atlas maps) - its own stage, swapped in while it shows. */
  readonly globe: GlobeView;
  private uninstallWallDetect: (() => void) | null = null;
  private cursor: Graphics | null = null;
  private selectionOverlay: SelectionOverlay | null = null;
  /** The freshwater mask + lake preview (Phase 3); one per build. */
  private fresh: FreshwaterRenderer | null = null;
  /** AU5: hill shading + contours, under freshwater. */
  private elev: ElevationRenderer | null = null;
  private riverOverlay: RiverOverlay | null = null;
  private objectSelectionOverlay: ObjectSelectionOverlay | null = null;
  /** Plan/11 UI4 (W15): the amber badges on substituted stamps. */
  private substituteOverlay: SubstituteOverlay | null = null;
  private pathEditOverlay: PathEditOverlay | null = null;
  private labelToolOverlay: LabelToolOverlay | null = null;
  /** RGBA colour-paint layers (Phase 3); their views' containers hold its quads. */
  private readonly colourPaint: ColourPaintRenderer;
  /** Texture-paint layers (Phase 3, render order 4: the splat shader + material atlas). */
  readonly texturePaint: TexturePaintRenderer;
  /** Placed objects (Phase 4, render order 10) + the object ghost (order 14). */
  readonly objects: ObjectRenderer;
  /** Paths (Phase 5, order 8 + "over symbols" 10.5): chunked strip meshes, in vectorSlots. */
  readonly paths: PathRenderer;
  /** Shapes (Phase 5, order 8 under the paths) + the shape tool's handles, in vectorSlots.shapes. */
  readonly shapes: ShapeRenderer;
  /** Territories (Phase 5, order 9) in vectorSlots.regions + the territory tool's overlay. */
  readonly regions: RegionRenderer;
  /** Labels (Phase 6, order 12): MSDF text meshes in overlaySlots.labels (+ drafts, extra labels). */
  readonly labels: LabelRenderer;
  /** Cartography overlays (Phase 6): boxes in overlaySlots.boxes (11.5), frame / compass / rhumb
   * lines / scale bar in overlaySlots.overlays (13), + the box and Cartography tools' handles. */
  readonly overlays: OverlayRenderer;
  /** Phase 5 render-order slots, re-made on every build (context loss): each vector renderer adds
   * its container to its slot in build(). Shapes and paths share order 8 (shapes under paths),
   * territories are order 9, and paths drawn "over symbols" go above the objects (10.5). */
  readonly vectorSlots = { shapes: new Container(), paths: new Container(), regions: new Container(), pathsOver: new Container() };
  /** Phase 6 render-order slots, re-made on every build like `vectorSlots`; each Phase 6 renderer
   * adds its container to its slot in build():
   * - traceUnder: trace images "under" (world, right above the look root - never graded - and
   *   under the grid, labels and overlays: the map's background and land are opaque, so a trace
   *   below them could never be seen; WD's "below" is below the overlay items too)
   * - gridUnder: the grid when `!aboveObjects` (look root, above territories, under objects)
   * - gridOver: the grid when `aboveObjects` (world, above the graded map, under the labels)
   * - boxes: boxes / cartouches (order 11.5, under their text)
   * - labels: MSDF labels (order 12, Plan/04 §3.4 - above the effects, so never graded)
   * - overlays: frame, compass, rhumb lines, scale bar (order 13)
   * - traceOver: trace images with `above` (over everything the map draws)
   * - measure: the measure tool's line and readout (view-only UI, world space)
   * Export renders the world, so everything here exports except trace + measure, which the
   * export path hides (document/overlays.ts EXPORTED_OVERLAY_KINDS). */
  readonly overlaySlots = {
    traceUnder: new Container(),
    gridUnder: new Container(),
    gridOver: new Container(),
    boxes: new Container(),
    labels: new Container(),
    overlays: new Container(),
    traceOver: new Container(),
    measure: new Container(),
    /** Phase 8: atlas pins (interactive UI, above the labels and overlays; never exported). */
    pins: new Container(),
    /** Plan/10 GLB1: the Unexplored blackout - above labels and overlays (it covers names,
     * compass and frame too), under traceOver / measure / pins. Exported only in 'player' mode. */
    unexplored: new Container(),
    /** Plan 12 S4: the climate data map / seasons look - above the graded map (right over
     * traceUnder), under the grid, boxes and labels. Editor-only: never exported. */
    climate: new Container(),
  };
  /** Phase 8 publish: layer ids a region render draws as hidden (the player render hides the
   * GM-only layers, editor/io/publisher.ts); null = none. Set only for the length of a pass. */
  exportHiddenLayers: ReadonlySet<string> | null = null;
  /** Phase 7 send (editor/io/battlemapSend.ts): the floor a region render draws (null = the
   * active floor). Set only for the length of a pass, like `exportHiddenLayers`. */
  exportFloorId: string | null = null;
  /** Phase 7 send: leave night filters out of a region render (they become the floor's ambient
   * darkness on the play map). Set only for the length of a pass, like `exportHiddenLayers`. */
  get exportSkipNight(): boolean {
    return this.filters.skipNight;
  }
  set exportSkipNight(v: boolean) {
    this.filters.skipNight = v;
  }
  /** Phase 7: more per-layer container sources (walls / lights / filter renderers register here),
   * so floor hiding and `exportHiddenLayers` reach them too. */
  readonly layerContainerSources: ((layerId: string) => readonly (Container | null | undefined)[])[] = [];
  /** Phase 7: hides every off-floor layer (render/floorHider.ts). */
  private readonly floorHider = new FloorHider();
  /** Plan 12 S4: the map views switch's layer hiding (render/viewHider.ts). */
  private readonly viewHider = new ViewHider();
  /** Plan 12 S6 (R2): labels layers thinned out below their `params.minZoom` (render/zoomHider.ts). */
  private readonly zoomHider = new ZoomHider();
  /** Phase 6 renderers' export hooks: each runs before a region render (bring its scene up to
   * date, hide its tool UI) and may return a restore function run afterwards. */
  readonly regionRenderHooks: (() => (() => void) | void)[] = [];
  /** Export option (the export dialog's "include grid" toggle); null = `doc.canvas.grid.exported`. */
  exportGrid: boolean | null = null;
  private views = new Map<string, LayerView>();
  private geometry: MeshGeometry | null = null;
  private emptySource: BufferImageSource | null = null;
  /** What the coast tiles sample as uField: the GPU field's r16float target, or the CPU R8 copy. */
  private fieldSource: TextureSource | null = null;
  private lastDoc: MapProjectDoc | null = null;
  private lastCameraVersion = -1;
  private quality = 1;
  private frameStart = 0;
  private lastFrameAt = 0;
  private gpuTileBytes = 0;
  interacting = () => false;

  // distance field - everything here is CPU state that survives rebuilds
  readonly fieldWidth: number;
  readonly fieldHeight: number;
  /** 'webgpu' / 'webgl2' = GPU jump flooding; 'cpu' = the worker fallback; 'none' = no land. */
  fieldMode: FieldMode = 'none';
  /** Land coverage at field resolution (GPU path's input; re-uploaded whole after a rebuild). */
  private cover: Uint8Array | null = null;
  private gpuField: GpuDistanceField | null = null;
  private gpuTarget: TextureSource | null = null;
  private gpuNeedsRun = false;
  /** When the field channel first went dirty for the run now pending (stroke -> field latency). */
  private fieldDirtyAt = 0;
  /** Last result of the GPU self-test ({ok, maxError}), for the perf harness. */
  fieldSelfTest: { ok: boolean; maxError: number; reason?: string } | null = null;
  // CPU fallback
  private fieldCpu: Uint8Array | null = null;
  private worker: Worker | null = null;
  private fieldApi: Remote<DistanceFieldWorkerApi> | null = null;
  private fieldBusy = false;
  private fieldPending = false;
  private lastFieldAt = 0;
  /** The wrap period the worker's last result used (GLB7). */
  private cpuFieldWrap = 0;
  private fieldIdle: Promise<void> = Promise.resolve();
  /** Last recompute: GPU submit -> done, or the worker's compute time. */
  fieldMs = 0;
  /** `land.version` the field on screen reflects. */
  fieldVersion = -1;
  fieldRuns = 0;
  /** Recent stroke -> field-ready latencies (ms): first dirty frame -> recompute finished. */
  readonly fieldLatency: number[] = [];

  /** Phase 9: the canvas size this scene was built for. A canvas resize swaps every raster store
   * for one of the new size; EditorPage then mounts a fresh scene, and until it does this one
   * draws nothing new (`stale`). */
  readonly builtForCanvas: { width: number; height: number };

  /** The document's canvas is no longer the size this scene was built for (a resize is landing). */
  get stale(): boolean {
    const c = this.editor.doc.canvas;
    return c.width !== this.builtForCanvas.width || c.height !== this.builtForCanvas.height;
  }

  constructor(editor: Editor, gpuBudget: number) {
    this.editor = editor;
    this.gpuBudget = gpuBudget;
    this.builtForCanvas = { width: editor.doc.canvas.width, height: editor.doc.canvas.height };
    this.colourPaint = new ColourPaintRenderer(editor);
    this.texturePaint = new TexturePaintRenderer(editor);
    this.objects = new ObjectRenderer(editor);
    // Unused stamp art may hold up to a quarter of the GPU budget before the LRU drops it (ED4a 3).
    if (gpuBudget > 0) this.objects.setArtBudget(Math.round(gpuBudget / 4));
    this.paths = new PathRenderer(editor);
    this.shapes = new ShapeRenderer(editor);
    this.regions = new RegionRenderer(editor);
    this.labels = new LabelRenderer(editor);
    this.regionRenderHooks.push(() => this.labels.beginRegionRender());
    this.overlays = new OverlayRenderer(editor);
    // Runs before the labels' hook so the scale bars' text is published when the labels sync.
    this.regionRenderHooks.unshift(() => this.overlays.beginRegionRender());
    this.grid = new GridRenderer(editor);
    this.trace = new TraceRenderer(editor);
    this.measure = new MeasureRenderer(editor);
    this.revealDraft = new RevealDraftRenderer(editor);
    this.pins = new PinRenderer(editor);
    this.walls = new WallRenderer(editor);
    this.regionRenderHooks.push(() => this.walls.beginRegionRender()); // walls never export
    this.lights = new LightRenderer(editor);
    this.filters = new FilterRenderer(editor);
    this.globe = new GlobeView(editor, this);
    this.regionRenderHooks.push(() => this.lights.beginRegionRender()); // lights never export
    this.regionRenderHooks.push(() => this.filters.beginRegionRender()); // no lights in night, frozen mist
    this.layerContainerSources.push((id) => this.filters.containersFor(id));
    // Plan/10 GLB1/GLB2: the blackout - left out of a region render unless the pass asks for the
    // player look (the publish's player render).
    this.unexplored = new UnexploredRenderer(editor);
    this.regionRenderHooks.push(() => this.unexplored.beginRegionRender(this.exportUnexplored));
    this.layerContainerSources.push((id) => this.unexplored.containersFor(id));
    // Plan 12 S4: pin groups' containers too (the map views hide pins at render time).
    this.layerContainerSources.push((id) => this.pins.containersFor(id));
    // Plan 12 S4: the climate data maps / seasons (editor-only) and the map views' hiding - a
    // region render (export, minimap, publish) shows the document as the layers have it.
    this.climate = new ClimateOverlayRenderer(editor);
    this.magic = new MagicOverlayRenderer(editor);
    this.regionRenderHooks.push(() => this.magic.beginRegionRender());
    this.regionRenderHooks.push(() => {
      const restore = this.climate.beginRegionRender();
      this.zoomHider.release(this.editor.doc); // Plan 12 S6: exports never thin labels by zoom
      this.viewHider.release(this.editor.doc);
      this.applyFloor(null);
      return restore;
    });
    // The globe texture shows the view: redraw it whole when the overlay or the view changes.
    this.globe.invalidateWhen(() => this.climate.version);
    this.globe.invalidateWhen(() => this.magic.version);
    this.globe.invalidateWhen(() => mapViewState(editor).view);
    this.uninstallWallDetect = installWallDetect(editor, this); // "Detect walls from render"
    // Territory coast snapping reads the live field back on demand (never per frame).
    setCoastFieldProvider(editor, {
      read: async () => {
        const data = await this.fieldReadback();
        // GLB-S3: a globe map's field wraps, and so does the coast traced from it.
        const wrapX = this.fieldWrapX;
        return data ? { data, width: this.fieldWidth, height: this.fieldHeight, worldPerTexel: FIELD_WORLD_PER_TEXEL, ...(wrapX ? { wrapX } : {}) } : null;
      },
    });
    // The eyedropper reads the real composite: one pixel through the whole pipeline.
    setScenePicker(editor, (x, y) => {
      if (!this.app) return null;
      const px = this.renderRegion(Math.floor(x), Math.floor(y), 1, 1);
      return [px[0], px[1], px[2]];
    });
    const land = editor.doc.mode === 'atlas' ? editor.rasterFor('land') : null;
    this.fieldWidth = land ? (land.tilesX * land.tileSize) / FIELD_FACTOR : 1;
    this.fieldHeight = land ? (land.tilesY * land.tileSize) / FIELD_FACTOR : 1;
    if (land) {
      this.cover = new Uint8Array(this.fieldWidth * this.fieldHeight);
      // Everything already painted needs a field before the first coast is drawn.
      land.requeue('field', [...land.keys()]);
      this.fieldMode = 'webgpu'; // provisional: build() settles GPU vs CPU once it has a renderer
      if (readFieldOverride() === 'cpu') this.startCpuField();
    }
  }

  /** The CPU R8 field (fallback only). */
  get field(): Uint8Array | null {
    return this.fieldCpu;
  }

  /** Plan/10 GLB7: a globe map (canvas.projection 'equirect') wraps left-right, so its coast field
   * does too - the period in field texels; 0 = flat. Read per run, so flipping a map to a globe
   * map (same size, no new scene) recomputes the field wrapped. */
  get fieldWrapX(): number {
    const c = this.editor.doc.canvas;
    return c.projection === 'equirect' ? Math.min(this.fieldWidth, Math.round(c.width / FIELD_WORLD_PER_TEXEL)) : 0;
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
    this.look ??= new TerrainLook(doc);
    this.look.build(app);
    this.lookRoot = new Container();
    this.world.addChild(this.lookRoot);
    this.background = new Graphics();
    this.lookRoot.addChild(this.background);
    this.layersRoot = new Container();
    this.lookRoot.addChild(this.layersRoot);
    this.selectionOverlay = new SelectionOverlay(this.editor, app.stage); // lasso (Phase 2), under the cursor
    this.riverOverlay = new RiverOverlay(this.editor, app.stage); // river tool preview (Phase 3)
    this.objectSelectionOverlay = new ObjectSelectionOverlay(this.editor, app.stage); // select/transform gizmo (Phase 4)
    this.substituteOverlay = new SubstituteOverlay(this.editor, app.stage); // W15 badges (screen px: never exported)
    this.pathEditOverlay = new PathEditOverlay(this.editor, app.stage); // path handles / snap hints (Phase 5)
    this.labelToolOverlay = new LabelToolOverlay(this.editor, app.stage); // label gizmo, caret, selection (Phase 6)
    this.cursor = new Graphics();
    app.stage.addChild(this.cursor);

    // The document raster's tile (1024² world px at 1:2). Not "the first layer's store": an RGBA
    // colour layer has its own 1:4 scale (2048² world px per tile).
    const tws = doc.raster.tileSize / doc.raster.scale;
    this.geometry = new MeshGeometry({
      positions: new Float32Array([0, 0, tws, 0, tws, tws, 0, tws]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    this.emptySource = new BufferImageSource({ resource: new Uint8Array(4), width: 2, height: 2, format: 'r8unorm', scaleMode: 'linear' });
    this.buildField(app);
    // Freshwater (Phase 3, render order 7): above the paint layers, inside the look root.
    this.elev = new ElevationRenderer({ editor: this.editor, look: this.look, geometry: this.geometry, empty: this.emptySource, landSource: (key) => this.views.get('land')?.tiles.get(key)?.source ?? null });
    this.lookRoot.addChild(this.elev.container);
    this.fresh = new FreshwaterRenderer({ editor: this.editor, look: this.look, geometry: this.geometry, empty: this.emptySource, landSource: (key) => this.views.get('land')?.tiles.get(key)?.source ?? null });
    this.lookRoot.addChild(this.fresh.container);
    this.fresh.setQuality(this.quality); // a rebuilt scene keeps the Governor quality (ED3a 8)
    // Paths and shapes (Phase 5, order 8), territories (order 9): above freshwater, under objects.
    this.vectorSlots.shapes = new Container({ label: 'shapes' });
    this.vectorSlots.paths = new Container({ label: 'paths' });
    this.vectorSlots.regions = new Container({ label: 'regions' });
    this.vectorSlots.pathsOver = new Container({ label: 'paths-over-objects' });
    this.lookRoot.addChild(this.vectorSlots.shapes, this.vectorSlots.paths, this.vectorSlots.regions);
    // Phase 6 slots (see overlaySlots). gridUnder sits right above the territories.
    const os = this.overlaySlots;
    os.traceUnder = new Container({ label: 'trace-under' });
    os.gridUnder = new Container({ label: 'grid-under-objects' });
    os.gridOver = new Container({ label: 'grid-over-objects' });
    os.boxes = new Container({ label: 'boxes' });
    os.labels = new Container({ label: 'labels' });
    os.overlays = new Container({ label: 'overlays' });
    os.traceOver = new Container({ label: 'trace-over' });
    os.measure = new Container({ label: 'measure' });
    os.pins = new Container({ label: 'pins' });
    this.lookRoot.addChild(os.gridUnder);
    this.world.addChildAt(os.traceUnder, this.world.getChildIndex(this.lookRoot) + 1);
    this.world.addChildAt(os.gridOver, this.world.getChildIndex(os.traceUnder) + 1);
    // Plan 12 S4: the climate overlay between traceUnder and gridOver.
    os.climate = new Container({ label: 'climate' });
    this.world.addChildAt(os.climate, this.world.getChildIndex(os.gridOver));
    this.climate.build(os.climate);
    this.magic.build(os.climate);
    this.world.addChildAt(os.boxes, this.world.getChildIndex(os.gridOver) + 1);
    this.world.addChildAt(os.labels, this.world.getChildIndex(os.boxes) + 1);
    this.world.addChildAt(os.overlays, this.world.getChildIndex(os.labels) + 1);
    this.world.addChildAt(os.traceOver, this.world.getChildIndex(os.overlays) + 1);
    // Plan/10 GLB1: the Unexplored blackout between the overlays and traceOver.
    os.unexplored = new Container({ label: 'unexplored' });
    this.world.addChildAt(os.unexplored, this.world.getChildIndex(os.traceOver));
    this.unexplored.build();
    os.unexplored.addChild(this.unexplored.container);
    app.stage.addChildAt(this.fresh.preview, app.stage.getChildIndex(this.cursor));
    // Objects (Phase 4, render order 10): above freshwater, inside the look root; the ghost
    // (order 14) in world space above the grid.
    this.objects.build(app);
    this.lookRoot.addChild(this.objects.container);
    this.lookRoot.addChild(this.vectorSlots.pathsOver);
    // Phase 7: filter layers (the effects group) above the stamps, under the theme grade.
    this.filters.build(this.lights);
    this.lookRoot.addChild(this.filters.container);
    this.paths.build(app);
    this.vectorSlots.paths.addChild(this.paths.under);
    this.vectorSlots.pathsOver.addChild(this.paths.over);
    this.shapes.build(app, this.vectorSlots.shapes, app.stage);
    this.world.addChildAt(this.objects.ghost, this.world.getChildIndex(os.traceOver) + 1);
    this.regions.build(app);
    this.labels.build(app);
    this.overlaySlots.labels.addChild(this.labels.container);
    this.vectorSlots.regions.addChild(this.regions.container);
    this.world.addChildAt(this.regions.overlay, this.world.getChildIndex(this.objects.ghost) + 1);
    this.world.addChild(this.overlaySlots.measure); // Phase 6: measure line, above every tool overlay
    this.world.addChildAt(os.pins, this.world.getChildIndex(os.measure)); // Phase 8: pins, just under the measure line
    this.overlays.build(app, os.boxes, os.overlays, app.stage);
    // GLB-S3: the slots drawWrapped draws on their own (and one period over) are render groups, so
    // drawing one directly neither converts it mid-frame nor rebuilds the world's instructions.
    for (const c of [this.vectorSlots.shapes, this.vectorSlots.paths, this.vectorSlots.regions, this.vectorSlots.pathsOver, this.objects.container, os.boxes, os.labels, os.unexplored]) c.enableRenderGroup();
    this.grid.build(os.gridUnder, os.gridOver);
    this.trace.build(os.traceUnder, os.traceOver);
    this.measure.build(os.measure);
    this.revealDraft.build(os.measure);
    this.pins.build(app, os.pins);
    this.walls.build(app, os.pins, app.stage); // Phase 7: walls above the pins' slot contents, chrome on the stage
    this.lights.build(app, os.pins); // Phase 7: light handles / rings above the walls
    // RGBA colour paint (Phase 3, render order 5): quads per land tile, clipped to land / sea.
    this.colourPaint.build({ lookUniforms: this.look.tileResources().lookUniforms, empty: this.emptySource, landSource: (key) => this.views.get('land')?.tiles.get(key)?.source ?? null });
    // Texture paint (Phase 3, render order 4): splat quads in each texture layer's container.
    // Clipped to land / water like colour paint: each splat tile binds the land tile under it.
    this.texturePaint.build(app, this.geometry, { lookUniforms: this.look.tileResources().lookUniforms, empty: this.emptySource, landSource: (key) => this.views.get('land')?.tiles.get(key)?.source ?? null });

    // After a loss the GPU has nothing: every tile goes up again.
    for (const store of this.editor.raster.values()) store.markAllDirty();
    this.syncStructure();
    this.globe.build(app); // Plan/10 GLB5: after the flat stage is complete (it keeps a handle on it)
    app.ticker.add(this.onFrameStart, this, UPDATE_PRIORITY.HIGH);
    app.ticker.add(this.onFrameEnd, this, UPDATE_PRIORITY.UTILITY);
  }

  teardown(app: Application): void {
    app.ticker.remove(this.onFrameStart, this);
    app.ticker.remove(this.onFrameEnd, this);
    this.globe.teardown(app); // first: puts the flat stage back so the app destroys it
    this.dropGpuField();
    this.look?.teardown();
    this.fresh?.teardown();
    this.fresh = null;
    this.elev?.teardown();
    this.elev = null;
    this.colourPaint.teardown();
    this.texturePaint.teardown();
    this.objects.teardown();
    this.paths.teardown();
    this.shapes.teardown();
    this.regions.teardown();
    this.labels.teardown();
    this.overlays.teardown();
    this.grid.teardown();
    this.trace.teardown();
    this.measure.teardown();
    this.revealDraft.teardown();
    this.pins.teardown();
    this.walls.teardown();
    this.lights.teardown();
    this.filters.teardown();
    this.unexplored.teardown();
    this.climate.teardown();
    this.magic.teardown();
    this.lookRoot = null;
    this.app = null;
    this.world = null;
    this.cursor = null;
    this.selectionOverlay = null;
    this.riverOverlay = null;
    this.substituteOverlay = null;
    this.objectSelectionOverlay = null;
    this.pathEditOverlay = null;
    this.labelToolOverlay = null;
    this.views.clear();
  }

  dispose(): void {
    setScenePicker(this.editor, null);
    setCoastFieldProvider(this.editor, null);
    this.globe.dispose();
    this.regions.dispose();
    this.labels.dispose();
    this.trace.dispose();
    this.pins.dispose();
    this.walls.dispose();
    this.lights.dispose();
    this.uninstallWallDetect?.();
    this.uninstallWallDetect = null;
    this.objects.dispose();
    this.paths.dispose();
    this.dropGpuField();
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
    if (doc === this.lastDoc || !this.layersRoot || !this.background) return;
    const prev = this.lastDoc;
    this.lastDoc = doc;
    // WebGL back buffer only while an overlay / soft-light blend needs it (ED3a 6).
    syncBackBuffer(this.app?.renderer, doc);

    if (!prev || prev.background !== doc.background || prev.canvas !== doc.canvas) {
      this.background.clear();
      this.background.rect(0, 0, doc.canvas.width, doc.canvas.height).fill(doc.background.colour);
    }

    const layers = allLayers(doc).filter((l) => l.kind === 'land' || l.kind === 'colourPaint' || l.kind === 'texturePaint');
    const wanted = new Set(layers.map((l) => l.id));
    for (const [id, view] of this.views) {
      if (wanted.has(id)) continue;
      view.container.destroy({ children: true });
      for (const t of view.tiles.values()) this.releaseTile(t);
      this.colourPaint.detach(id);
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
        else if (this.colourPaint.owns(layer)) this.colourPaint.attach(layer, view.container);
        // A layer that (re)appears needs all its tiles uploaded.
        this.editor.rasterFor(layer.id).markAllDirty();
      }
      if (isNew || view.layer !== layer) this.applyLayerProps(view, layer);
      view.layer = layer;
      this.layersRoot!.setChildIndex(view.container, index);
    });
    this.texturePaint.sync(this.views);
  }

  private applyLayerProps(view: LayerView, layer: Layer): void {
    view.container.visible = layer.visible;
    // Per-layer blend mode (Phase 3, Plan/03 §3): the paint layer's container composites onto
    // everything drawn before it. Overlay / soft light are Pixi's advanced (filter) modes.
    view.container.blendMode = layer.kind === 'land' ? 'normal' : pixiBlendMode(layer.blend);
    if (this.colourPaint.owns(layer)) {
      this.colourPaint.applyProps(layer);
      return;
    }
    // Paint opacity goes through the tint uniform (one pass, no container alpha buffer).
    if (layer.kind !== 'land') {
      const [r, g, b] = hexToRgb(layer.params.colour);
      for (const t of view.tiles.values()) setTint(t.shader, r, g, b, layer.opacity);
    }
  }

  /** Land is drawn on EVERY tile (the coast shader paints the sea too). */
  private buildLandTiles(view: LayerView): void {
    const land = this.editor.rasterFor('land');
    const tws = land.tileWorldSize;
    const doc = this.editor.doc;
    for (let ty = 0; ty < land.tilesY; ty++) {
      for (let tx = 0; tx < land.tilesX; tx++) {
        // The themeable terrain shader (engine/shaders/terrain.ts; coast.ts is the spike's).
        const shader = Shader.from({
          gl: { vertex: TERRAIN_GL_VERTEX, fragment: TERRAIN_GL_FRAGMENT, name: 'ww-terrain' },
          gpu: { vertex: { entryPoint: 'mainVert', source: TERRAIN_WGSL }, fragment: { entryPoint: 'mainFrag', source: TERRAIN_WGSL }, name: 'ww-terrain' },
          resources: {
            ...this.look!.tileResources(),
            uLand: this.emptySource!,
            uLandSampler: this.emptySource!.style,
            uField: this.fieldSource!,
            uFieldSampler: this.fieldSource!.style,
            coastUniforms: {
              // The field texture covers whole tiles, which can overhang the canvas edge.
              uWorldSize: { value: new Float32Array([this.fieldWidth * FIELD_WORLD_PER_TEXEL, this.fieldHeight * FIELD_WORLD_PER_TEXEL]), type: 'vec2<f32>' },
              uTileOrigin: { value: new Float32Array([tx * tws, ty * tws]), type: 'vec2<f32>' },
              uFieldDecode: { value: new Float32Array(this.fieldMode === 'cpu' ? FIELD_DECODE_R8 : FIELD_DECODE_FLOAT), type: 'vec2<f32>' },
              uQuality: { value: this.quality, type: 'f32' },
            },
          },
        });
        this.look!.track(shader);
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
    if (this.stale) return; // Phase 9 canvas resize: a fresh scene is on its way
    this.syncStructure();
    this.applyCamera();
    this.syncLook();
    this.uploadDirty();
    this.objects.update();
    this.paths.update();
    this.shapes.update();
    this.regions.update();
    this.overlays.update(); // before the labels: it publishes the scale bars' text
    this.labels.update();
    this.grid.update();
    this.trace.update();
    this.measure.update();
    this.revealDraft.update();
    this.pins.update();
    this.walls.update();
    this.lights.update(this.frameStart); // before the filters: night binds the light map
    this.filters.update(this.frameStart);
    this.unexplored.update(); // Plan/10 GLB1
    this.climate.update(); // Plan 12 S4 (a couple of compares while off)
    this.magic.update(); // Plan 12 S8 (one compare while off)
    // Plan 12 S6 (R2): label thinning by zoom runs before AND after the floor / view hiders, so
    // whichever of them releases a container this frame, the others' hide still wins. Nothing but an
    // identity compare unless a labels layer has a `minZoom`.
    this.zoomHider.apply(this.editor.doc, this.editor.camera.zoom, (id) => this.layerContainers(id));
    this.applyFloor(null); // Phase 7: after every renderer's own visibility sync
    this.viewHider.apply(this.editor.doc, mapViewState(this.editor).view, (id) => this.layerContainers(id)); // Plan 12 S4
    this.zoomHider.apply(this.editor.doc, this.editor.camera.zoom, (id) => this.layerContainers(id));
    this.selectionOverlay?.update(this.frameStart);
    this.riverOverlay?.update();
    this.objectSelectionOverlay?.update();
    this.substituteOverlay?.update();
    this.pathEditOverlay?.update();
    this.labelToolOverlay?.update(this.frameStart);
    this.globe.frame(this.frameStart); // Plan/10 GLB5: last - draws the up-to-date world into its texture
  }

  /** Theme look: re-resolved only when the doc or the Look panel's live preview changed; the
   * grade filter follows the world transform so vignette and paper stay in canvas space. */
  private syncLook(): void {
    const look = this.look;
    const root = this.lookRoot;
    const world = this.world;
    if (!look || !root || !world) return;
    const active = look.sync(this.editor.doc, getLookPreview(this.editor));
    if (active !== !!root.filters?.length) root.filters = active && look.filter ? [look.filter] : null;
    // A fixed filter area (the canvas, world px): without it Pixi walks every child's bounds each
    // frame to size the grade pass - 50k stamps made that ~25 ms a frame (Phase 4 perf).
    const { width, height } = this.editor.doc.canvas;
    const fa = root.filterArea;
    if (!fa || fa.width !== width || fa.height !== height) root.filterArea = new Rectangle(0, 0, width, height);
    look.setView(world.position.x, world.position.y, world.scale.x);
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
      if (view.layer.kind === 'texturePaint') continue; // its slot stores drain in texturePaint.upload()
      const store = this.editor.rasterFor(view.layer.id);
      const keys = store.drain('render');
      if (!keys.length) continue;
      if (this.colourPaint.owns(view.layer)) {
        this.colourPaint.upload(view.layer.id, store, keys);
        continue;
      }
      for (const key of keys) this.uploadTile(view, store, key);
    }
    this.texturePaint.upload();
    this.colourPaint.syncLand(); // after the land: colour quads bind the land tile under them
    this.texturePaint.syncLand(); // likewise for the splat tiles' land clip
    this.elev?.update(); // AU5, after the land like freshwater
    this.fresh?.update(); // after the land: freshwater tiles bind the land tile under them
    this.stepField();
  }

  private uploadTile(view: LayerView, store: SparseMaskTiles, key: number): void {
    const data = store.getTileByKey(key);
    let t = view.tiles.get(key);
    if (!data) {
      // Tile removed (erased away by undo, layer cleared).
      if (t) {
        const slot = view.layer.kind === 'land' ? 'uLand' : 'uMask';
        t.shader.resources[slot] = this.emptySource!;
        // The sampler too: releaseTile destroys the source AND its style, and a land mesh still
        // bound to that style fails WebGPU's bind group ("no usable resource for uLandSampler" -
        // an undo that empties a whole land tile, found by the Phase 9 soak).
        t.shader.resources[`${slot}Sampler`] = this.emptySource!.style;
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

  /** Phase 9 `debug.loseContext` / the soak: drop this scene's GPU context on purpose; the
   * PixiHost sees the loss and rebuilds the scene from the document. */
  forceContextLoss(): void {
    forceRendererContextLoss(this.app?.renderer);
  }

  /** 'webgl' | 'webgpu' | 'none' (soak samples). */
  get rendererName(): string {
    return this.app?.renderer.name ?? 'none';
  }

  gpuBytes(): number {
    const texels = this.fieldWidth * this.fieldHeight;
    // GPU field: r16float target + R8 coverage + two u32 seed buffers (+ the half-float staging on WebGPU).
    const field = this.gpuField ? texels * (2 + 1 + 8 + (this.gpuField.backend === 'webgpu' ? 2 : 0)) : (this.fieldCpu?.length ?? 0);
    return this.gpuTileBytes + field + (this.look?.gpuBytes ?? 0) + (this.fresh?.gpuBytes ?? 0) + (this.elev?.gpuBytes ?? 0) + this.colourPaint.gpuBytes + this.texturePaint.gpuBytes() + this.objects.gpuBytes + this.paths.gpuBytes + this.labels.gpuBytes + this.lights.gpuBytes + this.globe.gpuBytes + this.unexplored.gpuBytes + this.climate.gpuBytes;
  }

  onGovernorChange(change: GovernorChange): void {
    this.globe.setGovernorStep(change.step); // Plan/10: the globe texture steps down to 4096 / 2048 wide
    const quality = change.step === 2 || change.step === 3 ? 0 : 1;
    this.texturePaint.setQuality(quality, change.step);
    this.objects.setQuality(change.step);
    if (quality === this.quality) return;
    this.quality = quality;
    this.fresh?.setQuality(quality);
    const land = this.views.get('land');
    if (land) for (const t of land.tiles.values()) (t.shader.resources.coastUniforms as { uniforms: { uQuality: number } }).uniforms.uQuality = quality;
  }

  // ---------------------------------------------------------------------------- field

  /** Called from build(): settle GPU vs CPU for this renderer and make the uField source. */
  private buildField(app: Application): void {
    const land = this.editor.raster.get('land');
    if (this.fieldMode === 'none' || !land || !this.cover) {
      this.fieldSource = this.emptySource;
      return;
    }
    if (this.fieldMode !== 'cpu') {
      const target = new TextureSource({
        width: this.fieldWidth,
        height: this.fieldHeight,
        format: 'r16float',
        scaleMode: 'linear',
        // GLB7: a globe map whose field is exactly one period wide filters across the seam.
        addressModeU: this.fieldWrapX === this.fieldWidth ? 'repeat' : 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        label: 'ww-field',
      });
      const gpu = createGpuDistanceField(app.renderer, target, FIELD_WORLD_PER_TEXEL);
      if (gpu) {
        this.gpuField = gpu;
        this.gpuTarget = target;
        this.fieldSource = target;
        this.fieldMode = gpu.backend;
        gpu.setWrap(this.fieldWrapX);
        // A fresh device has nothing: the whole coverage grid goes up and the field is recomputed
        // before the first frame draws (S4).
        const pending = land.drain('field');
        if (pending.length) coverageFromTiles(land, { cover: this.cover, width: this.fieldWidth, height: this.fieldHeight }, land.tileSize, FIELD_FACTOR, pending);
        gpu.uploadCover(this.cover, { x0: 0, y0: 0, x1: this.fieldWidth, y1: this.fieldHeight });
        this.runGpuField(null);
        this.checkGpuField(app, gpu);
        return;
      }
      target.destroy();
      this.startCpuField();
    }
    this.fieldSource = this.cpuFieldSource();
  }

  /** Run the GPU self-test once per renderer kind; on failure, switch to the CPU worker. */
  private checkGpuField(app: Application, gpu: GpuDistanceField): void {
    let test = selfTested.get(gpu.backend);
    if (!test) {
      test = selfTestGpuField(app.renderer, FIELD_WORLD_PER_TEXEL).then((r) => {
        this.fieldSelfTest = { ok: r.ok, maxError: r.maxError, reason: r.reason };
        if (!r.ok) console.warn(`[field] GPU distance field failed its self-test on ${gpu.backend} (max error ${r.maxError} px${r.reason ? `, ${r.reason}` : ''}); using the CPU worker`);
        return r.ok;
      });
      selfTested.set(gpu.backend, test);
    }
    void test.then((ok) => {
      if (!ok && this.gpuField === gpu) this.fallBackToCpu();
    });
  }

  private dropGpuField(): void {
    this.gpuField?.destroy();
    this.gpuField = null;
    this.gpuTarget?.destroy();
    this.gpuTarget = null;
  }

  /** Point every coast tile at the current field source and its decode. */
  private applyFieldSource(): void {
    const view = this.views.get('land');
    if (!view || !this.fieldSource) return;
    const decode = this.fieldMode === 'cpu' ? FIELD_DECODE_R8 : FIELD_DECODE_FLOAT;
    for (const t of view.tiles.values()) {
      t.shader.resources.uField = this.fieldSource;
      t.shader.resources.uFieldSampler = this.fieldSource.style;
      const group = t.shader.resources.coastUniforms as { uniforms: { uFieldDecode: Float32Array }; update(): void };
      group.uniforms.uFieldDecode[0] = decode[0];
      group.uniforms.uFieldDecode[1] = decode[1];
      group.update();
    }
  }

  private fallBackToCpu(): void {
    this.dropGpuField();
    this.startCpuField();
    if (this.app) {
      this.fieldSource = this.cpuFieldSource();
      this.applyFieldSource();
    }
  }

  private startCpuField(): void {
    const land = this.editor.raster.get('land');
    this.fieldMode = 'cpu';
    if (!land || this.worker) return;
    this.fieldCpu = new Uint8Array(this.fieldWidth * this.fieldHeight).fill(255);
    this.worker = new Worker(new URL('../../engine/distanceField.worker.ts', import.meta.url), { type: 'module' });
    this.fieldApi = wrap<DistanceFieldWorkerApi>(this.worker);
    // The worker mirrors tiles from the 'field' channel, which the GPU path has been draining.
    land.requeue('field', [...land.keys()]);
    this.requestField(true);
  }

  private cpuFieldSource(): BufferImageSource {
    return new BufferImageSource({
      resource: this.fieldCpu!,
      width: this.fieldWidth,
      height: this.fieldHeight,
      format: 'r8unorm',
      scaleMode: 'linear',
      addressModeU: this.fieldWrapX === this.fieldWidth ? 'repeat' : 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
  }

  /** Once per frame (and before an export chunk): bring the field up to date with the land. */
  private stepField(): void {
    const land = this.editor.raster.get('land');
    if (!land) return;
    this.syncFieldAddressMode();
    const dirty = land.hasDirty('field');
    if (dirty && !this.fieldDirtyAt) this.fieldDirtyAt = performance.now();
    if (this.fieldMode === 'cpu') {
      if (dirty) this.requestField();
      else if (this.cpuFieldWrap !== this.fieldWrapX) this.requestField(true);
      return;
    }
    const gpu = this.gpuField;
    if (gpu && gpu.wrapX !== this.fieldWrapX) {
      gpu.setWrap(this.fieldWrapX); // the next run is a full one
      this.gpuNeedsRun = true;
    }
    // Backpressure: never queue a second recompute behind one the GPU hasn't finished.
    if (!gpu || (!dirty && !this.gpuNeedsRun) || gpu.busy) return;
    let rect: Rect | null = null;
    if (dirty) {
      // Every key changed since the last run (the ones skipped while busy included), so the
      // rect is the union of everything the field hasn't seen yet.
      const keys = land.drain('field');
      rect = coverageFromTiles(land, { cover: this.cover!, width: this.fieldWidth, height: this.fieldHeight }, land.tileSize, FIELD_FACTOR, keys);
      if (rect) gpu.uploadCover(this.cover!, rect);
    }
    if (rect || this.gpuNeedsRun) this.runGpuField(this.gpuNeedsRun ? null : rect);
  }

  /** GLB-S3: the field texture filters across the seam (repeat in U) exactly when the map is a
   * globe whose field is one period wide. Set at creation, and re-checked here every frame (one
   * compare) so flipping a map to / from a globe takes effect without a rebuild: the sampler is
   * re-made through the style's change event, which every coast tile's bind group listens to. */
  private syncFieldAddressMode(): void {
    const src = this.fieldSource;
    if (!src || src === this.emptySource) return;
    const want = this.fieldWrapX === this.fieldWidth ? 'repeat' : 'clamp-to-edge';
    if (src.style.addressModeU === want) return;
    src.style.addressModeU = want;
    src.style.update();
  }

  /** `changed` = the coverage rect edited since the last run; null = recompute everything. */
  private runGpuField(changed: Rect | null): void {
    const gpu = this.gpuField;
    const land = this.editor.raster.get('land');
    if (!gpu || !land) return;
    const version = land.version;
    const dirtyAt = this.fieldDirtyAt;
    this.fieldDirtyAt = 0;
    this.gpuNeedsRun = false;
    gpu.run(changed);
    void gpu.done().then((ms) => {
      if (this.gpuField !== gpu) return;
      this.fieldMs = ms;
      this.fieldRuns++;
      this.fieldVersion = Math.max(this.fieldVersion, version);
      if (dirtyAt) this.pushLatency(performance.now() - dirtyAt);
    });
  }

  private pushLatency(ms: number): void {
    this.fieldLatency.push(ms);
    if (this.fieldLatency.length > 512) this.fieldLatency.shift();
  }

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
    const version = land.version;
    const dirtyAt = this.fieldDirtyAt;
    this.fieldDirtyAt = 0;
    const entries: Array<[number, Uint8Array | null]> = land.drain('field').map((k) => [k, land.getTileByKey(k)?.slice() ?? null]);
    try {
      if (entries.length) await api.putTiles(transfer(entries, entries.flatMap(([, d]) => (d ? [d.buffer as ArrayBuffer] : []))));
      const wrapX = this.fieldWrapX;
      const r = await api.compute(land.tilesX, land.tilesY, land.tileSize, FIELD_FACTOR, FIELD_WORLD_PER_TEXEL, wrapX);
      this.cpuFieldWrap = wrapX;
      this.fieldMs = r.ms;
      if (r.rows && this.fieldCpu) {
        const [first, end] = r.rows;
        this.fieldCpu.set(r.field, first * r.width);
        if (this.fieldSource instanceof BufferImageSource && this.fieldSource.resource === this.fieldCpu) this.fieldSource.update(first * r.width, end * r.width);
      }
      this.fieldRuns++;
      this.fieldVersion = Math.max(this.fieldVersion, version);
      if (dirtyAt) this.pushLatency(performance.now() - dirtyAt);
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
      const land = this.editor.raster.get('land');
      const gpu = this.gpuField;
      if (gpu) {
        // Don't wait for a frame: run what's pending now, then wait for the GPU to finish it.
        this.stepField();
        await gpu.done();
        if (this.gpuField !== gpu) continue; // fell back to the CPU meanwhile
        if (!gpu.busy && !this.gpuNeedsRun && !(land && land.hasDirty('field'))) return;
        continue;
      }
      await this.fieldIdle;
      if (!this.fieldBusy && !(land && land.hasDirty('field'))) return;
      if (land && land.hasDirty('field') && !this.fieldBusy) this.fieldIdle = this.runField();
    }
  }

  // ---------------------------------------------------------------------------- field debug (e2e)

  /** GPU ms per recompute, `runs` back to back (perf harness): the whole map, and the region one
   * changed mask tile needs (what a brush stroke costs per frame). */
  async fieldBenchmark(runs = 20): Promise<{ fullMs: number; tileMs: number } | null> {
    const gpu = this.gpuField;
    const land = this.editor.raster.get('land');
    if (!gpu || !land) return null;
    const time = async (changed: Rect | null) => {
      await gpu.done();
      const t0 = performance.now();
      for (let i = 0; i < runs; i++) gpu.run(changed);
      await gpu.done();
      return (performance.now() - t0) / runs;
    };
    const per = land.tileSize / FIELD_FACTOR;
    const cx = Math.floor(this.fieldWidth / 2 / per) * per;
    const cy = Math.floor(this.fieldHeight / 2 / per) * per;
    return { fullMs: await time(null), tileMs: await time({ x0: cx, y0: cy, x1: cx + per, y1: cy + per }) };
  }

  /** The field as signed world px (+ = sea): read back from the GPU, or decoded from the CPU copy. */
  async fieldReadback(): Promise<Float32Array | null> {
    await this.fieldSettled();
    if (this.gpuField) return this.gpuField.readback();
    if (this.fieldCpu) return Float32Array.from(this.fieldCpu, decodeFieldByte);
    return null;
  }

  /** Compare the live field with (a) the exact CPU EDT the worker computes and (b) the TS JFA
   * reference on the same coverage, both in world px over texels within the drawn range. This
   * is how e2e checks the real GPU result (Plan/04 §3.5). `full` first recomputes the whole field
   * (otherwise it is whatever the incremental runs left). Slow (a full CPU EDT): tests only. */
  async fieldCompare(full = false): Promise<{ backend: FieldMode; texels: number; vsEdt: { max: number; mean: number; p99: number }; vsJfa: { max: number; mean: number } | null } | null> {
    const land = this.editor.raster.get('land');
    if (full && this.gpuField) {
      await this.gpuField.done();
      this.gpuNeedsRun = true;
      this.stepField();
    }
    const got = await this.fieldReadback();
    if (!land || !got) return null;
    const w = this.fieldWidth;
    const h = this.fieldHeight;
    const tiles = new Map<number, Uint8Array>();
    for (const [k, t] of land.entries()) tiles.set(k, t);
    const edt = encodeSignedField(landGridFromTiles(tiles, land.tilesX, land.tilesY, land.tileSize, FIELD_FACTOR).grid, w, h, FIELD_WORLD_PER_TEXEL, undefined, this.fieldWrapX);
    const errs: number[] = [];
    let sum = 0;
    for (let i = 0; i < got.length; i++) {
      const want = decodeFieldByte(edt[i]);
      if (Math.abs(want) >= FIELD_RANGE_WORLD - 2 * FIELD_WORLD_PER_TEXEL) continue;
      const e = Math.abs(got[i] - want);
      errs.push(e);
      sum += e;
    }
    errs.sort((a, b) => a - b);
    let vsJfa: { max: number; mean: number } | null = null;
    if (this.cover && this.fieldMode !== 'cpu') {
      const ref = jfaField({ cover: this.cover, width: w, height: h }, FIELD_WORLD_PER_TEXEL, this.fieldWrapX).field;
      let max = 0;
      let s = 0;
      for (let i = 0; i < ref.length; i++) {
        const e = Math.abs(got[i] - ref[i]);
        max = Math.max(max, e);
        s += e;
      }
      vsJfa = { max, mean: s / ref.length };
    }
    return {
      backend: this.fieldMode,
      texels: errs.length,
      vsEdt: { max: errs[errs.length - 1] ?? 0, mean: errs.length ? sum / errs.length : 0, p99: errs[Math.floor(errs.length * 0.99)] ?? 0 },
      vsJfa,
    };
  }

  // ---------------------------------------------------------------------------- cursor & export

  /** The on-canvas cursor, in SCREEN px. `world` is the same point in image px (null off the
   * globe), which is what the two Plan/11 UI4 (W14) cursors need:
   *
   * - a **tip-shaped** cursor for a custom brush - the tip's 50 % alpha outline at the true size
   *   and the rotation the next dab would use (ED9a 4, `core/paint/tipContour.ts`);
   * - a **density** cursor for the scatter brush - the candidate points one dab would place, from
   *   the scatter's own hash, so it is exactly where the trees would go (ED4a 8).
   *
   * Both are memoised: the tip contour per tip (it is in unit coordinates, so one contour serves
   * every size), the scatter points until the pointer crosses a cell or an option changes. */
  drawCursor(p: { x: number; y: number } | null, worldRadius: number, world?: { x: number; y: number } | null): void {
    const g = this.cursor;
    if (!g) return;
    g.clear();
    if (!p) {
      this.scatterCursor = null;
      return;
    }
    const zoom = this.editor.camera.zoom;
    const r = Math.max(1, worldRadius * zoom);
    const tip = world && CUSTOM_TIP_TOOLS.has(this.editor.activeToolId) ? customDab(this.editor, world.x, world.y, worldRadius) : null;
    if (tip) {
      const c = tipContour(tip.tip);
      for (let i = 0; i < c.length; i += 4) {
        // Tip coordinates turn by the dab's angle: (nx, ny) = R(angle) . (u, v).
        const ax = p.x + (c[i] * tip.cos - c[i + 1] * tip.sin) * r;
        const ay = p.y + (c[i] * tip.sin + c[i + 1] * tip.cos) * r;
        const bx = p.x + (c[i + 2] * tip.cos - c[i + 3] * tip.sin) * r;
        const by = p.y + (c[i + 2] * tip.sin + c[i + 3] * tip.cos) * r;
        g.moveTo(ax, ay).lineTo(bx, by);
      }
      g.stroke({ width: 2.5, color: 0x000000, alpha: 0.5 });
      for (let i = 0; i < c.length; i += 4) {
        const ax = p.x + (c[i] * tip.cos - c[i + 1] * tip.sin) * r;
        const ay = p.y + (c[i] * tip.sin + c[i + 1] * tip.cos) * r;
        const bx = p.x + (c[i + 2] * tip.cos - c[i + 3] * tip.sin) * r;
        const by = p.y + (c[i + 2] * tip.sin + c[i + 3] * tip.cos) * r;
        g.moveTo(ax, ay).lineTo(bx, by);
      }
      g.stroke({ width: 1.25, color: 0xffffff, alpha: 0.95 });
      return;
    }
    g.circle(p.x, p.y, r).stroke({ width: 1.5, color: 0xffffff, alpha: 0.95 });
    g.circle(p.x, p.y, r + 1.5).stroke({ width: 1, color: 0x000000, alpha: 0.55 });
    if (world && this.editor.activeToolId === SCATTER_TOOL_ID) this.drawScatterDots(g, world, worldRadius, zoom);
  }

  /** The scatter density dots. Recomputed only when the pointer crosses a candidate cell or the
   * options change (ED4a 8); never more than SCATTER_CURSOR_DOTS of them. */
  private scatterCursor: { key: string; points: Float64Array } | null = null;

  private drawScatterDots(g: Graphics, world: { x: number; y: number }, worldRadius: number, zoom: number): void {
    const ed = this.editor;
    const key = scatterCursorKey(ed, world.x, world.y, worldRadius);
    if (!key) return;
    if (this.scatterCursor?.key !== key) this.scatterCursor = { key, points: scatterCursorPoints(ed, world.x, world.y, worldRadius) };
    const pts = this.scatterCursor.points;
    const cam = ed.camera;
    for (let i = 0; i < pts.length; i += 2) g.circle(pts[i] * zoom + cam.x, pts[i + 1] * zoom + cam.y, 1.6);
    g.fill({ color: 0x000000, alpha: 0.45 });
    for (let i = 0; i < pts.length; i += 2) g.circle(pts[i] * zoom + cam.x, pts[i + 1] * zoom + cam.y, 1.1);
    g.fill({ color: 0xffffff, alpha: 0.9 });
  }

  /** Render one region of the map at 1:1 and read it back (export, Plan/04 §4.4). The on-screen
   * camera is untouched: the world renders through an explicit transform into a texture.
   * `scale` (Phase 7, "Detect walls from render") draws the world scaled; x / y / w / h are then
   * OUTPUT px. */
  renderRegion(x: number, y: number, w: number, h: number, scale = 1): Uint8Array {
    const app = this.app;
    const world = this.world;
    if (!app || !world || this.stale) throw new Error('Graphics are restarting - try the export again in a moment.');
    // Phase 9 (ED5a 3 / ED6a 4): render the document, not a tool's draft or in-place edit.
    const resumeDrafts = suspendVectorDrafts(this.editor);
    try {
      return this.renderRegionInner(app, world, x, y, w, h, scale);
    } finally {
      resumeDrafts?.();
    }
  }

  private renderRegionInner(app: Application, world: Container, x: number, y: number, w: number, h: number, scale: number): Uint8Array {
    this.uploadDirty();
    this.objects.update();
    this.paths.update();
    this.shapes.update();
    this.grid.update();
    const rt = RenderTexture.create({ width: w, height: h, resolution: 1 });
    const savedPos = { x: world.position.x, y: world.position.y };
    const savedScale = world.scale.x;
    const restoreObjects = this.objects.beginRegionRender(); // no ghost; shadows blurred at 1:1
    const restoreRegions = this.regions.beginRegionRender(); // no territory handles or draft
    // Phase 6: the trace image and the measure line never export; the grid only when asked.
    const os = this.overlaySlots;
    const savedVis = [os.traceUnder.visible, os.traceOver.visible, os.measure.visible, os.gridUnder.visible, os.gridOver.visible, os.pins.visible];
    // Phase 8: pins are live UI on the published map (the viewer draws them), never baked in.
    os.traceUnder.visible = os.traceOver.visible = os.measure.visible = os.pins.visible = false;
    if (!(this.exportGrid ?? this.editor.doc.canvas.grid.exported)) os.gridUnder.visible = os.gridOver.visible = false;
    const restores: (() => void)[] = [];
    for (const hook of this.regionRenderHooks) {
      const r = hook();
      if (r) restores.push(r);
    }
    // Phase 8 player render (editor/io/publisher.ts): GM-only layers drawn as if hidden. After
    // the hooks, which may re-sync a layer's own visibility.
    // Phase 7: a floor's send renders that floor, whichever one is shown.
    if (this.exportFloorId) this.applyFloor(this.exportFloorId);
    const hiddenLayers: Container[] = [];
    for (const id of this.exportHiddenLayers ?? []) {
      for (const c of this.layerContainers(id)) if (c?.visible) hiddenLayers.push(c);
    }
    for (const c of hiddenLayers) c.visible = false;
    // Plan/10 GLB-S3: a globe map's renders (its export, the published render the Atlas page wraps
    // round the globe) leave out the vignette - it would darken the seam and the poles. The grade
    // stays, the paper grain is periodic there; the editor's own view keeps everything.
    const globe = this.editor.doc.canvas.projection === 'equirect';
    try {
      world.position.set(-x, -y);
      world.scale.set(scale);
      if (globe) this.look?.setVignetteOff(true);
      this.syncLook(); // the grade pass reads the chunk's transform: vignette in canvas space
      // An explicit `transform` REPLACES the render group's local transform (Pixi
      // RenderGroupSystem), so it must carry the chunk offset: an identity matrix rendered the
      // canvas's top-left chunk for every chunk.
      // GLB7: on a globe map, what crosses the seam is drawn again one period over.
      const shifts = seamShifts(x / scale, (x + w) / scale, this.editor.doc.canvas.width, this.seamOverhang());
      this.drawWrapped(app, world, rt, new Matrix(scale, 0, 0, scale, -x, -y), true, shifts);
      const { pixels } = app.renderer.extract.pixels(rt);
      return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
    } finally {
      world.position.set(savedPos.x, savedPos.y);
      world.scale.set(savedScale);
      this.look?.setVignetteOff(false);
      this.syncLook();
      this.lastCameraVersion = -1;
      restoreObjects();
      restoreRegions();
      [os.traceUnder.visible, os.traceOver.visible, os.measure.visible, os.gridUnder.visible, os.gridOver.visible, os.pins.visible] = savedVis;
      for (const c of hiddenLayers) c.visible = true;
      for (const r of restores) r();
      if (this.exportFloorId) this.applyFloor(null);
      rt.destroy(true);
    }
  }

  /** Phase 9 "Save as stamp" (core/objects/stampFromSelection.ts): ONLY the selected objects -
   * their art, recolours and shadows baked - on transparent, with no terrain, other layers, grid
   * or grade/vignette. `selection` is ids per stamps layer, so a cross-layer selection (Plan/11
   * UI4) saves as one stamp. x / y / w / h are output px of the world at `scale`, like
   * renderRegion. Everything it hides is put back before it returns. */
  renderObjectsOnly(selection: ReadonlyMap<string, ReadonlySet<string>>, x: number, y: number, w: number, h: number, scale = 1): Uint8Array {
    const app = this.app;
    const world = this.world;
    const lookRoot = this.lookRoot;
    if (!app || !world || !lookRoot || this.stale) throw new Error('Graphics are restarting - try again in a moment.');
    this.objects.update();
    const others: string[] = [];
    for (const [layerId, ids] of selection) for (const o of this.editor.objectsOf(layerId)) if (!ids.has(o.id)) others.push(o.id);
    this.objects.setHidden(others);
    this.objects.update();
    const hidden: Container[] = [];
    const hide = (c: Container | null | undefined) => {
      if (c && c.visible) {
        c.visible = false;
        hidden.push(c);
      }
    };
    for (const c of world.children) if (c !== lookRoot) hide(c);
    for (const c of lookRoot.children) if (c !== this.objects.container) hide(c);
    for (const l of allLayers(this.editor.doc)) if (!selection.has(l.id)) for (const c of this.objects.containersFor(l.id)) hide(c);
    const filters = lookRoot.filters;
    lookRoot.filters = null;
    const restoreObjects = this.objects.beginRegionRender(); // no ghost; shadows at 1:1
    const rt = RenderTexture.create({ width: w, height: h, resolution: 1 });
    const savedPos = { x: world.position.x, y: world.position.y };
    const savedScale = world.scale.x;
    try {
      world.position.set(-x, -y);
      world.scale.set(scale);
      app.renderer.render({ container: world, target: rt, clear: true, clearColor: [0, 0, 0, 0], transform: new Matrix(scale, 0, 0, scale, -x, -y) });
      const { pixels } = app.renderer.extract.pixels(rt);
      return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
    } finally {
      world.position.set(savedPos.x, savedPos.y);
      world.scale.set(savedScale);
      this.lastCameraVersion = -1;
      lookRoot.filters = filters ? [...filters] : null;
      restoreObjects();
      for (const c of hidden) c.visible = true;
      this.objects.setHidden(null);
      rt.destroy(true);
    }
  }

  /** Plan/10 GLB5 (render/GlobeView.ts): draw the world straight into GPU textures - no readback,
   * unlike renderRegion. `transform` maps image px to each target's own px (a texture with a
   * frame renders into that sub-rect only). The canvas-space grade (vignette, grading, paper) is
   * left out: it is flat-map framing, not the map. The caller hides what else must not show (its
   * own pass setup) around the call. False when the scene can't draw right now. */
  renderWorldPasses(passes: ReadonlyArray<{ target: GlobeTexture; transform: Matrix; clear: boolean; shifts?: readonly number[] }>): boolean {
    const app = this.app;
    const world = this.world;
    const lookRoot = this.lookRoot;
    if (!app || !world || !lookRoot || this.stale) return false;
    // Disabled, not removed: swapping the filters array would rebuild the world's render
    // instructions twice a pass (50k stamps); a disabled filter is skipped by the FilterSystem.
    const filters = lookRoot.filters ?? [];
    const was = filters.map((f) => f.enabled);
    for (const f of filters) f.enabled = false;
    try {
      for (const p of passes) this.drawWrapped(app, world, p.target, p.transform, p.clear, p.shifts ?? []);
    } finally {
      filters.forEach((f, i) => (f.enabled = was[i]));
      this.lastCameraVersion = -1;
    }
    return true;
  }

  /** GLB-S3 (e2e / perf, "each globe tile draw rebuilds the world container's instructions"):
   * count and time Pixi's instruction rebuilds - the world render group's and every other group's
   * - until the returned `stop()`. Wraps the renderer's RenderGroupSystem._buildInstructions for
   * that long (Pixi internals: a probe, never on in normal use). Null without a renderer. */
  probeRebuilds(): (() => { world: { count: number; ms: number; maxMs: number }; other: { count: number; ms: number; maxMs: number } }) | null {
    type Sys = { _buildInstructions: (group: { root: Container }, r: unknown) => void };
    const sys = (this.app?.renderer as unknown as { renderGroup?: Sys } | undefined)?.renderGroup;
    if (!sys || typeof sys._buildInstructions !== 'function') return null;
    const own = Object.prototype.hasOwnProperty.call(sys, '_buildInstructions');
    const orig = sys._buildInstructions;
    const stats = { world: { count: 0, ms: 0, maxMs: 0 }, other: { count: 0, ms: 0, maxMs: 0 } };
    sys._buildInstructions = (group, r) => {
      const t0 = performance.now();
      orig.call(sys, group, r);
      const ms = performance.now() - t0;
      const s = group.root === this.world ? stats.world : stats.other;
      s.count++;
      s.ms += ms;
      s.maxMs = Math.max(s.maxMs, ms);
    };
    return () => {
      if (own) sys._buildInstructions = orig;
      else delete (sys as Partial<Sys>)._buildInstructions;
      return stats;
    };
  }

  /** Plan/10 GLB7: on a globe map, how far stamps / labels / paths / territories overhang each edge
   * (image px) - null on a flat map. From the spatial indexes, cheap enough to ask per update. */
  seamOverhang(): SeamOverhang | null {
    const c = this.editor.doc.canvas;
    return c.projection === 'equirect' ? seamOverhang(this.editor, c.width) : null;
  }

  /** Draw the world into `target` through `base` (image px -> target px). With `shifts` (image px,
   * GLB7 - see core/globe/seamWrap.ts) the stamps, paths, territories, shapes, boxes and labels are
   * drawn again moved by each shift, so what crosses the seam shows on the other side too. Raster
   * layers and the background are never shifted (their copies are the wrapped shaders' job).
   *
   * GLB-S3: the copies keep the originals' layering. The world is walked in draw order; each
   * shifted slot (shapes, paths, territories, stamps, paths over stamps, boxes, labels) is drawn in
   * place and then once per shift before the next slot, and everything between them in one pass.
   * So a stamp's copy lands under an in-place "over symbols" path, a territory's copy under the
   * stamps, and so on. The shifted slots are render groups (`build`), drawn directly - no
   * visibility toggles, so no instruction rebuilds of the world for them. When the look root's
   * grade is on (an export), its part of the map is composited without it into an intermediate
   * texture and graded once, so the copies are graded exactly like the originals. */
  private drawWrapped(app: Application, world: Container, target: RenderTexture | GlobeTexture, base: Matrix, clear: boolean, shifts: readonly number[]): void {
    const lookRoot = this.lookRoot;
    if (!shifts.length || !lookRoot) {
      app.renderer.render({ container: world, target, clear, transform: base });
      return;
    }
    const os = this.overlaySlots;
    const shifted = (k: number) => new Matrix(base.a, base.b, base.c, base.d, base.tx + k * base.a, base.ty + k * base.b);
    const kids = world.children.slice();
    const saved = kids.map((c) => c.visible);
    const lookKids = lookRoot.children.slice();
    const lookSaved = lookKids.map((c) => c.visible);
    const shiftable = new Set<Container>([this.vectorSlots.shapes, this.vectorSlots.paths, this.vectorSlots.regions, this.objects.container, this.vectorSlots.pathsOver, os.boxes, os.labels]);
    const filters = lookRoot.filters ?? [];
    const filterWas = filters.map((f) => f.enabled);
    const graded = lookRoot.visible && filterWas.some(Boolean);
    // What draws, in order: `look` = inside the look root (under its grade).
    type Unit = { c: Container; look: boolean; direct: boolean };
    const units: Unit[] = [];
    kids.forEach((c, i) => {
      if (!saved[i]) return;
      if (c !== lookRoot) units.push({ c, look: false, direct: shiftable.has(c) || c === os.unexplored });
      else lookKids.forEach((lc, j) => lookSaved[j] && units.push({ c: lc, look: true, direct: shiftable.has(lc) }));
    });
    const draws = (c: Container) => !!(c as Container & { renderPipeId?: string }).renderPipeId || c.children.length > 0;
    let inter: RenderTexture | null = null;
    let interFresh = true;
    let targetFresh = clear;
    let graderDone = !graded;
    const dest = (look: boolean): { t: RenderTexture | GlobeTexture; clear: boolean } => {
      if (look && graded) {
        inter ??= RenderTexture.create({ width: target.width, height: target.height, resolution: 1 });
        const c = interFresh;
        interFresh = false;
        return { t: inter, clear: c };
      }
      const c = targetFresh;
      targetFresh = false;
      return { t: target, clear: c };
    };
    // The look root's part, graded once into the target (after its last unit).
    const flushGrade = () => {
      if (graderDone) return;
      graderDone = true;
      if (!inter) return;
      filters.forEach((f, i) => (f.enabled = filterWas[i]));
      const sprite = new Sprite(inter);
      sprite.filters = filters.slice();
      try {
        const d = dest(false);
        app.renderer.render({ container: sprite, target: d.t, clear: d.clear });
      } finally {
        sprite.filters = null;
        sprite.destroy();
        for (const f of filters) f.enabled = false;
      }
    };
    try {
      for (const f of filters) f.enabled = false;
      let i = 0;
      while (i < units.length) {
        const u = units[i];
        if (!u.look) flushGrade();
        if (u.direct) {
          i++;
          if (!draws(u.c)) continue;
          u.c.visible = true; // saved visible; a run before may have hidden it
          const d = dest(u.look);
          app.renderer.render({ container: u.c, target: d.t, clear: d.clear, transform: base });
          if (shiftable.has(u.c)) for (const k of shifts) app.renderer.render({ container: u.c, target: d.t, clear: false, transform: shifted(k) });
          continue;
        }
        // A run of in-place units on the same side of the grade: one pass through the world.
        const run = new Set<Container>();
        let any = false;
        while (i < units.length && !units[i].direct && units[i].look === u.look) {
          run.add(units[i].c);
          any ||= draws(units[i].c);
          i++;
        }
        if (!any) continue;
        kids.forEach((c, k) => (c.visible = saved[k] && (c === lookRoot ? u.look : run.has(c))));
        if (u.look) lookKids.forEach((c, k) => (c.visible = lookSaved[k] && run.has(c)));
        const d = dest(u.look);
        app.renderer.render({ container: world, target: d.t, clear: d.clear, transform: base });
      }
      flushGrade();
      // Nothing drew at all (everything hidden): still honour the clear.
      if (targetFresh) app.renderer.render({ container: new Container(), target, clear: true });
    } finally {
      filters.forEach((f, i) => (f.enabled = filterWas[i]));
      lookKids.forEach((c, i) => {
        if (!c.destroyed) c.visible = lookSaved[i];
      });
      kids.forEach((c, i) => {
        if (!c.destroyed) c.visible = saved[i];
      });
      (inter as RenderTexture | null)?.destroy(true);
    }
  }

  /** Every container drawing layer `id` (each renderer's `containersFor` + registered sources). */
  layerContainers(id: string): (Container | null | undefined)[] {
    const out: (Container | null | undefined)[] = [this.views.get(id)?.container, ...(this.fresh?.containersFor(id) ?? []), ...(this.elev?.containersFor(id) ?? []), ...this.objects.containersFor(id), ...this.paths.containersFor(id), ...this.shapes.containersFor(id), ...this.regions.containersFor(id), ...this.labels.containersFor(id), ...this.overlays.containersFor(id)];
    for (const src of this.layerContainerSources) out.push(...src(id));
    return out;
  }

  /** Phase 7: show only `floorId`'s layers (null = the editor's active floor). */
  private applyFloor(floorId: string | null): void {
    this.floorHider.apply(this.editor.doc, floorId ?? this.editor.activeFloorId, (id) => this.layerContainers(id));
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
