/** The Atlas viewer's globe (Plan/10 §4.9, GLB8): the published render wrapped on a sphere, for
 * maps whose light view says `projection: 'equirect'`.
 *
 *   root
 *   ├─ quad      ONE full-screen mesh with the shared globe shader (engine/shaders/globe.ts):
 *   │            ray-sphere hit -> (lon, lat) -> the equirect texture, starfield, atmosphere
 *   ├─ outlines  detail-map outlines, projected (densified every ~2°), dashed, + name plates
 *   ├─ hover     the hovered territory, projected
 *   ├─ labels    pin labels (decluttered on the projected points)
 *   ├─ pins      marker sprites at their projected tip, faded at the horizon, gone behind it
 *   └─ hoverPin  the hovered pin, enlarged, and its label
 *
 * Shares ONLY the pure shader + `editor/core/globe/globeMath.ts` with the editor's GlobeView (the
 * viewer chunk must never pull in the editor). The texture is the pyramid at the level that fits
 * 4096 / 8192 wide (globeTexture.ts): a 1024 preview first, then the full level, each uploaded
 * once with mipmaps. Players' outlines / names under the blackout are dropped by sampling the 1:16
 * Unexplored mask on the CPU (the blackout itself is baked into the player render).
 *
 * CPU copies (the canvases) are kept, so a lost WebGL context rebuilds without refetching. */
import { CanvasSource, CanvasTextMetrics, Container, Graphics, Mesh, MeshGeometry, Shader, Sprite, Text, Texture, type Application, type TextStyle } from 'pixi.js';
import { GLOBE_GL_FRAGMENT, GLOBE_GL_VERTEX, GLOBE_SUN } from '../../../engine/shaders/globe';
import { GlobeCamera, globeScreenPerImagePx, imageToLonLat, type ScreenHit } from '../../../editor/core/globe/globeMath';
import type { BackgroundSource } from '../../../map/render/background';
import { dashSegments, declutterLabels, labelsAlwaysOn, type DetailOutline, type LabelBox, type Size } from '../viewerMath';
import { GLOBE_TEX_PREVIEW, globeTextureWidth, loadGlobeCanvas } from './globeTexture';
import type { MarkerTextures } from './pinTextures';
import type { ScenePin, SceneTerritory } from './AtlasScene';

type GlobeUniformGroup = { uniforms: Record<'uView' | 'uEast' | 'uNorth' | 'uForward' | 'uSun' | 'uOpts', Float32Array>; update(): void };

/** Pins this close to the limb (view z) fade out; behind it they are gone. */
const HORIZON_FADE = 0.14;
const HIDE_DEPTH = 0.02;
/** With few pins on the near side every label shows, at any zoom (the mock-up's whole globe). */
const FEW_PINS = 40;
const LABELS_PER_FRAME = 10;
const DECLUTTER_EVERY_MS = 120;
const HOVER_SCALE = 1.22;
/** Outline densification: one sample per this many degrees of longitude. */
const OUTLINE_STEP_DEG = 1.5;

export interface GlobeMask {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface GlobeStats {
  textureWidth: number;
  textureHeight: number;
  /** 'none' | 'preview' (1024) | 'full' */
  quality: 'none' | 'preview' | 'full';
  pinsShown: number;
  outlinesShown: number;
}

interface PinNode {
  pin: ScenePin;
  sprite: Sprite;
  /** Last projection (screen px) - hit tests and the hover card read it. */
  hit: ScreenHit | null;
}

export class AtlasGlobe {
  readonly camera = new GlobeCamera();
  /** Lighting (the shader's day / night terminator) - off: the map should read edge to edge. */
  lighting = false;
  graticule = false;
  stats: GlobeStats = { textureWidth: 0, textureHeight: 0, quality: 'none', pinsShown: 0, outlinesShown: 0 };
  /** Fires when a texture lands (the scene draws a frame). */
  onChange: () => void = () => {};

  root = new Container();
  private app: Application | null = null;
  private res = 1;
  private quad: Mesh<MeshGeometry, Shader> | null = null;
  private shader: Shader | null = null;
  private geometry: MeshGeometry | null = null;
  private geomKey = '';
  private outlineG = new Graphics();
  private outlineNames = new Container();
  private hoverG = new Graphics();
  private labelLayer = new Container();
  private pinLayer = new Container({ sortableChildren: true });
  private hoverLayer = new Container();
  private hoverSprite: Sprite | null = null;
  private hoverLabel: Text | null = null;

