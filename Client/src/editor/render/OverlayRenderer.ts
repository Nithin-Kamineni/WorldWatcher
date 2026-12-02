/** Cartography overlays on the GPU (Phase 6, Plan/04 §3.4): boxes / cartouches in
 * `overlaySlots.boxes` (order 11.5, under the labels) and the frame, compass roses, rhumb lines and
 * scale bars in `overlaySlots.overlays` (order 13). Per `overlays` layer one container in each
 * slot (layer visibility and opacity); inside it the frame first, then `compareZ`.
 *
 *   - Box / frame: ONE Mesh per item from the 9-slice maths (core/overlay/nineSlice.ts) over the
 *     WD PNG (`GET /editor-textures/{boxes|frames}/{name}`), tinted. Until the art arrives a box
 *     draws a flat parchment rect and the frame nothing.
 *   - Compass: the catalogue stamp (Phase 4 art loader) as a Sprite tinted by `tint`, or - for
 *     WD's custom-colour roses - the object recolour shader with the item's three colours; a
 *     built-in drawn rose when `assetId` is null.
 *   - Rhumb lines: ONE Mesh of `divisions` quads from the inner to the outer radius, u along the
 *     ray sampling a 256x1 alpha ramp (opaque, then fading over the last `fadeOut`); circles are
 *     one Graphics.
 *   - Scale bar: one Graphics (alternating blocks, outline, ticks); its numbers and unit name are
 *     synthetic labels (`setExtraLabels`, drawn by the LabelRenderer with the MSDF fonts).
 *
 * INCREMENTAL like the Phase 5 renderers: `onVector` deltas mark ids dirty and only those nodes
 * are rebuilt in `update()` (once per frame from EditorScene); the draft (ghost / edited copy)
 * when `vectorDrafts().version` moves; the frame and scale bars when the canvas size / units
 * change; pending nodes when their art arrives. Nothing is redrawn per frame otherwise. No
 * filters, no custom shader beyond the shared recolour one. Context loss: `teardown` + `build`
 * re-create everything from `editor.doc` and the page-lifetime bitmaps (the CPU copy). */
import { CanvasSource, Container, Graphics, ImageSource, Mesh, MeshGeometry, Rectangle, Shader, Sprite, Texture, type Application, type TextureSource } from 'pixi.js';
import type { Editor } from '../core/Editor';
import type { EditorAssetInfo } from '../core/assets/types';
import { allLayers } from '../core/document/createDocument';
import type { BoxItem, CompassItem, FrameItem, OverlayItem, ScaleBarItem, WindroseItem } from '../core/document/overlays';
import type { Layer } from '../core/document/types';
import { compareZ } from '../core/document/vector';
import { setExtraLabels } from '../core/labels/extraLabels';
import { fontsVersion } from '../core/labels/fonts';
import { overlayContextOf, overlayGeometry, type OverlayContext } from '../core/overlay/geometry';
import { boxMargins, boxTextureSource, frameMargins, frameTextureSource, nineSliceMesh, tintNumber, type NinePatchKind } from '../core/overlay/nineSlice';
import { BOX_TOOL_ID, CARTO_TOOL_ID, ROTATE_KNOB_PX, overlayHandles, overlayUi, selectedOverlay } from '../core/overlay/overlayActions';
import { traceItem, traceSelection } from '../core/overlay/traceActions';
import { TRACE_TOOL_ID } from '../core/tools/traceTool';
import { dayTickLength, scaleBarLabels, scaleBarParts } from '../core/overlay/scaleBar';
import { scaleBarDays } from '../core/overlay/scaleBarDays';
import { vectorDrafts } from '../core/vector/drafts';
import { RECOLOUR_GL_FRAGMENT, RECOLOUR_GL_VERTEX, RECOLOUR_WGSL } from '../../engine/shaders/objectRecolour';
import { hexToRgb } from '../../engine/shaders/tint';
import { loadObjectImage } from './objectTextures';
import { loadThemeTexture } from './themeTextures';

interface OverlayNode {
  item: OverlayItem;
  node: Container;
  /** Drawn with a fallback (art loading): rebuilt when it arrives. */
  pending: boolean;
  /** Scale bars: the extra-labels key it published. */
  labelsKey?: string;
}

interface LayerNode {
  layer: Layer;
  boxes: Container;
  top: Container;
}

/** WD custom-colour compass defaults: ink, parchment, red accent. */
const COMPASS_COLOURS: [string, string, string] = ['#2b2118', '#f2e8d0', '#8a2b1e'];
const DRAFT_ALPHA = 0.6;

