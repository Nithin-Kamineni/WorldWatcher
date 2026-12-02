/** The Atlas viewer's Pixi scene (ED8): read-only, light, on demand.
 *
 *   app.stage
 *   ├─ worldRoot   (camera: scale + position) - the export's pyramid (map/render/background.ts,
 *   │              the play map's own streamer, reused as is)
 *   └─ screenRoot  (camera position only, NO scale) - everything that keeps its screen size:
 *      ├─ maskedRoot (Plan/10 GLB2: masked by the inverse Unexplored mask in player view)
 *      │  ├─ outlines   dashed detail-map outlines + their name plates
 *      │  └─ hoverShape the hovered territory's highlight
 *      ├─ labels     pin labels (decluttered)
 *      ├─ pins       marker sprites, one shared bitmap per look (render/pinTextures.ts)
 *      ├─ travel     Plan 12 S10: the party token, trail and route (render/TravelLayer.ts)
 *      └─ hover      the hovered pin, enlarged, and its label
 *
 * Plan/10 GLB8: on a globe map (`projection: 'equirect'`) `setMode('globe')` hides all of that and
 * shows `AtlasGlobe` (render/AtlasGlobe.ts) instead - the same pins, outlines and mask, projected
 * onto the sphere. The flat scene is kept (not torn down), so switching back is instant.
 *
 * A pan moves two containers. A zoom re-places the screen-space items (500 pins = 500 position
 * writes) and re-runs the label declutter on cached widths. Nothing allocates per frame, and
 * React is not involved: AtlasViewer feeds data by identity and the camera through `setView`.
 * After a context loss `build()` runs again and everything is rebuilt from the CPU-side data. */
import { CanvasSource, CanvasTextMetrics, Container, Graphics, NineSliceSprite, Sprite, Text, TextStyle, Texture, type Application } from 'pixi.js';
import { FrameRecorder } from '../../../engine/frameStats';
import { BackgroundLayer, type BackgroundSource } from '../../../map/render/background';
import { DISPLAY_FONT } from '../../../theme/editorTokens';
import type { PinGlyph } from '../../../editor/core/document/pins';
import { MarkerTextures, type PinVisualState } from './pinTextures';
import { AtlasGlobe, type GlobeMask } from './AtlasGlobe';
import { dashSegments, declutterLabels, labelsAlwaysOn, type DetailOutline, type LabelBox, type Size } from '../viewerMath';
import type { ScreenPlacement } from '../seamless';
import { TravelLayer, type AtlasTravelOverlay } from './TravelLayer';

/** The flat camera in ROOT px (Plan 12 S9: re-rooted - see seamless.ts): screen =
 * (x * scale * aspect + view.x, y * scale + view.y). `aspect` is 1 except inside a globe's child. */
export interface SceneView {
  scale: number;
  x: number;
  y: number;
  aspect?: number;
  /** The map whose px these are (the root). Pins / territories / outlines only draw while the
   * data is for this map, and fade in when it becomes so. */
  rootId?: string;
}

/** Plan 12 S9: one map of the seamless stack - its published render placed on screen. */
export interface SceneStackLayer {
  id: string;
  depth: number;
  source: BackgroundSource | null;
  world: Size;
  /** World px per render px. */
  renderScale: number;
  placement: ScreenPlacement;
  /** 0..1 (the crossfade). */
  alpha: number;
}

/** Plan 12 S9 F18: a layer drawn above the maps and below the pins (the living atlas). */
export interface SceneOverlay {
  root: Container;
  /** The root map's px -> screen, every camera change. */
  place: (p: ScreenPlacement, viewport: Size) => void;
  /** Advance an animation; true = draw another frame. */
  tick?: (nowMs: number) => boolean;
}

interface StackNode {
  layer: SceneStackLayer;
  container: Container;
  bg: BackgroundLayer;
}

export interface ScenePin {
  id: string;
  x: number;
  y: number;
  colour: string;
  glyph: PinGlyph;
  state: PinVisualState;
  label: string;
}

export interface SceneTerritory {
  id: string;
  /** Smoothed outline, world px. */
  outline: number[];
  colour: string;
}

export interface AtlasSceneData {
  world: Size;
  background: BackgroundSource | null;
  /** Render px -> world px (the render may be smaller than the canvas). */
  renderScale: number;
  pins: readonly ScenePin[];
  territories: readonly SceneTerritory[];
  outlines: readonly DetailOutline[];
  /** Plan/10 GLB2 (player view): the Unexplored mask (1:16 PNG, 255 = unexplored). Territory
   * outlines, detail-map outlines and their names are masked out under it; the blackout itself is
   * baked into the player render. Null / absent = nothing hidden. */
  unexplored?: CanvasImageSource & { width: number; height: number } | null;
  /** Plan 12 S9: the map these pins / territories / outlines belong to (the camera's root). */
  rootId?: string;
  /** Plan 12 S9: the page's map (the globe and the plate) when `world` is a detail map's. */
  homeWorld?: Size;
}

export type AtlasViewMode = 'flat' | 'globe';

