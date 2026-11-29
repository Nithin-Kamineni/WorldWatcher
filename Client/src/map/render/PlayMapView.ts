/** The play map on the shared Pixi engine (Plan/04 §5, Phase P).
 *
 * Scene graph, mirroring MapCanvas's Konva layers in the same order:
 *
 *   stage  (StageView: scale + position - zoom/pan/fit, the old Konva Stage transform)
 *   ├─ floorA (rotate/flip about the pivot): background, tokens, grid + templates
 *   ├─ visual (no floor transform): the draft template, its label, the ruler
 *   ├─ floorB: fog                       (above tokens and grid, parity L5)
 *   └─ floorC: walls, doors, wall draft  (above fog)
 *
 * It renders ON DEMAND: `invalidate()` schedules one frame; nothing changes, nothing is drawn.
 * A token drag or a draft moves Pixi objects and invalidates - React is not involved (S1).
 * After a context loss `build()` runs again on a fresh Application and redraws everything from
 * the last state, which lives on the CPU (S4). */
import { Container, type Application } from 'pixi.js';
import { FrameRecorder } from '../../engine/frameStats';
import { MemoryGovernor, readHeap } from '../../engine/MemoryGovernor';
import type { PlacedToken } from '../../types/token';
import type { AoEShape } from '../../types/shape';
import type { DoorSegment, FogState, WallSegment } from '../../types/fog';
import type { BackgroundFit } from '../../utils/mapFit';
import { toVisualPoint, type FloorTransform, type StageView } from '../../utils/mapCanvasMath';
import type { StagePoint } from '../../utils/tokenDrag';
import { BackgroundLayer, type BackgroundSource } from './background';
import { FogLayer, type FogBrushPreview } from './fog';
import { OverlayLayer, WallsLayer, type GridSpecInput } from './overlay';
import { TokenLayer } from './tokens';
import { LightingLayer } from './lights';
import { EMPTY_LIGHTING, type FloorLighting } from '../../types/lighting';

export interface PlayMapState {
  background: BackgroundSource | null;
  fit: BackgroundFit | null;
  transform: FloorTransform;
  grid: GridSpecInput;
  tokens: readonly PlacedToken[];
  selectedTokenIds: readonly string[];
  shapes: readonly AoEShape[];
  shapesSelectable: boolean;
  selectedShapeId: string | null;
  fog: FogState;
  visionPolygons: readonly number[][];
  playerPreview: boolean;
  walls: readonly WallSegment[];
  doors: readonly DoorSegment[];
  showWalls: boolean;
  readOnly: boolean;
  /** Phase 7: the floor's lights + ambient darkness (image px / feet; the player view passes the
   * `playerFloor`-filtered one). Omitted = none. */
  lighting?: FloorLighting;
  /** The DM's "Lighting" toggle (default on). */
  lightingEnabled?: boolean;
}

export class PlayMapView {
  readonly recorder = new FrameRecorder(2048);
  readonly governor = new MemoryGovernor();
  view: StageView = { scale: 1, x: 0, y: 0 };
  viewport = { width: 1, height: 1 };
  framesRendered = 0;
  gpuBudget: number;

  private app: Application | null = null;
  private stage: Container | null = null;
  private floors: Container[] = [];
  private background = new BackgroundLayer();
  private tokens = new TokenLayer();
  private overlay = new OverlayLayer();
  private fogLayer = new FogLayer();
  private walls = new WallsLayer();
  private lighting = new LightingLayer();
  private state: PlayMapState | null = null;
  private draft: { shape: AoEShape | null; ruler: { start: StagePoint; end: StagePoint } | null } = { shape: null, ruler: null };
  private brush: FogBrushPreview | null = null;
  private wallDraft: { points: number[] | null; door: boolean } = { points: null, door: false };
  private shapePreview: AoEShape | null = null;
  private dirty = true;
  private raf = 0;
  private lastFrameAt = 0;
  private viewDirty = true;

  constructor(gpuBudget: number) {
    this.gpuBudget = gpuBudget;
    this.background.onChange = () => this.invalidate();
    this.tokens.onChange = () => this.invalidate();
  }