/** Page-lifetime bitmaps (the CPU copy). */
const nineBitmaps = new Map<string, ImageBitmap>();

export class OverlayRenderer {
  private readonly editor: Editor;
  private boxesRoot: Container | null = null;
  private topRoot: Container | null = null;
  private chrome: Graphics | null = null;
  private readonly layers = new Map<string, LayerNode>();
  private readonly nodes = new Map<string, OverlayNode>();
  private draft: OverlayNode | null = null;
  private dirty = new Set<string>();
  private full = true;
  private resort = new Set<string>();
  private hidden: ReadonlySet<string> = new Set();
  private draftVersion = -1;
  private lastDoc: unknown = null;
  private lastCanvas: unknown = null;
  private lastFonts = -1;
  private chromeKey = '';
  private chromeSel: OverlayItem | undefined;
  private unsub: (() => void) | null = null;
  private unsubCatalog: (() => void) | null = null;
  private catalogRef: unknown = null;
  private artVersion = 0;
  private seenArtVersion = 0;
  private readonly textures = new Map<string, Texture>();
  private readonly pageSources = new Map<string, TextureSource>();
  private readonly ramps = new Map<number, Texture>();
  private readonly loading = new Map<string, Promise<void>>();
  /** Nodes built (tests / perf). */
  builds = 0;

  constructor(editor: Editor) {
    this.editor = editor;
  }

  // ---------------------------------------------------------------------------- lifetime

  /** `boxesSlot` / `overlaysSlot` = EditorScene.overlaySlots.boxes / .overlays; `chromeParent` =
   * the stage (screen space: selection outline and handles). */
  build(_app: Application, boxesSlot: Container, overlaysSlot: Container, chromeParent: Container): void {
    this.boxesRoot = new Container({ label: 'overlay-boxes' });
    this.topRoot = new Container({ label: 'overlay-items' });
    boxesSlot.addChild(this.boxesRoot);
    overlaysSlot.addChild(this.topRoot);
    this.chrome = new Graphics({ label: 'overlay-tool-chrome' });
    chromeParent.addChild(this.chrome);
    this.full = true;
    this.lastDoc = null;
    this.lastCanvas = null;
    this.draftVersion = -1;
    this.chromeKey = '';
    this.unsub?.();
    this.unsub = this.editor.onVector((coll, delta) => {
      if (coll === null || delta === null) this.full = true;
      else if (coll === 'overlays') {
        for (const it of delta.put) this.dirty.add(it.id);
        for (const id of delta.remove) this.dirty.add(id);
      }
    });
  }

  teardown(): void {
    this.unsub?.();
    this.unsub = null;
    this.unsubCatalog?.();
    this.unsubCatalog = null;
    this.catalogRef = null;
    for (const n of this.nodes.values()) this.destroyNode(n);
    this.nodes.clear();
    if (this.draft) this.destroyNode(this.draft);
    this.draft = null;
    for (const l of this.layers.values()) {
      l.boxes.destroy({ children: true });
      l.top.destroy({ children: true });
    }
    this.layers.clear();
    for (const c of [this.boxesRoot, this.topRoot, this.chrome]) if (c && !c.destroyed) c.destroy({ children: true });
    this.boxesRoot = this.topRoot = null;
    this.chrome = null;
    for (const t of this.textures.values()) t.destroy(true);
    this.textures.clear();
    for (const s of this.pageSources.values()) s.destroy();
    this.pageSources.clear();
    for (const t of this.ramps.values()) t.destroy(true);
    this.ramps.clear();
    this.dirty.clear();
    this.resort.clear();
  }