  private source: BackgroundSource | null = null;
  private world: Size = { width: 1, height: 1 };
  private canvas: HTMLCanvasElement | null = null;
  private canvasQuality: 'none' | 'preview' | 'full' = 'none';
  private texSource: CanvasSource | null = null;
  private loadToken = { cancelled: false };
  private texWidth = 0;
  /** A new render is loading over the old picture. */
  private swapping = false;

  private pins: readonly ScenePin[] = [];
  private nodes: PinNode[] = [];
  private outlines: readonly DetailOutline[] = [];
  private territories: readonly SceneTerritory[] = [];
  private mask: GlobeMask | null = null;
  private hoverPin: string | null = null;
  private hoverTerritory: string | null = null;
  private hoverOutline: string | null = null;
  hoverT = 1;
  private hoverStart = 0;

  private labelTexts = new Map<string, Text>();
  private labelWidths = new Map<string, number>();
  private kept = new Set<string>();
  private lastDeclutter = -1e9;
  private nameTexts = new Map<string, Text>();
  private lastKey = '';

  private textures: MarkerTextures;
  private markerSize: number;
  private labelPx: number;
  private labelStyle: TextStyle;

  constructor(textures: MarkerTextures, markerSize: number, labelPx: number, labelStyle: TextStyle) {
    this.textures = textures;
    this.markerSize = markerSize;
    this.labelPx = labelPx;
    this.labelStyle = labelStyle;
  }

  // ---------------------------------------------------------------------------- lifecycle