  build(app: Application): void {
    this.app = app;
    this.viewDirty = true;
    // Fresh layers per Application: the old ones were destroyed with it.
    this.background = new BackgroundLayer();
    this.background.onChange = () => this.invalidate();
    this.tokens = new TokenLayer();
    this.tokens.onChange = () => this.invalidate();
    this.overlay = new OverlayLayer();
    this.fogLayer = new FogLayer();
    this.walls = new WallsLayer();
    this.fogLayer.attach(app.renderer);
    this.lighting = new LightingLayer();
    this.lighting.attach(app.renderer);

    const stage = new Container();
    stage.eventMode = 'none';
    app.stage.eventMode = 'none';
    app.stage.addChild(stage);
    this.stage = stage;
    const floorA = new Container();
    // Lighting (Phase 7) darkens the background only: tokens, grid and templates stay readable.
    floorA.addChild(this.background.root, this.lighting.root, this.tokens.root, this.overlay.floor);
    const floorB = new Container();
    floorB.addChild(this.fogLayer.root);
    const floorC = new Container();
    floorC.addChild(this.walls.root);
    stage.addChild(floorA, this.overlay.visual, floorB, floorC);
    this.floors = [floorA, floorB, floorC];
    if (this.state) this.apply(this.state, null);
    this.invalidate();
  }

  teardown(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.app = null;
    this.stage = null;
    this.floors = [];
  }

  dispose(): void {
    this.teardown();
  }

  // ---------------------------------------------------------------------------- inputs

  setState(next: PlayMapState): void {
    const prev = this.state;
    this.state = next;
    if (this.app) this.apply(next, prev);
    this.invalidate();
  }

  setView(view: StageView): void {
    this.view = view;
    this.viewDirty = true;
    this.invalidate();
  }

  setViewport(width: number, height: number): void {
    if (width === this.viewport.width && height === this.viewport.height) return;
    this.viewport = { width: Math.max(1, width), height: Math.max(1, height) };
    this.viewDirty = true;
    this.invalidate();
  }

  setDraft(shape: AoEShape | null, ruler: { start: StagePoint; end: StagePoint } | null): void {
    this.draft = { shape, ruler };
    if (this.app && this.state) this.overlay.setDraft(shape, this.state.grid.size, ruler);
    this.invalidate();
  }

  setFogBrush(preview: FogBrushPreview | null): void {
    this.brush = preview;
    if (this.app && this.state) this.fogLayer.set(this.state.fog, this.state.fit, this.state.visionPolygons, preview, this.state.playerPreview);
    this.invalidate();
  }

  setWallDraft(points: number[] | null, door: boolean): void {
    this.wallDraft = { points, door };
    if (this.app && this.state) this.walls.setDraft(points, door, this.state.fit);
    this.invalidate();
  }

  /** A template being moved/resized with the Select tool, drawn in place of its stored shape. */
  setShapePreview(shape: AoEShape | null): void {
    this.shapePreview = shape;
    if (this.app && this.state) this.syncShapes(this.state);
    this.invalidate();
  }

  dragToken(id: string, x: number, y: number): void {
    this.tokens.setDragPosition(id, x, y);
    this.invalidate();
  }

  endTokenDrag(id: string): void {
    this.tokens.resetPosition(id);
    this.invalidate();
  }

  // ---------------------------------------------------------------------------- apply