  /** Every texture asked for has arrived (or failed) and the nodes drawn with a fallback have
   * been rebuilt. For pixel tests. */
  async settled(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      while (this.loading.size) await Promise.all([...this.loading.values()]);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!this.loading.size && this.artVersion === this.seenArtVersion && this.dirty.size === 0) return;
    }
  }

  /** Before an export chunk: bring the scene up to date and leave the placing ghost out. */
  /** Phase 8 player render: this layer's containers, for EditorScene.renderRegion to hide. */
  containersFor(layerId: string): Container[] {
    const l = this.layers.get(layerId);
    return l ? [l.boxes, l.top] : [];
  }

  beginRegionRender(): () => void {
    this.update();
    const d = this.draft;
    const vis = d ? d.node.visible : false;
    if (d && d.item.id.endsWith('-draft')) d.node.visible = false;
    return () => {
      if (d && !d.node.destroyed) d.node.visible = vis;
    };
  }

  // ---------------------------------------------------------------------------- per frame

  update(): void {
    if (!this.boxesRoot || !this.topRoot) return;
    const ed = this.editor;
    const doc = ed.doc;
    if (ed.assets !== this.catalogRef) {
      this.unsubCatalog?.();
      this.catalogRef = ed.assets;
      this.unsubCatalog = ed.assets.subscribe(() => this.artVersion++);
    }
    if (doc !== this.lastDoc || this.full) {
      this.lastDoc = doc;
      this.syncLayers();
    }
    // Real font metrics arrived: the scale bars' text positions (and bounds) change.
    const fv = fontsVersion();
    if (fv !== this.lastFonts) {
      const first = this.lastFonts === -1;
      this.lastFonts = fv;
      if (!first) {
        for (const n of this.nodes.values()) if (n.item.kind === 'scaleBar') this.dirty.add(n.item.id);
        if (this.draft?.item.kind === 'scaleBar') this.draftVersion = -1;
        ed.vectorIndex.refreshOverlays((o) => o.kind === 'scaleBar');
      }
    }
    // Canvas size / units: the frame, scale bars and rhumb lines (clipped to the canvas) depend on them.
    if (doc.canvas !== this.lastCanvas) {
      const first = this.lastCanvas === null;
      this.lastCanvas = doc.canvas;
      if (!first) for (const n of this.nodes.values()) if (n.item.kind === 'frame' || n.item.kind === 'scaleBar' || n.item.kind === 'windrose') this.dirty.add(n.item.id);
      if (!first) this.draftVersion = -1;
    }
    if (this.full) {
      this.full = false;
      this.dirty.clear();
      for (const n of this.nodes.values()) this.destroyNode(n);
      this.nodes.clear();
      for (const o of doc.overlays) this.put(o);
    } else if (this.dirty.size) {
      for (const id of this.dirty) {
        const o = ed.vectorItem('overlays', id);
        if (o) this.put(o, true);
        else this.drop(id);
      }
      this.dirty.clear();
    }
    if (this.artVersion !== this.seenArtVersion) {
      this.seenArtVersion = this.artVersion;
      for (const n of [...this.nodes.values()]) if (n.pending) this.put(n.item, true);
      if (this.draft?.pending) this.draftVersion = -1;
    }
    this.syncDraft();
    for (const id of this.resort) this.sortLayer(id);
    this.resort.clear();
    this.drawChrome();
  }

  private ctx(): OverlayContext {
    return overlayContextOf(this.editor.doc);
  }

  private syncLayers(): void {
    const layers = allLayers(this.editor.doc).filter((l) => l.kind === 'overlays');
    const wanted = new Set(layers.map((l) => l.id));
    for (const [id, l] of this.layers) {
      if (wanted.has(id)) continue;
      l.boxes.destroy({ children: true });
      l.top.destroy({ children: true });
      this.layers.delete(id);
      for (const [nid, n] of this.nodes) {
        if (n.item.layer !== id) continue;
        if (n.labelsKey) setExtraLabels(this.editor, n.labelsKey, null);
        this.nodes.delete(nid);
      }
    }
    layers.forEach((layer, i) => {
      let l = this.layers.get(layer.id);
      const fresh = !l;
      if (!l) {
        l = { layer, boxes: new Container({ label: `boxes:${layer.id}` }), top: new Container({ label: `overlays:${layer.id}` }) };
        this.boxesRoot!.addChild(l.boxes);
        this.topRoot!.addChild(l.top);
        this.layers.set(layer.id, l);
      }
      const changed = !fresh && (l.layer.visible !== layer.visible || l.layer.opacity !== layer.opacity);
      l.layer = layer;
      l.boxes.visible = l.top.visible = layer.visible;
      l.boxes.alpha = l.top.alpha = layer.opacity;
      for (const [root, c] of [[this.boxesRoot!, l.boxes], [this.topRoot!, l.top]] as const) if (root.getChildIndex(c) !== i) root.setChildIndex(c, Math.min(i, root.children.length - 1));
      if (fresh) for (const o of this.editor.doc.overlays) if (o.layer === layer.id && !this.nodes.has(o.id)) this.put(o);
      // Scale-bar text lives in the labels slot: it follows its layer's visibility / opacity.
      if (changed) for (const n of this.nodes.values()) if (n.item.layer === layer.id && n.item.kind === 'scaleBar') this.dirty.add(n.item.id);
    });
  }

  private parentOf(o: OverlayItem): Container | null {
    const l = this.layers.get(o.layer);
    if (!l) return null;
    return o.kind === 'box' ? l.boxes : l.top;
  }

  private put(o: OverlayItem, force = false): void {
    const have = this.nodes.get(o.id);
    if (have && have.item === o && !force) return;
    if (have) {
      this.destroyNode(have);
      this.nodes.delete(o.id);
      if (have.item.layer !== o.layer) this.resort.add(have.item.layer);
    }
    const parent = this.parentOf(o);
    if (!parent || o.kind === 'trace') return;
    const hidden = this.hidden.has(o.id);
    const built = this.buildNode(o, !hidden);
    built.node.visible = !hidden;
    parent.addChild(built.node);
    this.nodes.set(o.id, built);
    this.resort.add(o.layer);
  }

  private drop(id: string): void {
    const n = this.nodes.get(id);
    if (!n) return;
    this.destroyNode(n);
    this.nodes.delete(id);
  }

  private destroyNode(n: OverlayNode): void {
    if (n.labelsKey) setExtraLabels(this.editor, n.labelsKey, null);
    if (!n.node.destroyed) n.node.destroy({ children: true });
  }

  private sortLayer(id: string): void {
    const l = this.layers.get(id);
    if (!l) return;
    const rank = (o: OverlayItem) => (o.kind === 'frame' ? 0 : 1);
    for (const c of [l.boxes, l.top]) {
      const ordered = [...this.nodes.values()].filter((n) => n.node.parent === c).sort((a, b) => rank(a.item) - rank(b.item) || compareZ(a.item, b.item));
      ordered.forEach((n, i) => {
        if (c.getChildIndex(n.node) !== i) c.setChildIndex(n.node, i);
      });
      if (this.draft && this.draft.node.parent === c) c.setChildIndex(this.draft.node, c.children.length - 1);
    }
  }

  private syncDraft(): void {
    const d = vectorDrafts(this.editor);
    if (d.version === this.draftVersion) return;
    this.draftVersion = d.version;
    if (d.hidden !== this.hidden) {
      const before = this.hidden;
      this.hidden = d.hidden;
      // Re-put the items whose hidden state changed (a scale bar must also drop / re-publish its text).
      for (const id of new Set([...before, ...d.hidden])) {
        const n = this.nodes.get(id);
        if (n && before.has(id) !== d.hidden.has(id)) this.put(n.item, true);
      }
    }
    if (this.draft) this.destroyNode(this.draft);
    this.draft = null;
    const o = d.overlay;
    if (!o || o.kind === 'trace') return;
    const built = this.buildNode(o, true, 'scaleBar:~draft');
    const ghost = o.id.endsWith('-draft');
    if (ghost) built.node.alpha *= DRAFT_ALPHA;
    const parent = this.parentOf(o) ?? (o.kind === 'box' ? this.boxesRoot! : this.topRoot!);
    parent.addChild(built.node);
    this.draft = built;
  }

  // ---------------------------------------------------------------------------- nodes

  private buildNode(o: OverlayItem, publish: boolean, labelsKey?: string): OverlayNode {
    this.builds++;
    let n: OverlayNode;
    switch (o.kind) {
      case 'box':
        n = this.buildBox(o);
        break;
      case 'frame':
        n = this.buildFrame(o);
        break;
      case 'compass':
        n = this.buildCompass(o);
        break;
      case 'windrose':
        n = this.buildWindrose(o);
        break;
      case 'scaleBar':
        n = this.buildScaleBar(o, publish, labelsKey ?? `scaleBar:${o.id}`);
        break;
      default:
        n = { item: o, node: new Container(), pending: false };
    }
    n.node.label = o.id;
    if (o.opacity !== undefined) n.node.alpha = o.opacity;
    return n;
  }

  /** A 9-patch texture by kind + name, or null (load started) while it isn't here. */
  private nineTexture(kind: NinePatchKind, name: string): Texture | null {
    const key = `${kind}/${name}`;
    const have = this.textures.get(key);
    if (have) return have;
    const bmp = nineBitmaps.get(key);
    if (bmp) {
      const source = new ImageSource({ resource: bmp, scaleMode: 'linear', mipmapFilter: 'linear', autoGenerateMipmaps: true, maxAnisotropy: 4, addressMode: 'clamp-to-edge' });
      const t = new Texture({ source });
      this.textures.set(key, t);
      return t;
    }
    if (!this.loading.has(key)) {
      const job = loadThemeTexture(kind, name).then((b) => {
        this.loading.delete(key);
        if (b) {
          nineBitmaps.set(key, b);
          this.artVersion++;
        }
      });
      this.loading.set(key, job);
    }
    return null;
  }

  private nineMesh(tex: Texture, mesh: ReturnType<typeof nineSliceMesh>, tint: string): Mesh {
    const m = new Mesh({ geometry: new MeshGeometry({ positions: mesh.positions, uvs: mesh.uvs, indices: mesh.indices }), texture: tex });
    m.tint = tintNumber(tint);
    return m;
  }

  private buildBox(o: BoxItem): OverlayNode {
    const node = new Container();
    node.position.set(o.cx, o.cy);
    node.rotation = o.rot ?? 0;
    const w = o.rx * 2;
    const h = o.ry * 2;
    const src = boxTextureSource(o.texture);
    const tex = this.nineTexture(src.kind, src.name);
    if (tex) {
      const margins = boxMargins(o, this.ctx());
      // Frames used as cartouches have a transparent centre; boxes are paper all through.
      const mesh = nineSliceMesh(w, h, src.patch, margins, { edges: 'tile', centre: src.kind === 'frames' ? 'none' : 'stretch' });
      const m = this.nineMesh(tex, mesh, o.tint);
      m.position.set(-o.rx, -o.ry);
      node.addChild(m);
      return { item: o, node, pending: false };
    }
    const g = new Graphics();
    g.rect(-o.rx, -o.ry, w, h).fill({ color: 0xe9dcc0, alpha: 0.85 });
    g.tint = tintNumber(o.tint);
    node.addChild(g);
    return { item: o, node, pending: true };
  }

  private buildFrame(o: FrameItem): OverlayNode {
    const node = new Container();
    const src = frameTextureSource(o.texture);
    const tex = this.nineTexture('frames', src.name);
    if (!tex) return { item: o, node, pending: true };
    const ctx = this.ctx();
    const mesh = nineSliceMesh(ctx.canvasWidth, ctx.canvasHeight, src.patch, frameMargins(o, ctx), { edges: 'tile', centre: 'none' });
    node.addChild(this.nineMesh(tex, mesh, o.tint));
    return { item: o, node, pending: false };
  }

  // compass ------------------------------------------------------------------------------------

  private pageSource(url: string): TextureSource | null {
    const have = this.pageSources.get(url);
    if (have) return have;
    const key = `page:${url}`;
    if (!this.loading.has(key)) {
      const job = loadObjectImage(url).then((bmp) => {
        this.loading.delete(key);
        if (!bmp || !this.topRoot) return;
        this.pageSources.set(url, new ImageSource({ resource: bmp, scaleMode: 'linear', mipmapFilter: 'linear', autoGenerateMipmaps: true, maxAnisotropy: 4, addressMode: 'clamp-to-edge', label: 'ww-compass-page' }));
        this.artVersion++;
      });
      this.loading.set(key, job);
    }
    return null;
  }

  private buildCompass(o: CompassItem): OverlayNode {
    const node = new Container();
    node.position.set(o.x, o.y);
    node.rotation = o.rot ?? 0;
    if (!o.assetId) {
      node.addChild(builtinRose(o));
      return { item: o, node, pending: false };
    }
    const info = this.editor.assets.get(o.assetId);
    if (!info) {
      const key = `asset:${o.assetId}`;
      if (!this.loading.has(key) && !(this.editor.assets as { isMissing?(id: string): boolean }).isMissing?.(o.assetId)) {
        const job = this.editor.assets.ensure([o.assetId]).catch(() => undefined).then(() => {
          this.loading.delete(key);
          this.artVersion++;
        });
        this.loading.set(key, job);
      }
      node.addChild(builtinRose(o, 0.35));
      return { item: o, node, pending: !!this.loading.get(key) };
    }
    const source = info.image.url ? this.pageSource(info.image.url) : null;
    if (!source) {
      node.addChild(builtinRose(o, 0.35));
      return { item: o, node, pending: true };
    }
    const s = o.size / Math.max(1, info.width, info.height);
    node.addChild(info.customColours > 0 ? compassRecolourMesh(o, info, source, s) : compassSprite(o, info, source, s));
    return { item: o, node, pending: false };
  }

  // windrose -----------------------------------------------------------------------------------

  /** 256x1 white with alpha 1 until `1 - fade`, then linear to 0 (cached per fade, 0.01 steps). */
  private ramp(fade: number): Texture {
    const key = Math.round(fade * 100);
    const have = this.ramps.get(key);
    if (have) return have;
    const W = 256;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = 1;
    const c2 = canvas.getContext('2d')!;
    const img = c2.createImageData(W, 1);
    const start = 1 - key / 100;
    for (let i = 0; i < W; i++) {
      const u = (i + 0.5) / W;
      const a = u <= start || key === 0 ? 1 : Math.max(0, 1 - (u - start) / (1 - start));
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255;
      img.data[i * 4 + 3] = Math.round(a * 255);
    }
    c2.putImageData(img, 0, 0);
    const t = new Texture({ source: new CanvasSource({ resource: canvas, scaleMode: 'linear', addressMode: 'clamp-to-edge' }) });
    this.ramps.set(key, t);
    return t;
  }

  private buildWindrose(o: WindroseItem): OverlayNode {
    const node = new Container();
    node.position.set(o.x, o.y);
    node.rotation = o.rot ?? 0;
    const n = o.divisions;
    const half = o.lineWidth / 2;
    const r0 = o.innerRadius;
    const r1 = o.outerRadius;
    // Rays and circles are clipped to the canvas (WD's rays reach past the map edge; nothing may
    // draw outside the map). The clip is geometric, in world space - the node's transform is rigid,
    // so a ray's length parameter is the same locally and in the world.
    const { canvasWidth: W, canvasHeight: H } = this.ctx();
    const rot = o.rot ?? 0;
    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i < n; i++) {
      // Ray 0 points north (up), clockwise like WD's rose.
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      const dx = Math.cos(a), dy = Math.sin(a);
      const wdx = Math.cos(a + rot), wdy = Math.sin(a + rot);
      const t = clipRay(o.x, o.y, wdx, wdy, r0, r1, W, H);
      if (!t) continue;
      const [ta, tb] = t;
      const nx = -dy * half, ny = dx * half;
      const b = pos.length / 2;
      pos.push(ta * dx + nx, ta * dy + ny, tb * dx + nx, tb * dy + ny, tb * dx - nx, tb * dy - ny, ta * dx - nx, ta * dy - ny);
      // u runs over the WHOLE reach, so the fade looks the same however much is clipped.
      const ua = (ta - r0) / Math.max(1e-6, r1 - r0);
      const ub = (tb - r0) / Math.max(1e-6, r1 - r0);
      uvs.push(ua, 0, ub, 0, ub, 1, ua, 1);
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    if (idx.length) {
      const mesh = new Mesh({ geometry: new MeshGeometry({ positions: new Float32Array(pos), uvs: new Float32Array(uvs), indices: new Uint32Array(idx) }), texture: this.ramp(o.fadeOut ?? 0.5) });
      mesh.tint = tintNumber(o.colour);
      node.addChild(mesh);
    }
    if (o.circles) {
      const g = new Graphics();
      const base = Math.max(r0, o.lineWidth * 8);
      // Circles between the hub and a fifth of the reach (WD draws them round the rose's centre).
      const span = Math.max(base * 2, (r1 - r0) * 0.2);
      const SEG = 192;
      for (let k = 1; k <= o.circles; k++) {
        const r = base + ((span - base) * k) / o.circles;
        // Local circle = world circle (rotation about the centre), so test the world points.
        for (let j = 0; j < SEG; j++) {
          const a0 = (j / SEG) * Math.PI * 2, a1 = ((j + 1) / SEG) * Math.PI * 2;
          const x0 = r * Math.cos(a0), y0 = r * Math.sin(a0), x1 = r * Math.cos(a1), y1 = r * Math.sin(a1);
          const c = clipSegment(o.x + x0, o.y + y0, o.x + x1, o.y + y1, W, H);
          if (!c) continue;
          g.moveTo(x0 + (x1 - x0) * c[0], y0 + (y1 - y0) * c[0]).lineTo(x0 + (x1 - x0) * c[1], y0 + (y1 - y0) * c[1]);
        }
      }
      g.stroke({ width: o.lineWidth, color: tintNumber(o.colour), cap: 'butt' });
      node.addChild(g);
    }
    return { item: o, node, pending: false };
  }

  // scale bar ----------------------------------------------------------------------------------

  private buildScaleBar(o: ScaleBarItem, publish: boolean, key: string): OverlayNode {
    const ctx = this.ctx();
    const p = scaleBarParts(o, ctx);
    const g = new Graphics();
    const [a, b, line] = o.colours.map(tintNumber);
    for (const blk of p.blocks) g.rect(blk.x0, p.top, blk.x1 - blk.x0, o.height).fill({ color: blk.colour ? b : a });
    if (o.lineWidth > 0) {
      g.rect(o.x, p.top, p.length, o.height).stroke({ width: o.lineWidth, color: line, alignment: 0.5 });
      const tick = o.height * 0.45;
      for (const x of p.ticks) g.moveTo(x, p.top - tick).lineTo(x, p.top);
      g.stroke({ width: o.lineWidth, color: line, cap: 'square' });
    }
    // Plan 12 S10 R12: a tick under the bar at each whole day of travel (the caption is a label).
    const days = scaleBarDays(o, ctx);
    if (days?.ticks.length) {
      const w = Math.max(1, o.lineWidth * 0.75);
      const down = dayTickLength(o);
      for (const dx of days.ticks) g.moveTo(o.x + dx, p.bottom).lineTo(o.x + dx, p.bottom + down);
      g.stroke({ width: w, color: tintNumber(o.fontColour), cap: 'square' });
    }
    const n: OverlayNode = { item: o, node: g, pending: false };
    const layer = this.layers.get(o.layer)?.layer;
    if (publish && (!layer || layer.visible)) {
      const op = (o.opacity ?? 1) * (layer?.opacity ?? 1);
      const labels = scaleBarLabels(o, ctx).map((l) => (op < 1 ? { ...l, opacity: op } : l));
      setExtraLabels(this.editor, key, labels);
      n.labelsKey = key;
    }
    return n;
  }

  // ---------------------------------------------------------------------------- chrome

  /** Selection outline + handles (screen space), redrawn only when the tool's UI state, the
   * selected item or the camera changed. */
  private drawChrome(): void {
    const g = this.chrome;
    if (!g) return;
    const ed = this.editor;
    const tool = ed.activeToolId;
    const carto = tool === BOX_TOOL_ID || tool === CARTO_TOOL_ID;
    // Plan/11 UI4 (W13): the trace tool shows the same chrome for the selected trace image. It
    // keeps its own selection (traceActions), so the two never fight over one id.
    const onTrace = tool === TRACE_TOOL_ID;
    const sel = carto ? selectedOverlay(ed) : onTrace ? traceItem(ed, traceSelection(ed).id) : undefined;
    const cam = ed.camera;
    const key = carto || onTrace ? `${tool}|${overlayUi(ed).version}|${traceSelection(ed).version}|${cam.version}|${ed.doc.canvas.width}x${ed.doc.canvas.height}` : 'off';
    if (key === this.chromeKey && sel === this.chromeSel) return;
    this.chromeKey = key;
    this.chromeSel = sel;
    g.clear();
    if (!sel) return;
    const z = cam.zoom;
    const sx = (x: number) => x * z + cam.x;
    const sy = (y: number) => y * z + cam.y;
    const accent = 0x2f9bff;
    const ctx = this.ctx();
    const geo = overlayGeometry(sel, ctx);
    g.poly(geo.outline.map((v, i) => (i & 1 ? sy(v) : sx(v))), true).stroke({ width: 1.5, color: accent, alpha: 0.9 });
    if (geo.hole) g.poly(geo.hole.map((v, i) => (i & 1 ? sy(v) : sx(v))), true).stroke({ width: 1.5, color: accent, alpha: 0.9 });
    // A locked trace shows its outline but no handles: there is nothing you may drag.
    if (sel.kind === 'trace' && sel.locked) return;
    for (const h of overlayHandles(sel, ctx, ROTATE_KNOB_PX / z)) {
      const x = sx(h.x), y = sy(h.y);
      if (h.kind === 'rotate' || h.kind === 'radius') g.circle(x, y, 5);
      else g.rect(x - 4, y - 4, 8, 8);
    }
    g.fill({ color: 0xffffff }).stroke({ width: 1.5, color: accent });
  }
}