export interface SceneHover {
  pinId: string | null;
  territoryId: string | null;
  outlineId: string | null;
}

const ROOT_FADE_MS = 260;
const MODE_FADE_MS = 320;
const ANIM_FRAME_MS = 32;
const HOVER_SCALE = 1.22;
const HOVER_MS = 140;
const LABELS_PER_FRAME = 10;

/** The soft shadow under the map plate: one blurred rect, nine-sliced to any size (screen px). */
const SHADOW_PAD = 40;
const SHADOW_SLICE = 56;
let shadowCanvas: HTMLCanvasElement | null = null;
function plateShadowCanvas(): HTMLCanvasElement {
  if (shadowCanvas) return shadowCanvas;
  const c = document.createElement('canvas');
  c.width = c.height = SHADOW_SLICE * 2 + 16;
  const ctx = c.getContext('2d')!;
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(SHADOW_PAD, SHADOW_PAD, c.width - SHADOW_PAD * 2, c.height - SHADOW_PAD * 2);
  shadowCanvas = c;
  return c;
}

interface PinNode {
  pin: ScenePin;
  sprite: Sprite;
}

export class AtlasScene {
  readonly recorder = new FrameRecorder(2048);
  view: SceneView = { scale: 1, x: 0, y: 0 };
  viewport: Size = { width: 1, height: 1 };
  /** The fit scale (labels turn on relative to it). */
  fitScale = 1;
  framesRendered = 0;
  /** performance.now() of the first frame that showed real map pixels (perf: first frame). */
  firstPixelsAt: number | null = null;
  /** Marker size in CSS px (the 24-unit viewBox). */
  markerSize: number;
  labelPx: number;

  private app: Application | null = null;
  private res = 1;
  /** Plan 12 S9: the stacked pyramids (one BackgroundLayer per map, parents first). */
  private worldRoot = new Container();
  private stack = new Map<string, StackNode>();
  private stackLayers: readonly SceneStackLayer[] = [];
  private stackDirty = true;
  /** Root-space items fade in after a re-root (the pins of the map you zoomed into). */
  private rootFadeStart = 0;
  private shownRoot: string | undefined = undefined;
  /** Globe <-> flat crossfade (the hand-over). */
  private modeFadeStart = 0;
  private animOnly = false;
  private overlay: SceneOverlay | null = null;
  private overlayRoot = new Container();
  private shadow: NineSliceSprite | null = null;
  private screenRoot = new Container();
  private outlineG = new Graphics();
  private outlineLabels = new Container();
  private hoverShape = new Graphics();
  /** Outlines, their names and the territory highlight: what the Unexplored mask hides. */
  private maskedRoot = new Container();
  private unexploredSprite: Sprite | null = null;
  private labelLayer = new Container();
  private pinLayer = new Container();
  private hoverLayer = new Container();
  /** Plan 12 S10: the party on the atlas. */
  private travel: TravelLayer;
  private hoverSprite: Sprite | null = null;
  private hoverLabel: Text | null = null;
  private textures = new MarkerTextures();
  private data: AtlasSceneData | null = null;
  private nodes: PinNode[] = [];
  private labelTexts = new Map<string, Text>();
  private labelWidths = new Map<string, number>();
  private keptLabels = new Set<string>();
  private labelStyle: TextStyle;
  private hover: SceneHover = { pinId: null, territoryId: null, outlineId: null };
  private hoverT = 0; // 0..1 animation of the hovered pin
  private hoverStart = 0;
  private dirty = true;
  private viewDirty = true;
  private zoomDirty = true;
  private raf = 0;
  private lastFrameAt = 0;
  private placedScale = -1;
  private placedBase: unknown = null;
  private outlineTexts: Text[] = [];
  /** Plan/10 GLB8: the globe (shown instead of the flat scene in 'globe' mode). */
  readonly globe: AtlasGlobe;
  mode: AtlasViewMode = 'flat';
  private lastGlobeAt = 0;

  constructor(markerSize: number, labelPx: number) {
    this.markerSize = markerSize;
    this.labelPx = labelPx;
    this.labelStyle = new TextStyle({
      fontFamily: DISPLAY_FONT,
      fontSize: labelPx,
      fontWeight: '600',
      fill: '#fbf6ea',
      stroke: { color: '#1d1610', width: Math.max(2, labelPx * 0.22), join: 'round' },
      letterSpacing: 0.2,
    });
    this.travel = new TravelLayer(labelPx);
    this.globe = new AtlasGlobe(this.textures, markerSize, labelPx, this.labelStyle);
    this.globe.onChange = () => this.invalidate();
  }

  /** performance.now() when the first Application was ready (perf breakdown). */
  builtAt: number | null = null;