  build(app: Application): void {
    this.app = app;
    this.res = app.renderer.resolution;
    this.root = new Container({ label: 'atlas-globe' });
    this.root.eventMode = 'none';
    this.geometry = new MeshGeometry({
      positions: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    this.geomKey = '';
    this.lastKey = '';
    this.shader = Shader.from({
      // GLSL only: the viewer is WebGL2 by design (AtlasViewer's ATLAS_RENDERER), so the WGSL twin
      // stays out of this chunk (tree-shaken). Add `gpu` here if the viewer ever moves to WebGPU.
      gl: { vertex: GLOBE_GL_VERTEX, fragment: GLOBE_GL_FRAGMENT, name: 'ww-atlas-globe' },
      resources: {
        uMap: Texture.EMPTY.source,
        uMapSampler: Texture.EMPTY.source.style,
        globeUniforms: {
          uView: { value: new Float32Array([0, 0, 1, 1]), type: 'vec4<f32>' },
          uEast: { value: new Float32Array(4), type: 'vec4<f32>' },
          uNorth: { value: new Float32Array(4), type: 'vec4<f32>' },
          uForward: { value: new Float32Array(4), type: 'vec4<f32>' },
          uSun: { value: new Float32Array([...GLOBE_SUN, 0]), type: 'vec4<f32>' },
          uOpts: { value: new Float32Array([0, 15, 1, 1]), type: 'vec4<f32>' },
        },
      },
    });
    this.quad = new Mesh({ geometry: this.geometry, shader: this.shader });
    this.quad.eventMode = 'none';
    this.outlineG = new Graphics();
    this.outlineNames = new Container();
    this.hoverG = new Graphics();
    this.labelLayer = new Container();
    this.pinLayer = new Container({ sortableChildren: true });
    this.hoverLayer = new Container();
    this.hoverSprite = null;
    this.hoverLabel = null;
    this.nodes = [];
    this.labelTexts.clear();
    this.nameTexts.clear();
    this.kept = new Set();
    this.root.addChild(this.quad, this.outlineG, this.outlineNames, this.hoverG, this.labelLayer, this.pinLayer, this.hoverLayer);
    // A new device has no texture: upload the CPU copy again.
    this.texSource = null;
    if (this.canvas) this.upload(this.canvas, this.canvasQuality);
    this.rebuildPins();
  }

  teardown(): void {
    // The Application's destroy takes the display objects and textures; forget them.
    this.app = null;
    this.texSource = null;
    this.quad = null;
    this.shader = null;
    this.geometry = null;
    this.nodes = [];
    this.labelTexts.clear();
    this.nameTexts.clear();
  }

  dispose(): void {
    this.loadToken.cancelled = true;
    this.teardown();
    this.canvas = null;
  }

  // ---------------------------------------------------------------------------- inputs

  setSource(src: BackgroundSource | null, world: Size): void {
    this.world = world;
    if (src === this.source) return;
    this.source = src;
    this.loadToken.cancelled = true;
    this.texWidth = 0;
    if (src && this.canvas) {
      // A re-publish (live update): keep showing the old picture until the new one is in.
      this.swapping = true;
      return;
    }
    this.swapping = false;
    this.canvas = null;
    this.canvasQuality = 'none';
    if (this.shader) {
      this.shader.resources.uMap = Texture.EMPTY.source;
      this.shader.resources.uMapSampler = Texture.EMPTY.source.style;
    }
    this.texSource?.destroy();
    this.texSource = null;
    this.stats = { ...this.stats, textureWidth: 0, textureHeight: 0, quality: 'none' };
  }

  /** Start loading the texture (only once the globe is first shown - a flat-only visit never
   * pays for it). */
  ensureTexture(): void {
    const src = this.source;
    const app = this.app;
    if (!src || !app || this.texWidth) return;
    this.texWidth = this.pickWidth(app, src.width);
    const token = { cancelled: false };
    this.loadToken = token;
    const centre = { x: ((this.camera.lon + 180) / 360) * src.width, y: ((90 - this.camera.lat) / 180) * src.height };
    void (async () => {
      const preview = await loadGlobeCanvas(src, Math.min(GLOBE_TEX_PREVIEW, this.texWidth), { signal: token });
      if (token.cancelled || !preview) return;
      const small = this.texWidth <= GLOBE_TEX_PREVIEW;
      if (this.canvasQuality === 'none' || small) this.adopt(preview, small ? 'full' : 'preview');
      if (small) return;
      const full = await loadGlobeCanvas(src, this.texWidth, { signal: token, centre, underlay: preview });
      if (token.cancelled || !full) return;
      this.adopt(full, 'full');
    })();
  }

  setPins(pins: readonly ScenePin[]): void {
    if (pins === this.pins) return;
    this.pins = pins;
    this.rebuildPins();
  }

  setOutlines(outlines: readonly DetailOutline[], territories: readonly SceneTerritory[]): void {
    this.outlines = outlines;
    this.territories = territories;
    this.lastKey = '';
  }

  setMask(mask: GlobeMask | null): void {
    this.mask = mask;
    this.lastKey = '';
  }

  setHover(pinId: string | null, territoryId: string | null, outlineId: string | null): void {
    if (pinId !== this.hoverPin) {
      this.hoverPin = pinId;
      this.hoverT = 0;
      this.hoverStart = performance.now();
      this.syncHoverPin();
    }
    this.hoverTerritory = territoryId;
    this.hoverOutline = outlineId;
    this.lastKey = '';
  }

  // ---------------------------------------------------------------------------- frames

  /** Advance the camera and lay everything out for this frame. Returns whether another frame is
   * wanted (inertia, easing, the hover animation, labels still being rasterised). */
  update(viewport: Size, dt: number, fitScale: number): boolean {
    const cam = this.camera;
    cam.setViewport(viewport.width, viewport.height);
    const moved = cam.step(dt);
    this.syncGeometry(viewport.width, viewport.height);
    this.syncUniforms();
    const key = `${cam.version}|${viewport.width}x${viewport.height}`;
    let more = cam.moving;
    if (key !== this.lastKey || moved) {
      this.lastKey = key;
      this.placePins();
      this.drawOutlines();
      this.drawHoverTerritory();
      const now = performance.now();
      if (!cam.moving || now - this.lastDeclutter > DECLUTTER_EVERY_MS) {
        this.lastDeclutter = now;
        this.declutter(fitScale);
      }
      if (!cam.moving) this.lastDeclutter = -1e9; // the next stop re-runs it at once
      more = this.placeLabels() || more;
      this.placeHover();
    }
    if (this.hoverSprite && this.hoverT < 1) {
      this.hoverT = Math.min(1, (performance.now() - this.hoverStart) / 140);
      this.placeHover();
      more = more || this.hoverT < 1;
    }
    if (cam.moving) this.lastKey = ''; // relayout next frame too
    return more;
  }

  get textureReady(): boolean {
    return (this.canvasQuality === 'full' && !this.swapping) || (!this.source && !!this.app);
  }

  // ---------------------------------------------------------------------------- projection

  project(x: number, y: number): ScreenHit {
    return this.camera.imageToScreen(x, y, this.world.width, this.world.height);
  }

  /** Screen px -> world px, or null off the sphere. */
  screenToWorld(sx: number, sy: number): { x: number; y: number } | null {
    return this.camera.screenToImage(sx, sy, this.world.width, this.world.height);
  }

  /** Screen px per world px at the globe's centre (hit-test tolerances). */
  localScale(): number {
    return globeScreenPerImagePx(this.camera, this.world.height);
  }

  /** A pin's tip on screen, or null when it is behind the globe. */
  pinScreenPoint(id: string): { x: number; y: number } | null {
    const p = this.pins.find((q) => q.id === id);
    if (!p) return null;
    const h = this.project(p.x, p.y);
    return h.depth > HIDE_DEPTH ? { x: h.x, y: h.y } : null;
  }

  /** Visible pins, front-most first (for hit tests). */
  visiblePins(): Array<{ id: string; x: number; y: number }> {
    const out: Array<{ id: string; x: number; y: number }> = [];
    for (const n of this.nodes) if (n.hit && n.hit.depth > HIDE_DEPTH) out.push({ id: n.pin.id, x: n.hit.x, y: n.hit.y });
    return out.sort((a, b) => b.y - a.y);
  }

  /** The name plate's screen rect of each outline shown (hit tests). */
  namePlates(): Array<{ id: string; x: number; y: number; w: number; h: number }> {
    const out: Array<{ id: string; x: number; y: number; w: number; h: number }> = [];
    for (const [id, t] of this.nameTexts) if (t.visible) out.push({ id, x: t.x, y: t.y - t.height, w: t.width, h: t.height });
    return out;
  }

  // ---------------------------------------------------------------------------- internals

  private pickWidth(app: Application, renderWidth: number): number {
    let maxTexture = 8192;
    let renderer = '';
    const gl = (app.renderer as unknown as { gl?: WebGL2RenderingContext }).gl;
    if (gl) {
      maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      renderer = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    }
    const deviceMemoryGb = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
    return globeTextureWidth({ maxTexture, renderer, deviceMemoryGb, renderWidth });
  }

  private adopt(canvas: HTMLCanvasElement, quality: 'preview' | 'full'): void {
    if (quality === 'full') this.swapping = false;
    this.canvas = canvas;
    this.canvasQuality = quality;
    if (this.app) this.upload(canvas, quality);
    this.onChange();
  }

  private upload(canvas: HTMLCanvasElement, quality: 'none' | 'preview' | 'full'): void {
    const old = this.texSource;
    this.texSource = new CanvasSource({
      resource: canvas,
      autoGenerateMipmaps: true,
      scaleMode: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'clamp-to-edge',
      maxAnisotropy: 8,
      label: 'ww-atlas-globe-map',
    });
    if (this.shader) {
      this.shader.resources.uMap = this.texSource;
      this.shader.resources.uMapSampler = this.texSource.style;
    }
    old?.destroy();
    this.stats = { ...this.stats, textureWidth: canvas.width, textureHeight: canvas.height, quality };
  }

  private syncGeometry(w: number, h: number): void {
    const key = `${w}x${h}`;
    if (key === this.geomKey || !this.geometry) return;
    this.geomKey = key;
    const buf = this.geometry.getBuffer('aPosition');
    buf.data = new Float32Array([0, 0, w, 0, w, h, 0, h]);
    buf.update();
  }

  private uniformKey = '';
  private syncUniforms(): void {
    const shader = this.shader;
    if (!shader) return;
    const cam = this.camera;
    const key = `${cam.version}|${cam.width}x${cam.height}|${this.res}|${this.graticule}|${this.lighting}|${this.texSource?.uid ?? 0}`;
    if (key === this.uniformKey) return;
    this.uniformKey = key;
    const group = shader.resources.globeUniforms as GlobeUniformGroup;
    const u = group.uniforms;
    const b = cam.basis();
    u.uView[0] = cam.width / 2;
    u.uView[1] = cam.height / 2;
    u.uView[2] = cam.radius();
    u.uView[3] = this.res;
    u.uEast.set([b.east[0], b.east[1], b.east[2], 0]);
    u.uNorth.set([b.north[0], b.north[1], b.north[2], 0]);
    u.uForward.set([b.forward[0], b.forward[1], b.forward[2], 0]);
    u.uSun[3] = this.lighting ? 1 : 0;
    u.uOpts[0] = this.graticule ? 1 : 0;
    group.update();
  }

  private masked(x: number, y: number): boolean {
    const m = this.mask;
    if (!m) return false;
    const mx = Math.floor((x / this.world.width) * m.width);
    const my = Math.floor((y / this.world.height) * m.height);
    if (mx < 0 || my < 0 || mx >= m.width || my >= m.height) return false;
    return m.data[my * m.width + mx] >= 128;
  }

  private rebuildPins(): void {
    if (!this.app) return;
    const byId = new Map(this.nodes.map((n) => [n.pin.id, n]));
    const nodes: PinNode[] = [];
    this.pinLayer.removeChildren();
    for (const p of this.pins) {
      const { texture, bitmap } = this.textures.get(p.colour, p.glyph, p.state, this.markerSize, this.res);
      let node = byId.get(p.id);
      if (node) {
        byId.delete(p.id);
        node.pin = p;
        if (node.sprite.texture !== texture) node.sprite.texture = texture;
      } else {
        const sprite = new Sprite(texture);
        sprite.eventMode = 'none';
        node = { pin: p, sprite, hit: null };
      }
      node.sprite.anchor.set(bitmap.anchorX, bitmap.anchorY);
      node.sprite.width = bitmap.cssW;
      node.sprite.height = bitmap.cssH;
      this.pinLayer.addChild(node.sprite);
      nodes.push(node);
    }
    for (const gone of byId.values()) gone.sprite.destroy();
    const live = new Map(this.pins.map((p) => [p.id, p.label]));
    for (const [id, t] of this.labelTexts) {
      if (live.get(id) !== t.text) {
        t.destroy();
        this.labelTexts.delete(id);
      }
    }
    this.nodes = nodes;
    this.lastKey = '';
    this.lastDeclutter = -1e9;
    this.syncHoverPin();
  }

  private placePins(): void {
    const r = this.res;
    let shown = 0;
    for (const n of this.nodes) {
      const h = this.project(n.pin.x, n.pin.y);
      n.hit = h;
      const s = n.sprite;
      if (h.depth <= HIDE_DEPTH || n.pin.id === this.hoverPin) {
        s.visible = false;
        continue;
      }
      shown++;
      s.visible = true;
      s.position.set(Math.round(h.x * r) / r, Math.round(h.y * r) / r);
      s.alpha = Math.min(1, h.depth / HORIZON_FADE);
      s.zIndex = h.y;
    }
    this.stats.pinsShown = shown + (this.hoverPin && this.hoverSprite?.visible ? 1 : 0);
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
    return { dx: this.markerSize * 0.42, dy: -this.markerSize * 0.62 };
  }

  private declutter(fitScale: number): void {
    const front = this.nodes.filter((n) => n.hit && n.hit.depth > 0.25);
    const on = front.length <= FEW_PINS || labelsAlwaysOn(this.localScale(), fitScale);
    if (!on) {
      this.kept = new Set();
      return;
    }
    const { dx, dy } = this.labelOffset();
    const h = this.labelPx * 1.25;
    const m = this.markerSize;
    const boxes: LabelBox[] = [];
    for (const n of front) {
      const p = n.pin;
      const { x, y } = n.hit!;
      boxes.push({ id: `#${p.id}`, x: x - m * 0.34, y: y - m * 0.95, w: m * 0.68, h: m * 0.95, priority: 0, fixed: true });
      if (!p.label || p.state !== 'ok') continue;
      // Nearer the centre of the globe wins a clash (the horizon squeezes labels together).
      boxes.push({ id: p.id, x: x + dx, y: y + dy - h / 2, w: this.labelWidth(p.label), h, priority: n.hit!.depth });
    }
    const kept = declutterLabels(boxes, 2);
    for (const id of kept) if (id.startsWith('#')) kept.delete(id);
    this.kept = kept;
  }

  /** Returns true when some labels still wait for their Text (budgeted per frame). */
  private placeLabels(): boolean {
    for (const t of this.labelTexts.values()) t.visible = false;
    if (!this.kept.size) return false;
    const { dx, dy } = this.labelOffset();
    const r = this.res;
    let budget = LABELS_PER_FRAME;
    let pending = false;
    for (const n of this.nodes) {
      const p = n.pin;
      if (!this.kept.has(p.id) || p.id === this.hoverPin || !n.hit || n.hit.depth <= 0.2) continue;
      let t = this.labelTexts.get(p.id);
      if (!t) {
        if (budget-- <= 0) {
          pending = true;
          continue;
        }
        t = new Text({ text: p.label, style: this.labelStyle, resolution: r });
        t.anchor.set(0, 0.5);
        t.eventMode = 'none';
        this.labelLayer.addChild(t);
        this.labelTexts.set(p.id, t);
      }
      t.position.set(Math.round((n.hit.x + dx) * r) / r, Math.round((n.hit.y + dy) * r) / r);
      t.alpha = Math.min(1, (n.hit.depth - 0.2) / 0.15);
      t.visible = true;
    }
    if (pending) this.lastKey = '';
    return pending;
  }

  private syncHoverPin(): void {
    const id = this.hoverPin;
    const node = id ? this.nodes.find((n) => n.pin.id === id) : undefined;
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
    this.lastKey = '';
  }

  private placeHover(): void {
    const id = this.hoverPin;
    const node = id ? this.nodes.find((n) => n.pin.id === id) : undefined;
    if (!node || !this.hoverSprite) return;
    const h = node.hit ?? this.project(node.pin.x, node.pin.y);
    const show = h.depth > HIDE_DEPTH;
    this.hoverSprite.visible = show;
    if (this.hoverLabel) this.hoverLabel.visible = show;
    if (!show) return;
    const e = 1 - (1 - this.hoverT) ** 3;
    const k = 1 + (HOVER_SCALE - 1) * e;
    const base = this.textures.get(node.pin.colour, node.pin.glyph, node.pin.state, this.markerSize, this.res).bitmap;
    this.hoverSprite.position.set(h.x, h.y);
    this.hoverSprite.width = base.cssW * k;
    this.hoverSprite.height = base.cssH * k;
    if (this.hoverLabel) {
      const { dx, dy } = this.labelOffset();
      this.hoverLabel.position.set(Math.round(h.x + dx * k + 2), Math.round(h.y + dy * k));
      this.hoverLabel.alpha = e;
    }
  }

  /** A closed world-px polygon, densified along its edges and projected: the runs (screen px
   * polylines) that are on the near side and, for players, not under the blackout. `whole` says
   * whether every sample was visible (then it can be filled). */
  private projectRuns(points: readonly number[]): { runs: number[][]; whole: boolean } {
    const n = points.length / 2;
    const xs: number[] = [];
    const ok: boolean[] = [];
    const stepPx = (OUTLINE_STEP_DEG / 360) * this.world.width;
    for (let i = 0; i < n; i++) {
      const ax = points[i * 2];
      const ay = points[i * 2 + 1];
      const bx = points[((i + 1) % n) * 2];
      const by = points[((i + 1) % n) * 2 + 1];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / stepPx));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const x = ax + (bx - ax) * t;
        const y = ay + (by - ay) * t;
        const h = this.project(x, y);
        xs.push(h.x, h.y);
        ok.push(h.depth > 0 && !this.masked(x, y));
      }
    }
    const m = ok.length;
    const firstHidden = ok.indexOf(false);
    if (firstHidden < 0) return { runs: [[...xs, xs[0], xs[1]]], whole: true };
    // Walk the ring once starting at a hidden sample, so a run across the start joins up.
    const runs: number[][] = [];
    let cur: number[] | null = null;
    for (let k = 1; k <= m; k++) {
      const i = (firstHidden + k) % m;
      if (ok[i]) {
        if (!cur) {
          cur = [];
          runs.push(cur);
        }
        cur.push(xs[i * 2], xs[i * 2 + 1]);
      } else cur = null;
    }
    return { runs: runs.filter((r) => r.length >= 4), whole: false };
  }