// ------------------------------------------------------------------------------ compass helpers

/** The built-in rose: 4 long and 4 short split points and a ring, in the tint (white = ink). */
function builtinRose(o: CompassItem, alpha = 1): Graphics {
  const g = new Graphics();
  const r = o.size / 2;
  const ink = o.tint.toLowerCase() === '#ffffff' ? 0x2b2118 : tintNumber(o.tint);
  const paper = 0xf2e8d0;
  g.circle(0, 0, r * 0.62).stroke({ width: Math.max(1, r * 0.025), color: ink, alpha });
  g.circle(0, 0, r * 0.56).stroke({ width: Math.max(1, r * 0.012), color: ink, alpha });
  const point = (ang: number, len: number, w: number) => {
    const dx = Math.cos(ang), dy = Math.sin(ang);
    const px = -dy * w, py = dx * w;
    // Two halves: one inked, one paper, outlined.
    g.poly([0, 0, dx * len, dy * len, px, py], true).fill({ color: ink, alpha });
    g.poly([0, 0, dx * len, dy * len, -px, -py], true).fill({ color: paper, alpha }).stroke({ width: Math.max(1, r * 0.012), color: ink, alpha });
  };
  for (let i = 0; i < 4; i++) point(-Math.PI / 4 + (i * Math.PI) / 2, r * 0.6, r * 0.09);
  for (let i = 0; i < 4; i++) point(-Math.PI / 2 + (i * Math.PI) / 2, r, r * 0.13);
  g.circle(0, 0, r * 0.05).fill({ color: ink, alpha });
  return g;
}