  build(app: Application): void {
    this.app = app;
    this.builtAt ??= performance.now();
    this.res = app.renderer.resolution;
    this.worldRoot = new Container();
    this.worldRoot.eventMode = 'none';
    this.overlayRoot = new Container();
    this.overlayRoot.eventMode = 'none';
    // The old Application took the containers and tiles with it; the sources reload on demand.
    for (const n of this.stack.values()) n.bg.onChange = () => {};
    this.stack.clear();
    this.stackDirty = true;
    this.screenRoot = new Container();
    this.outlineG = new Graphics();
    this.outlineLabels = new Container();
    this.hoverShape = new Graphics();
    this.maskedRoot = new Container();
    this.unexploredSprite = null;
    this.labelLayer = new Container();
    this.pinLayer = new Container();
    this.hoverLayer = new Container();
    this.travel.rebuild();
    this.hoverSprite = null;
    this.hoverLabel = null;
    this.nodes = [];
    this.labelTexts.clear();
    this.outlineTexts = [];
    app.stage.eventMode = 'none';
    this.maskedRoot.addChild(this.outlineG, this.outlineLabels, this.hoverShape);
    this.screenRoot.addChild(this.maskedRoot, this.labelLayer, this.pinLayer, this.travel.root, this.hoverLayer);
    this.shadow = new NineSliceSprite({
      texture: new Texture({ source: new CanvasSource({ resource: plateShadowCanvas() }) }),
      leftWidth: SHADOW_SLICE,
      rightWidth: SHADOW_SLICE,
      topHeight: SHADOW_SLICE,
      bottomHeight: SHADOW_SLICE,
    });
    this.shadow.eventMode = 'none';
    this.globe.build(app);
    if (this.overlay) this.overlayRoot.addChild(this.overlay.root);
    app.stage.addChild(this.shadow, this.worldRoot, this.overlayRoot, this.screenRoot, this.globe.root);
    this.applyModeVisibility();
    this.placedBase = null;
    if (this.data) this.applyData(this.data, null);
    if (this.mode === 'globe') this.globe.ensureTexture(); // the mode can arrive before the app
    this.viewDirty = this.zoomDirty = true;
    this.invalidate();
  }

  teardown(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    // The Application's destroy takes every display object and texture with it; just forget them.
    for (const n of this.stack.values()) n.bg.onChange = () => {};
    this.stack.clear();
    this.textures.forgetGpu();
    this.globe.teardown();
    this.app = null;
  }

  dispose(): void {
    this.teardown();
    this.globe.dispose();
  }

  /** Plan/10 GLB8: flat map or globe. The flat scene stays built either way. */
  setMode(mode: AtlasViewMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    if (mode === 'globe') {
      this.globe.ensureTexture();
      this.lastGlobeAt = 0;
    } else {
      this.viewDirty = this.zoomDirty = true;
    }
    // Plan 12 S9: a crossfade, never a hard switch (the globe hand-over).
    this.modeFadeStart = this.app ? performance.now() : 0;
    this.applyModeVisibility();
    this.invalidate();
  }

  /** 0..1 progress of the globe <-> flat crossfade (1 = done). */
  private modeFade(now = performance.now()): number {
    if (!this.modeFadeStart) return 1;
    const t = Math.min(1, (now - this.modeFadeStart) / MODE_FADE_MS);
    if (t >= 1) this.modeFadeStart = 0;
    return t;
  }

  private applyModeVisibility(): void {
    const g = this.mode === 'globe';
    const t = this.modeFade();
    const e = t * t * (3 - 2 * t);
    const fading = t < 1;
    this.globe.root.visible = g || fading;
    this.globe.root.alpha = g ? e : 1 - e;
    const flatOn = !g || fading;
    const flatAlpha = g ? 1 - e : e;
    for (const c of [this.worldRoot, this.overlayRoot, this.screenRoot]) {
      c.visible = flatOn;
      c.alpha = flatAlpha;
    }
    if (this.shadow) {
      this.shadow.visible = flatOn && !!this.data?.background;
      this.shadow.alpha = flatAlpha;
    }
  }

  /** Plan 12 S9: the seamless stack - every map on screen, parents first. A new array per camera
   * move is expected (placements change); tiles are requested in the frame. */
  setStack(layers: readonly SceneStackLayer[]): void {
    this.stackLayers = layers;
    this.stackDirty = true;
    this.invalidate();
  }

  /** Plan 12 S9 F18: install / remove the overlay layer (null = none). */
  setOverlay(o: SceneOverlay | null): void {
    if (this.overlay === o) return;
    if (this.overlay) this.overlayRoot.removeChild(this.overlay.root);
    this.overlay = o;
    if (o) this.overlayRoot.addChild(o.root);
    this.stackDirty = true;
    this.invalidate();
  }

  /** The top map's tiles are on screen (perf: first frame; `settled`). */
  private topReady(): boolean {
    for (const n of this.stack.values()) if (n.layer.depth === 0) return n.bg.ready;
    return false;
  }

  /** Has this map real pixels yet? The viewer only re-roots into a map that has. */
  layerReady(id: string): boolean {
    return !!this.stack.get(id)?.bg.ready;
  }

  /** Ids of the maps drawn right now (e2e: what the stack holds). */
  shownLayers(): Array<{ id: string; alpha: number; ready: boolean }> {
    return [...this.stack.values()].filter((n) => n.container.visible).map((n) => ({ id: n.layer.id, alpha: n.container.alpha, ready: n.bg.ready }));
  }