  private drawOutlines(): void {
    const g = this.outlineG;
    g.clear();
    const seen = new Set<string>();
    let shown = 0;
    for (const o of this.outlines) {
      const hot = o.projectId === this.hoverOutline;
      const { runs, whole } = this.projectRuns(o.points);
      if (!runs.length) continue;
      shown++;
      if (hot && whole) g.poly(runs[0], true).fill({ color: 0xfff3d6, alpha: 0.1 });
      const dashes: number[][] = [];
      for (const run of runs) dashes.push(...dashSegments(run, 9, 6, false));
      for (const [ax, ay, bx, by] of dashes) g.moveTo(ax, ay).lineTo(bx, by);
      g.stroke({ color: 0x1d1610, alpha: hot ? 0.85 : 0.6, width: hot ? 4.5 : 3.5, cap: 'round' });
      for (const [ax, ay, bx, by] of dashes) g.moveTo(ax, ay).lineTo(bx, by);
      g.stroke({ color: hot ? 0xffe2a8 : 0xfbf6ea, alpha: 0.95, width: hot ? 2.2 : 1.6, cap: 'round' });
      // Name plate at the outline's top-left corner (world bounds), when that point shows.
      let minX = Infinity;
      let minY = Infinity;
      for (let i = 0; i < o.points.length; i += 2) {
        if (o.points[i] < minX) minX = o.points[i];
        if (o.points[i + 1] < minY) minY = o.points[i + 1];
      }
      const c = this.project(minX, minY);
      if (c.depth <= 0.15 || this.masked(minX, minY)) continue;
      let t = this.nameTexts.get(o.projectId);
      const fill = hot ? '#ffe2a8' : '#fbf6ea';
      if (!t || t.text !== o.name) {
        t?.destroy();
        t = new Text({ text: o.name, style: { ...this.labelStyle, fontSize: Math.round(this.labelPx * 0.92), fontStyle: 'italic', fill }, resolution: this.res });
        t.eventMode = 'none';
        t.anchor.set(0, 1);
        this.outlineNames.addChild(t);
        this.nameTexts.set(o.projectId, t);
      } else if ((t.style.fill as unknown) !== fill) t.style.fill = fill;
      t.position.set(Math.round(c.x + 4), Math.round(c.y - 3));
      t.alpha = Math.min(1, (c.depth - 0.15) / 0.15);
      t.visible = true;
      seen.add(o.projectId);
    }
    for (const [id, t] of this.nameTexts) {
      if (seen.has(id)) continue;
      if (!this.outlines.some((o) => o.projectId === id)) {
        t.destroy();
        this.nameTexts.delete(id);
      } else t.visible = false;
    }
    this.stats.outlinesShown = shown;
  }

  private drawHoverTerritory(): void {
    const g = this.hoverG;
    g.clear();
    const id = this.hoverTerritory;
    const t = id ? this.territories.find((x) => x.id === id) : undefined;
    if (!t || t.outline.length < 6) return;
    const { runs, whole } = this.projectRuns(t.outline);
    const colour = parseInt(t.colour.slice(1), 16) || 0xffffff;
    if (whole) g.poly(runs[0], true).fill({ color: colour, alpha: 0.14 });
    for (const run of runs) if (run.length >= 4) g.poly(run, false).stroke({ color: 0x000000, alpha: 0.35, width: 4.5, join: 'round' });
    for (const run of runs) if (run.length >= 4) g.poly(run, false).stroke({ color: colour, alpha: 0.95, width: 2.2, join: 'round' });
  }

  /** (lon, lat) of a world point - flyTo / the flat <-> globe hand-over. */
  lonLatOf(x: number, y: number): { lon: number; lat: number } {
    return imageToLonLat(x, y, this.world.width, this.world.height);
  }
}