  private apply(s: PlayMapState, prev: PlayMapState | null): void {
    const t = s.transform;
    if (!prev || prev.transform.pivot !== t.pivot || prev.transform.rotation !== t.rotation || prev.transform.flippedHorizontal !== t.flippedHorizontal || prev.transform.flippedVertical !== t.flippedVertical || this.viewDirty) {
      for (const f of this.floors) {
        f.pivot.set(t.pivot.x, t.pivot.y);
        f.position.set(t.pivot.x, t.pivot.y);
        f.rotation = ((t.rotation ?? 0) * Math.PI) / 180;
        f.scale.set(t.flippedHorizontal ? -1 : 1, t.flippedVertical ? -1 : 1);
      }
      this.viewDirty = true;
    }
    this.background.setSource(s.background, s.fit);
    this.tokens.setOrientation(!!t.flippedHorizontal, !!t.flippedVertical);
    this.tokens.sync(s.tokens, s.selectedTokenIds, s.readOnly);
    this.overlay.setGrid(s.grid);
    this.syncShapes(s);
    this.overlay.setDraft(this.draft.shape, s.grid.size, this.draft.ruler);
    this.fogLayer.set(s.fog, s.fit, s.visionPolygons, this.brush, s.playerPreview);
    this.walls.set(s.walls, s.doors, s.fit, !s.readOnly && s.showWalls);
    this.walls.setDraft(s.readOnly ? null : this.wallDraft.points, this.wallDraft.door, s.fit);
    this.lighting.set({ lighting: s.lighting ?? EMPTY_LIGHTING, walls: s.walls, doors: s.doors, fit: s.fit, gridSize: s.grid.size, enabled: s.lightingEnabled !== false });
  }

  private syncShapes(s: PlayMapState): void {
    this.overlay.setShapes(s.shapes, {
      selectable: s.shapesSelectable,
      selectedId: s.selectedShapeId,
      gridSize: s.grid.size,
      flipH: !!s.transform.flippedHorizontal,
      flipV: !!s.transform.flippedVertical,
      preview: this.shapePreview,
    });
  }

  // ---------------------------------------------------------------------------- frames

  invalidate(): void {
    this.dirty = true;
    if (!this.raf && this.app) this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (): void => {
    this.raf = 0;
    const app = this.app;
    if (!app || !this.stage || !this.dirty) return;
    this.dirty = false;
    const t0 = performance.now();
    if (this.viewDirty) {
      this.viewDirty = false;
      this.stage.scale.set(this.view.scale);
      this.stage.position.set(this.view.x, this.view.y);
      if (this.state) this.background.update(this.view, this.viewport, this.state.transform);
    }
    this.lighting.prepare(t0);
    app.render();
    // A flickering light keeps frames coming; nothing else does (renders on demand).
    if (this.lighting.animating) this.invalidate();
    const now = performance.now();
    this.recorder.push(this.lastFrameAt ? now - this.lastFrameAt : 16.7, now - t0);
    this.lastFrameAt = now;
    this.framesRendered++;
    const heap = readHeap();
    this.governor.sample({ now, gpuBytes: this.gpuBytes(), gpuBudget: this.gpuBudget, frameMs: now - t0, interacting: false, heapUsed: heap?.used ?? null, heapLimit: heap?.limit ?? null });
  };

  gpuBytes(): number {
    return this.background.gpuBytes;
  }

  // ---------------------------------------------------------------------------- e2e

  /** Every token's centre in CSS px relative to the canvas - what the flow helpers used to read
   * off Konva's node tree. */
  tokenScreenPoints(): Array<{ id: string; x: number; y: number }> {
    const s = this.state;
    if (!s) return [];
    const t = s.transform;
    return s.tokens.map((tok) => {
      const vis = toVisualPoint({ x: tok.x, y: tok.y }, t);
      return { id: tok.id, x: vis.x * this.view.scale + this.view.x, y: vis.y * this.view.scale + this.view.y };
    });
  }

  /** True once the background has real pixels on screen (coarse pyramid tile or full image). */
  backgroundReady(): boolean {
    return this.background.ready;
  }

  /** e2e: an IMAGE-px point (lights, walls) in CSS px relative to the canvas, or null before the
   * background has a fit. */
  imageScreenPoint(x: number, y: number): { x: number; y: number } | null {
    const s = this.state;
    if (!s?.fit) return null;
    const vis = toVisualPoint({ x: s.fit.x + x * s.fit.scale, y: s.fit.y + y * s.fit.scale }, s.transform);
    return { x: vis.x * this.view.scale + this.view.x, y: vis.y * this.view.scale + this.view.y };
  }

  /** e2e: the lighting layer's state. */
  lightingStats(): ReturnType<LightingLayer['stats']> {
    return this.lighting.stats();
  }

  get rendererName(): string {
    return this.app?.renderer.name ?? 'none';
  }
}