function artFrame(info: EditorAssetInfo, source: TextureSource) {
  const img = info.image;
  const frame: [number, number, number, number] = img.kind === 'atlas' ? [img.x, img.y, img.w, img.h] : [0, 0, source.width, source.height];
  const trim: [number, number, number, number] = img.kind === 'atlas' ? [img.trimX, img.trimY, img.w, img.h] : [0, 0, info.width, info.height];
  return { frame, trim };
}

function compassSprite(o: CompassItem, info: EditorAssetInfo, source: TextureSource, s: number): Sprite {
  const { frame, trim } = artFrame(info, source);
  const tex = new Texture({ source, frame: new Rectangle(...frame), orig: new Rectangle(0, 0, info.width, info.height), trim: new Rectangle(...trim) });
  const sp = new Sprite(tex);
  sp.anchor.set(0.5, 0.5);
  sp.scale.set(s);
  sp.tint = tintNumber(o.tint);
  // The texture wraps a shared page source: destroy only the Texture with the sprite.
  sp.on('destroyed', () => tex.destroy(false));
  return sp;
}

function compassRecolourMesh(o: CompassItem, info: EditorAssetInfo, source: TextureSource, s: number): Mesh<MeshGeometry, Shader> {
  const { frame, trim } = artFrame(info, source);
  const w = info.width;
  const h = info.height;
  const geometry = new MeshGeometry({
    positions: new Float32Array([-w / 2, -h / 2, w / 2, -h / 2, w / 2, h / 2, -w / 2, h / 2]),
    uvs: new Float32Array([0, 0, w, 0, w, h, 0, h]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  });
  const cols = o.colours ?? COMPASS_COLOURS;
  const slot = (i: number) => new Float32Array(info.customColours > i ? [...hexToRgb(cols[i]), 1] : [0, 0, 0, 0]);
  const tint = o.tint.toLowerCase() === '#ffffff' ? null : o.tint;
  const shader = Shader.from({
    gl: { vertex: RECOLOUR_GL_VERTEX, fragment: RECOLOUR_GL_FRAGMENT, name: 'ww-recolour' },
    gpu: { vertex: { entryPoint: 'mainVert', source: RECOLOUR_WGSL }, fragment: { entryPoint: 'mainFrag', source: RECOLOUR_WGSL }, name: 'ww-recolour' },
    resources: {
      uTexture: source,
      uSampler: source.style,
      objUniforms: {
        uFrame: { value: new Float32Array(frame), type: 'vec4<f32>' },
        uMap: { value: new Float32Array([trim[0], trim[1], frame[2] / Math.max(1, trim[2]), frame[3] / Math.max(1, trim[3])]), type: 'vec4<f32>' },
        uPage: { value: new Float32Array([source.width, source.height, 0, 0]), type: 'vec4<f32>' },
        uC0: { value: slot(0), type: 'vec4<f32>' },
        uC1: { value: slot(1), type: 'vec4<f32>' },
        uC2: { value: slot(2), type: 'vec4<f32>' },
        uHsv: { value: new Float32Array([0, 1, 1, 0]), type: 'vec4<f32>' },
        uTint: { value: new Float32Array(tint ? [...hexToRgb(tint), 1] : [0, 0, 0, 0]), type: 'vec4<f32>' },
        uOutline: { value: new Float32Array([0, 0, 0, 0]), type: 'vec4<f32>' },
      },
    },
  });
  const mesh = new Mesh({ geometry, shader });
  mesh.scale.set(s);
  return mesh;
}

/** Liang-Barsky: the [t0, t1] part (0..1) of segment (x0,y0)-(x1,y1) inside [0,W]x[0,H], or null. */
function clipSegment(x0: number, y0: number, x1: number, y1: number, W: number, H: number): [number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const edges: Array<[number, number]> = [
    [-dx, x0],
    [dx, W - x0],
    [-dy, y0],
    [dy, H - y0],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  return t1 > t0 ? [t0, t1] : null;
}

/** The [ta, tb] radii (within [r0, r1]) of a ray from (cx, cy) along unit (dx, dy) inside the canvas. */
function clipRay(cx: number, cy: number, dx: number, dy: number, r0: number, r1: number, W: number, H: number): [number, number] | null {
  const c = clipSegment(cx + dx * r0, cy + dy * r0, cx + dx * r1, cy + dy * r1, W, H);
  if (!c) return null;
  return [r0 + (r1 - r0) * c[0], r0 + (r1 - r0) * c[1]];
}