  private syncStack(): void {
    if (!this.app) return;
    const wanted = new Set(this.stackLayers.map((l) => l.id));
    for (const [id, n] of this.stack) {
      if (wanted.has(id)) continue;
      // Only the levels on screen hold tiles: a map let go frees its textures at once.
      n.bg.onChange = () => {};
      n.bg.destroy();
      n.container.destroy({ children: true });
      this.stack.delete(id);
    }
    const vp = this.viewport;
    const covers = (l: SceneStackLayer) => {
      const p = l.placement;
      return p.x <= 0 && p.y <= 0 && p.x + l.world.width * p.sx >= vp.width && p.y + l.world.height * p.sy >= vp.height;
    };
    // A ready, opaque map covering the whole viewport hides every map under it (no tiles asked for).
    let coverDepth = -1;
    for (const l of this.stackLayers) if (l.alpha >= 0.999 && this.stack.get(l.id)?.bg.ready && covers(l)) coverDepth = Math.max(coverDepth, l.depth);
    let order = 0;
    for (const l of this.stackLayers) {
      let n = this.stack.get(l.id);
      if (!n) {
        const container = new Container();
        container.eventMode = 'none';
        const bg = new BackgroundLayer();
        bg.onChange = () => {
          this.stackDirty = true;
          this.invalidate();
        };
        container.addChild(bg.root);
        n = { layer: l, container, bg };
        this.stack.set(l.id, n);
      }
      n.layer = l;
      if (n.container.parent !== this.worldRoot) this.worldRoot.addChildAt(n.container, Math.min(order, this.worldRoot.children.length));
      else if (this.worldRoot.getChildIndex(n.container) !== order) this.worldRoot.setChildIndex(n.container, Math.min(order, this.worldRoot.children.length - 1));
      order++;
      const src = l.source;
      n.bg.setSource(src, src ? this.fitFor(n, src, l.renderScale) : null);
      const p = l.placement;
      const inView = p.x < vp.width && p.y < vp.height && p.x + l.world.width * p.sx > 0 && p.y + l.world.height * p.sy > 0;
      const shown = !!src && l.alpha > 0.003 && l.depth >= coverDepth && inView;
      n.container.visible = shown;
      n.container.alpha = l.alpha;
      n.container.position.set(p.x, p.y);
      n.container.scale.set(p.sx, p.sy);
      // Prefetched (alpha 0, in view): ask for the coarse tiles too, so the fade starts on pixels.
      if (src && inView && l.depth >= coverDepth) {
        const k = l.renderScale;
        n.bg.updateRegion(Math.sqrt(p.sx * p.sy) * k, {
          minX: Math.max(0, -p.x / p.sx / k),
          minY: Math.max(0, -p.y / p.sy / k),
          maxX: Math.min(src.width, (vp.width - p.x) / p.sx / k),
          maxY: Math.min(src.height, (vp.height - p.y) / p.sy / k),
        });
      }
    }
    // The plate's shadow sits under the top map.
    const top = this.stackLayers.find((l) => l.depth === 0);
    if (this.shadow) {
      const on = !!top?.source && this.worldRoot.visible;
      this.shadow.visible = on;
      if (top && on) {
        const p = top.placement;
        this.shadow.position.set(p.x - SHADOW_PAD, p.y - SHADOW_PAD);
        this.shadow.width = top.world.width * p.sx + SHADOW_PAD * 2;
        this.shadow.height = top.world.height * p.sy + SHADOW_PAD * 2;
      }
    }
  }

  private fits = new WeakMap<StackNode, { src: BackgroundSource; k: number; fit: { scale: number; x: number; y: number; imageWidth: number; imageHeight: number } }>();
  /** One fit object per (source, scale): `setSource` diffs by identity. */
  private fitFor(n: StackNode, src: BackgroundSource, k: number) {
    const cur = this.fits.get(n);
    if (cur && cur.src === src && cur.k === k) return cur.fit;
    const fit = { scale: k, x: 0, y: 0, imageWidth: src.width, imageHeight: src.height };
    this.fits.set(n, { src, k, fit });
    return fit;
  }

  /** The root map's px -> screen. */
  rootPlacement(): ScreenPlacement {
    const v = this.view;
    return { sx: v.scale * (v.aspect ?? 1), sy: v.scale, x: v.x, y: v.y };
  }

  /** Screen px per root px along x (the camera may be anisotropic, see SceneView). */
  private get sx(): number {
    return this.view.scale * (this.view.aspect ?? 1);
  }

  // ------------------------------------------------------------------------------ inputs

  setData(next: AtlasSceneData): void {
    const prev = this.data;
    this.data = next;
    if (this.app) this.applyData(next, prev);
    // New root-space items (a re-root's pins) are placed in the next frame, camera moved or not.
    this.viewDirty = this.zoomDirty = true;
    this.invalidate();
  }

