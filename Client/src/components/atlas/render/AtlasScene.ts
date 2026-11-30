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
import type { FloorTransform } from '../../../utils/mapCanvasMath';
import type { PinGlyph } from '../../../editor/core/document/pins';
import { MarkerTextures, type PinVisualState } from './pinTextures';
import { AtlasGlobe, type GlobeMask } from './AtlasGlobe';
import { dashSegments, declutterLabels, labelsAlwaysOn, type DetailOutline, type LabelBox, type Size, type StageView } from '../viewerMath';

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
}

export type AtlasViewMode = 'flat' | 'globe';

export interface SceneHover {
  pinId: string | null;
  territoryId: string | null;
  outlineId: string | null;
}

const IDENTITY: FloorTransform = { pivot: { x: 0, y: 0 } };
const LABEL_FONT = '"Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif';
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
  view: StageView = { scale: 1, x: 0, y: 0 };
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
  private worldRoot = new Container();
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
  private hoverSprite: Sprite | null = null;
  private hoverLabel: Text | null = null;
  private background = new BackgroundLayer();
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
      fontFamily: LABEL_FONT,
      fontSize: labelPx,
      fontWeight: '600',
      fill: '#fbf6ea',
      stroke: { color: '#1d1610', width: Math.max(2, labelPx * 0.22), join: 'round' },
      letterSpacing: 0.2,
    });
    this.globe = new AtlasGlobe(this.textures, markerSize, labelPx, this.labelStyle);
    this.globe.onChange = () => this.invalidate();
  }

  /** performance.now() when the first Application was ready (perf breakdown). */
  builtAt: number | null = null;

  build(app: Application): void {
    this.app = app;
    this.builtAt ??= performance.now();
    this.res = app.renderer.resolution;
    this.background = new BackgroundLayer();
    this.background.onChange = () => this.invalidate();
    this.worldRoot = new Container();
    this.screenRoot = new Container();
    this.outlineG = new Graphics();
    this.outlineLabels = new Container();
    this.hoverShape = new Graphics();
    this.maskedRoot = new Container();
    this.unexploredSprite = null;
    this.labelLayer = new Container();
    this.pinLayer = new Container();
    this.hoverLayer = new Container();
    this.hoverSprite = null;
    this.hoverLabel = null;
    this.nodes = [];
    this.labelTexts.clear();
    this.outlineTexts = [];
    app.stage.eventMode = 'none';
    this.worldRoot.addChild(this.background.root);
    this.maskedRoot.addChild(this.outlineG, this.outlineLabels, this.hoverShape);
    this.screenRoot.addChild(this.maskedRoot, this.labelLayer, this.pinLayer, this.hoverLayer);
    this.shadow = new NineSliceSprite({
      texture: new Texture({ source: new CanvasSource({ resource: plateShadowCanvas() }) }),
      leftWidth: SHADOW_SLICE,
      rightWidth: SHADOW_SLICE,
      topHeight: SHADOW_SLICE,
      bottomHeight: SHADOW_SLICE,
    });
    this.shadow.eventMode = 'none';
    this.globe.build(app);
    app.stage.addChild(this.shadow, this.worldRoot, this.screenRoot, this.globe.root);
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
    this.background.onChange = () => {};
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
    this.applyModeVisibility();
    this.invalidate();
  }

  private applyModeVisibility(): void {
    const g = this.mode === 'globe';
    this.globe.root.visible = g;
    this.worldRoot.visible = !g;
    this.screenRoot.visible = !g;
    if (this.shadow) this.shadow.visible = !g && !!this.data?.background;
  }

  // ------------------------------------------------------------------------------ inputs

  setData(next: AtlasSceneData): void {
    const prev = this.data;
    this.data = next;
    if (this.app) this.applyData(next, prev);
    this.invalidate();
  }

  setView(view: StageView): void {
    if (view.scale !== this.view.scale) this.zoomDirty = true;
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
    if (!this.raf && this.app) this.raf = requestAnimationFrame(this.frame);
  }

  // ------------------------------------------------------------------------------ data

  private applyData(next: AtlasSceneData, prev: AtlasSceneData | null): void {
    if (next.background !== prev?.background || next.renderScale !== prev?.renderScale || next.world !== prev?.world || this.placedBase !== next.background) {
      const src = next.background;
      const fit = src ? { scale: next.renderScale, x: 0, y: 0, imageWidth: src.width, imageHeight: src.height } : null;
      this.background.setSource(src, fit);
      this.placedBase = next.background;
      this.viewDirty = true;
    }
    this.globe.setSource(next.background, next.world);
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
    this.dirty = false;
    const t0 = performance.now();
    const v = this.view;
    if (this.mode === 'globe') {
      const dt = this.lastGlobeAt ? t0 - this.lastGlobeAt : 16.7;
      this.lastGlobeAt = t0;
      if (this.globe.update(this.viewport, dt, this.fitScale)) this.dirty = true;
      else this.lastGlobeAt = 0;
    } else if (this.viewDirty) {
      this.viewDirty = false;
      this.worldRoot.scale.set(v.scale);
      this.worldRoot.position.set(v.x, v.y);
      // Whole device pixels keep the markers and labels crisp while panning.
      this.screenRoot.position.set(Math.round(v.x * this.res) / this.res, Math.round(v.y * this.res) / this.res);
      this.background.update(v, this.viewport, IDENTITY);
      if (this.shadow) {
        const w = this.data?.background ? this.data.world : null;
        this.shadow.visible = !!w;
        if (w) {
          this.shadow.position.set(v.x - SHADOW_PAD, v.y - SHADOW_PAD);
          this.shadow.width = w.width * v.scale + SHADOW_PAD * 2;
          this.shadow.height = w.height * v.scale + SHADOW_PAD * 2;
        }
      }
      if (this.zoomDirty || this.placedScale !== v.scale) {
        this.zoomDirty = false;
        this.placedScale = v.scale;
        this.placeAll();
      }
      this.cullLabels();
    }
    // Hover animation (ease-out), a few frames only.
    if (this.mode === 'flat' && this.hoverSprite && this.hoverT < 1) {
      this.hoverT = Math.min(1, (performance.now() - this.hoverStart) / HOVER_MS);
      this.placeHover();
      if (this.hoverT < 1) this.dirty = true;
    }
    app.render();
    const now = performance.now();
    if (this.firstPixelsAt === null && this.background.ready) this.firstPixelsAt = now;
    this.recorder.push(this.lastFrameAt ? now - this.lastFrameAt : 16.7, now - t0);
    this.lastFrameAt = now;
    this.framesRendered++;
    if (this.dirty) this.raf = requestAnimationFrame(this.frame);
  };

  /** Re-place every screen-space item for the current zoom. */
  private placeAll(): void {
    const s = this.view.scale;
    const r = this.res;
    for (const n of this.nodes) n.sprite.position.set(Math.round(n.pin.x * s * r) / r, Math.round(n.pin.y * s * r) / r);
    const m = this.unexploredSprite;
    if (m && this.data) {
      // World px per mask px (16 at the default 1:2 raster), so the mask lines up with the render.
      const per = Math.max(1, Math.round(this.data.world.width / m.texture.width));
      m.position.set(0, 0);
      m.width = m.texture.width * per * s;
      m.height = m.texture.height * per * s;
    }
    this.layoutLabels();
    this.placeHover();
    this.drawHoverShape();
    this.drawOutlines();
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
      const x = p.x * s;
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
      const sx = p.x * s + v.x;
      const sy = p.y * s + v.y;
      if (sx < -margin - 400 || sy < -margin || sx > this.viewport.width + margin || sy > this.viewport.height + margin) continue;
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
      t.position.set(Math.round((p.x * s + dx) * r) / r, Math.round((p.y * s + dy) * r) / r);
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
    this.hoverSprite.position.set(node.pin.x * s, node.pin.y * s);
    this.hoverSprite.width = base.cssW * k;
    this.hoverSprite.height = base.cssH * k;
    if (this.hoverLabel) {
      const { dx, dy } = this.labelOffset();
      this.hoverLabel.position.set(Math.round(node.pin.x * s + dx * k + 2), Math.round(node.pin.y * s + dy * k));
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
    for (let i = 0; i < t.outline.length; i++) pts[i] = t.outline[i] * s;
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
      const pts = o.points.map((v) => v * s);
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
    return { x: p.x * this.view.scale + this.view.x, y: p.y * this.view.scale + this.view.y };
  }

  backgroundReady(): boolean {
    return this.background.ready;
  }

  /** Resolves once the background shows real pixels (or there is none) and no frame is pending. */
  async settled(timeoutMs = 10000): Promise<boolean> {
    const t0 = performance.now();
    while (performance.now() - t0 < timeoutMs) {
      const ready = this.mode === 'globe' ? this.globe.textureReady && !this.globe.camera.moving : this.background.ready;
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