  /** Plan 12 S10: the party token, trail and route (null = none). Placed in the next frame. */
  setTravel(next: AtlasTravelOverlay | null): void {
    this.travel.setData(next);
    this.viewDirty = this.zoomDirty = true;
    this.invalidate();
  }

  setView(view: SceneView): void {
    if (view.scale !== this.view.scale || (view.aspect ?? 1) !== (this.view.aspect ?? 1)) this.zoomDirty = true;
    this.view = view;
    this.viewDirty = true;
    this.invalidate();
  }

  setViewport(width: number, height: number, fitScale: number): void {
    this.fitScale = fitScale;
    if (width === this.viewport.width && height === this.viewport.height) return;
    this.viewport = { width: Math.max(1, width), height: Math.max(1, height) };
    this.viewDirty = this.zoomDirty = true;
    this.invalidate();
  }

  setHover(h: SceneHover): void {
    const pinChanged = h.pinId !== this.hover.pinId;
    const other = h.territoryId !== this.hover.territoryId || h.outlineId !== this.hover.outlineId;
    if (!pinChanged && !other) return;
    this.hover = h;
    if (pinChanged) {
      this.hoverT = 0;
      this.hoverStart = performance.now();
      this.syncHoverPin();
    }
    if (other) {
      this.drawHoverShape();
      this.drawOutlines();
    }
    this.globe.setHover(h.pinId, h.territoryId, h.outlineId);
    this.invalidate();
  }

  invalidate(): void {
    this.dirty = true;
    this.animOnly = false;
    if (!this.raf && this.app) this.raf = requestAnimationFrame(this.frame);
  }

  // ------------------------------------------------------------------------------ data

  private applyData(next: AtlasSceneData, prev: AtlasSceneData | null): void {
    // The flat maps are the stack (setStack); `background` feeds the globe and the plate shadow.
    if (this.placedBase !== next.background) {
      this.placedBase = next.background;
      this.viewDirty = true;
    }
    this.globe.setSource(next.background, next.homeWorld ?? next.world);
    if (this.mode === 'globe') this.globe.ensureTexture();
    this.globe.setPins(next.pins);
    if (next.outlines !== prev?.outlines || next.territories !== prev?.territories) this.globe.setOutlines(next.outlines, next.territories);
    if (next.pins !== prev?.pins || this.nodes.length !== next.pins.length) this.rebuildPins(next.pins);
    if (next.outlines !== prev?.outlines) this.zoomDirty = true;
    if (next.territories !== prev?.territories) this.drawHoverShape();
    if (next.unexplored !== prev?.unexplored || (!!next.unexplored && !this.unexploredSprite)) this.applyUnexplored(next.unexplored ?? null);
  }

  private rebuildPins(pins: readonly ScenePin[]): void {
    // Lower pins draw in front (a map convention: their heads overlap the ones above).
    const sorted = pins.slice().sort((a, b) => a.y - b.y || (a.id < b.id ? -1 : 1));
    const byId = new Map(this.nodes.map((n) => [n.pin.id, n]));
    const nodes: PinNode[] = [];
    this.pinLayer.removeChildren();
    for (const p of sorted) {
      const { texture, bitmap } = this.textures.get(p.colour, p.glyph, p.state, this.markerSize, this.res);
      let node = byId.get(p.id);
      if (node) {
        byId.delete(p.id);
        node.pin = p;
        if (node.sprite.texture !== texture) node.sprite.texture = texture;
      } else {
        const sprite = new Sprite(texture);
        sprite.eventMode = 'none';
        node = { pin: p, sprite };
      }
      node.sprite.anchor.set(bitmap.anchorX, bitmap.anchorY);
      node.sprite.width = bitmap.cssW;
      node.sprite.height = bitmap.cssH;
      this.pinLayer.addChild(node.sprite);
      nodes.push(node);
    }
    for (const gone of byId.values()) gone.sprite.destroy();
    // Labels whose text changed (a live name arrived) are rebuilt.
    const live = new Map(sorted.map((p) => [p.id, p.label]));
    for (const [id, t] of this.labelTexts) {
      if (live.get(id) !== t.text) {
        t.destroy();
        this.labelTexts.delete(id);
      }
    }
    this.nodes = nodes;
    this.zoomDirty = true;
    this.syncHoverPin();
  }

  /** Plan/10 GLB2: hide outlines, names and the territory highlight under the Unexplored mask -
   * a sprite mask made from its inverse (alpha = explored), in screen space like what it masks. */
  private applyUnexplored(img: (CanvasImageSource & { width: number; height: number }) | null): void {
    if (this.unexploredSprite) {
      this.maskedRoot.mask = null;
      this.unexploredSprite.destroy(true);
      this.unexploredSprite = null;
    }
    this.globe.setMask(null);
    if (!img || !img.width || !img.height || typeof document === 'undefined') return;
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height);
    const px = d.data;
    const globeMask: GlobeMask = { data: new Uint8Array(c.width * c.height), width: c.width, height: c.height };
    for (let i = 0, j = 0; i < px.length; i += 4, j++) globeMask.data[j] = px[i];
    this.globe.setMask(globeMask);
    for (let i = 0; i < px.length; i += 4) {
      const keep = 255 - px[i];
      px[i] = px[i + 1] = px[i + 2] = 255;
      px[i + 3] = keep;
    }
    ctx.putImageData(d, 0, 0);
    const sprite = new Sprite(new Texture({ source: new CanvasSource({ resource: c, scaleMode: 'linear' }) }));
    sprite.eventMode = 'none';
    // In the display list (so its transform updates); as a mask it is not drawn itself.
    this.screenRoot.addChildAt(sprite, 0);
    this.maskedRoot.mask = sprite;
    this.unexploredSprite = sprite;
    this.zoomDirty = true;
    this.viewDirty = true;
  }

  // ------------------------------------------------------------------------------ frames

  private frame = (): void => {
    this.raf = 0;
    const app = this.app;
    if (!app || !this.dirty) return;
    const t0 = performance.now();
    // Plan 12 S9 F18: a frame wanted only by the living atlas runs at ~30 fps, not the panel's 240.
    if (this.animOnly && t0 - this.lastFrameAt < ANIM_FRAME_MS) {
      this.raf = requestAnimationFrame(this.frame);
      return;
    }
    this.dirty = false;
    this.animOnly = false;
    const v = this.view;
    const fadingMode = this.modeFadeStart > 0;
    if (fadingMode) {
      this.applyModeVisibility();
      if (this.modeFadeStart > 0) this.dirty = true;
      this.viewDirty = true;
    }
    if (this.mode === 'globe' || fadingMode) {
      const dt = this.lastGlobeAt ? t0 - this.lastGlobeAt : 16.7;
      this.lastGlobeAt = t0;
      if (this.globe.update(this.viewport, dt, this.fitScale)) this.dirty = true;
      else this.lastGlobeAt = 0;
    }
    if (this.mode === 'flat' || fadingMode) {
      if (this.viewDirty || this.stackDirty) {
        this.stackDirty = false;
        this.syncStack();
        this.overlay?.place(this.rootPlacement(), this.viewport);
      }
      if (this.viewDirty) {
        this.viewDirty = false;
        // Whole device pixels keep the markers and labels crisp while panning.
        this.screenRoot.position.set(Math.round(v.x * this.res) / this.res, Math.round(v.y * this.res) / this.res);
        if (this.zoomDirty || this.placedScale !== v.scale) {
          this.zoomDirty = false;
          this.placedScale = v.scale;
          this.placeAll();
        }
        this.cullLabels();
        this.travel.syncVisible(v.rootId);
      }
      // Plan 12 S9: root-space items belong to one map. After a re-root they wait for that map's
      // data, then fade in (the world's names give way to the kingdom's).
      const match = !this.data?.rootId || !v.rootId || this.data.rootId === v.rootId;
      if (match && this.shownRoot !== v.rootId) {
        const first = this.shownRoot === undefined;
        this.shownRoot = v.rootId;
        this.rootFadeStart = first ? 0 : t0;
      }
      if (!match) this.screenRoot.alpha = 0;
      else if (this.rootFadeStart) {
        const t = Math.min(1, (t0 - this.rootFadeStart) / ROOT_FADE_MS);
        this.screenRoot.alpha = t * (2 - t);
        if (t < 1) this.dirty = true;
        else this.rootFadeStart = 0;
      } else if (!fadingMode) this.screenRoot.alpha = 1;
      if (this.overlay?.tick?.(t0) && !this.dirty) {
        this.dirty = true;
        this.animOnly = true;
      }
    }
    // Hover animation (ease-out), a few frames only.
    if (this.mode === 'flat' && this.hoverSprite && this.hoverT < 1) {
      this.hoverT = Math.min(1, (performance.now() - this.hoverStart) / HOVER_MS);
      this.placeHover();
      if (this.hoverT < 1) this.dirty = true;
    }
    app.render();
    const now = performance.now();
    if (this.firstPixelsAt === null && this.topReady()) this.firstPixelsAt = now;
    this.recorder.push(this.lastFrameAt ? now - this.lastFrameAt : 16.7, now - t0);
    this.lastFrameAt = now;
    this.framesRendered++;
    if (this.dirty) this.raf = requestAnimationFrame(this.frame);
  };

  /** Re-place every screen-space item for the current zoom. */
  private placeAll(): void {
    const s = this.view.scale;
    const r = this.res;
    for (const n of this.nodes) n.sprite.position.set(Math.round(n.pin.x * this.sx * r) / r, Math.round(n.pin.y * s * r) / r);
    const m = this.unexploredSprite;
    if (m && this.data) {
      // World px per mask px (16 at the default 1:2 raster), so the mask lines up with the render.
      const per = Math.max(1, Math.round(this.data.world.width / m.texture.width));
      m.position.set(0, 0);
      m.width = m.texture.width * per * this.sx;
      m.height = m.texture.height * per * s;
    }
    this.layoutLabels();
    this.placeHover();
    this.drawHoverShape();
    this.drawOutlines();
    this.travel.place(this.sx, s, r);
  }

  private labelWidth(text: string): number {
    let w = this.labelWidths.get(text);
    if (w === undefined) {
      w = CanvasTextMetrics.measureText(text, this.labelStyle).width;
      this.labelWidths.set(text, w);
    }
    return w;
  }

  private labelOffset(): { dx: number; dy: number } {
    // To the right of the marker's head.
    return { dx: this.markerSize * 0.42, dy: -this.markerSize * 0.62 };
  }

  /** Which labels show at this zoom: all (decluttered) past the threshold, else none (the
   * hovered one is drawn by the hover layer). */
  private layoutLabels(): void {
    const on = labelsAlwaysOn(this.view.scale, this.fitScale);
    if (!on) {
      this.keptLabels = new Set();
      for (const t of this.labelTexts.values()) t.visible = false;
      return;
    }
    const s = this.view.scale;
    const { dx, dy } = this.labelOffset();
    const h = this.labelPx * 1.25;
    const boxes: LabelBox[] = [];
    const m = this.markerSize;
    for (const n of this.nodes) {
      const p = n.pin;
      const x = p.x * this.sx;
      const y = p.y * s;
      // Markers are obstacles that always win: a label never covers another pin.
      boxes.push({ id: `#${p.id}`, x: x - m * 0.34, y: y - m * 0.95, w: m * 0.68, h: m * 0.95, priority: 0, fixed: true });
      // Only live names are always-on; unlinked / missing pins say so on hover.
      if (!p.label || p.state !== 'ok') continue;
      boxes.push({ id: p.id, x: x + dx, y: y + dy - h / 2, w: this.labelWidth(p.label), h, priority: p.y });
    }
    const kept = declutterLabels(boxes, 2);
    for (const id of kept) if (id.startsWith('#')) kept.delete(id);
    this.keptLabels = kept;
  }

  /** Labels in or near the viewport get (lazily created) Text objects; the rest are hidden. */
  private cullLabels(): void {
    const v = this.view;
    const s = v.scale;
    const { dx, dy } = this.labelOffset();
    const margin = 64;
    const r = this.res;
    for (const t of this.labelTexts.values()) t.visible = false;
    if (!this.keptLabels.size) return;
    // Rasterising a label costs ~0.3-1 ms: create at most a few per frame, the rest next frame.
    let budget = LABELS_PER_FRAME;
    for (const n of this.nodes) {
      const p = n.pin;
      if (!this.keptLabels.has(p.id) || p.id === this.hover.pinId) continue;
      const px = p.x * this.sx + v.x;
      const py = p.y * s + v.y;
      if (px < -margin - 400 || py < -margin || px > this.viewport.width + margin || py > this.viewport.height + margin) continue;
      let t = this.labelTexts.get(p.id);
      if (!t) {
        if (budget-- <= 0) {
          this.viewDirty = true;
          this.dirty = true;
          continue;
        }
        t = new Text({ text: p.label, style: this.labelStyle, resolution: r });
        t.anchor.set(0, 0.5);
        t.eventMode = 'none';
        this.labelLayer.addChild(t);
        this.labelTexts.set(p.id, t);
      }
      t.position.set(Math.round((p.x * this.sx + dx) * r) / r, Math.round((p.y * s + dy) * r) / r);
      t.visible = true;
    }
  }

  private syncHoverPin(): void {
    const id = this.hover.pinId;
    const node = id ? this.nodes.find((n) => n.pin.id === id) : undefined;
    for (const n of this.nodes) n.sprite.visible = n !== node;
    if (!node) {
      this.hoverSprite?.destroy();
      this.hoverLabel?.destroy();
      this.hoverSprite = null;
      this.hoverLabel = null;
      this.hoverLayer.removeChildren();
      return;
    }
    if (!this.hoverSprite) {
      this.hoverSprite = new Sprite(node.sprite.texture);
      this.hoverSprite.eventMode = 'none';
      this.hoverLayer.addChild(this.hoverSprite);
    }
    this.hoverSprite.texture = node.sprite.texture;
    this.hoverSprite.anchor.copyFrom(node.sprite.anchor);
    if (!this.hoverLabel) {
      this.hoverLabel = new Text({ text: node.pin.label, style: this.labelStyle, resolution: this.res });
      this.hoverLabel.anchor.set(0, 0.5);
      this.hoverLabel.eventMode = 'none';
      this.hoverLayer.addChild(this.hoverLabel);
    } else if (this.hoverLabel.text !== node.pin.label) this.hoverLabel.text = node.pin.label;
    this.cullLabels();
    this.placeHover();
  }

  private placeHover(): void {
    const id = this.hover.pinId;
    const node = id ? this.nodes.find((n) => n.pin.id === id) : undefined;
    if (!node || !this.hoverSprite) return;
    const e = 1 - (1 - this.hoverT) ** 3;
    const k = 1 + (HOVER_SCALE - 1) * e;
    const s = this.view.scale;
    const base = this.textures.get(node.pin.colour, node.pin.glyph, node.pin.state, this.markerSize, this.res).bitmap;
    this.hoverSprite.position.set(node.pin.x * this.sx, node.pin.y * s);
    this.hoverSprite.width = base.cssW * k;
    this.hoverSprite.height = base.cssH * k;
    if (this.hoverLabel) {
      const { dx, dy } = this.labelOffset();
      this.hoverLabel.position.set(Math.round(node.pin.x * this.sx + dx * k + 2), Math.round(node.pin.y * s + dy * k));
      this.hoverLabel.alpha = e;
    }
  }

  private drawHoverShape(): void {
    const g = this.hoverShape;
    g.clear();
    const id = this.hover.territoryId;
    const t = id ? this.data?.territories.find((x) => x.id === id) : undefined;
    if (!t || t.outline.length < 6) return;
    const s = this.view.scale;
    const pts = new Array<number>(t.outline.length);
    for (let i = 0; i < t.outline.length; i++) pts[i] = t.outline[i] * (i % 2 ? s : this.sx);
    const colour = parseInt(t.colour.slice(1), 16) || 0xffffff;
    g.poly(pts, true).fill({ color: colour, alpha: 0.14 });
    g.poly(pts, true).stroke({ color: 0x000000, alpha: 0.35, width: 4.5, join: 'round' });
    g.poly(pts, true).stroke({ color: colour, alpha: 0.95, width: 2.2, join: 'round' });
  }

  private drawOutlines(): void {
    const g = this.outlineG;
    g.clear();
    for (const t of this.outlineTexts) t.destroy();
    this.outlineTexts = [];
    this.outlineLabels.removeChildren();
    const list = this.data?.outlines ?? [];
    if (!list.length) return;
    const s = this.view.scale;
    for (const o of list) {
      const hot = o.projectId === this.hover.outlineId;
      const pts = o.points.map((v, i) => v * (i % 2 ? s : this.sx));
      if (hot) g.poly(pts, true).fill({ color: 0xfff3d6, alpha: 0.1 });
      const dashes = dashSegments(pts, 9, 6);
      // Dark under-stroke then a light dash: reads on any terrain.
      for (const [ax, ay, bx, by] of dashes) g.moveTo(ax, ay).lineTo(bx, by);
      g.stroke({ color: 0x1d1610, alpha: hot ? 0.85 : 0.6, width: hot ? 4.5 : 3.5, cap: 'round' });
      for (const [ax, ay, bx, by] of dashes) g.moveTo(ax, ay).lineTo(bx, by);
      g.stroke({ color: hot ? 0xffe2a8 : 0xfbf6ea, alpha: 0.95, width: hot ? 2.2 : 1.6, cap: 'round' });
      // Name plate at the top-left corner of the outline's bounds.
      let minX = Infinity;
      let minY = Infinity;
      for (let i = 0; i < pts.length; i += 2) {
        if (pts[i] < minX) minX = pts[i];
        if (pts[i + 1] < minY) minY = pts[i + 1];
      }
      const t = new Text({
        text: o.name,
        style: { ...this.labelStyle, fontSize: Math.round(this.labelPx * 0.92), fontStyle: 'italic', fill: hot ? '#ffe2a8' : '#fbf6ea' },
        resolution: this.res,
      });
      t.eventMode = 'none';
      t.anchor.set(0, 1);
      t.position.set(Math.round(minX + 4), Math.round(minY - 3));
      this.outlineLabels.addChild(t);
      this.outlineTexts.push(t);
    }
  }

  // ------------------------------------------------------------------------------ e2e / perf

  /** Screen position (CSS px relative to the canvas) of a pin's tip. */
  pinScreenPoint(id: string): { x: number; y: number } | null {
    if (this.mode === 'globe') return this.globe.pinScreenPoint(id);
    const p = this.data?.pins.find((x) => x.id === id);
    if (!p) return null;
    return { x: p.x * this.sx + this.view.x, y: p.y * this.view.scale + this.view.y };
  }

  /** Plan 12 S10: the party token's screen position (CSS px relative to the canvas), or null
   * while it is not drawn (no party on the root map, the globe). */
  partyScreenPoint(): { x: number; y: number } | null {
    const p = this.travel.partyPoint();
    if (!p || this.mode === 'globe' || !this.travel.root.visible) return null;
    return { x: p.x * this.sx + this.view.x, y: p.y * this.view.scale + this.view.y };
  }

  backgroundReady(): boolean {
    return this.topReady();
  }

  /** Resolves once the background shows real pixels (or there is none) and no frame is pending. */
  async settled(timeoutMs = 10000): Promise<boolean> {
    const t0 = performance.now();
    while (performance.now() - t0 < timeoutMs) {
      const ready = this.mode === 'globe' ? this.globe.textureReady && !this.globe.camera.moving : this.topReady();
      if ((!this.data?.background || ready) && !this.raf) return true;
      await new Promise((r) => setTimeout(r, 30));
    }
    return false;
  }

  visibleLabelCount(): number {
    let n = 0;
    for (const t of this.labelTexts.values()) if (t.visible) n++;
    return n;
  }

  get rendererName(): string {
    return this.app?.renderer.name ?? 'none';
  }
}
