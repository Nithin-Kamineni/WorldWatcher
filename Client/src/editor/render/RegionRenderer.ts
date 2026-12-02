/** Territories on the GPU (Phase 5, Plan/04 §3.4 render order 9 "Regions": above paths and
 * shapes, below objects). Per regions layer (visible / opacity / blend from the layer), each
 * territory is:
 *
 *   node container   (inverse stencil mask = the outlines of the territories that hide it)
 *     fill    - Graphics: the smoothed outline filled with `colour` at `innerOpacity`
 *     border  - Mesh: the WD border strip (vectorTextures.ts) along the smoothed outline, inset so
 *               it lies inside; u = arc px / period, tinted by `colour`
 *     mask    - Graphics: the hiders' outlines (only when there are any)
 *
 * THE OVERLAP RULE (decided 2026-11-29): a territory with a higher sort order hides a lower one's
 * fill AND border inside itself, so a shared frontier has one border line and no double fill.
 * Stored polygons are never cut: at draw time every territory whose drawn bounds overlap a HIGHER
 * territory on its layer (core/vector/regionClip.ts `territoryHiders`) gets an inverse stencil
 * mask of those outlines, so nothing of it draws inside them. Exact to the pixel, no polygon
 * boolean ops (clipper2-js's are unreliable), and only clipped territories pay a mask.
 *
 * Incremental: `onVector('regions')` deltas mark the changed territory and every territory on its
 * layer overlapping its old or new bounds (their visible regions changed); `update()` (once a frame
 * from the scene, cheap when nothing changed) rebuilds only those. The draft (core/vector/drafts)
 * draws on top like a real territory; the tool's overlay (handles, selection outline, snap ring)
 * is `overlay`, in world space above the grid. Context loss: `teardown` + `build` rebuild
 * everything from the document (CPU truth); the strip bitmaps are page-lifetime CPU copies. */
import { Container, FillGradient, Graphics, ImageSource, Mesh, MeshGeometry, Texture, type Application } from 'pixi.js';
import { allLayers } from '../core/document/createDocument';
import { compareRegionOrder, domainFade, isDomainLayer, regionLayerShowsBorder, regionLayerShowsFill, regionLevelBorder, type BorderStyle, type RegionItem, type VectorCollection, type VectorDelta, type VectorItem } from '../core/document/vector';
import type { Layer } from '../core/document/types';
import type { Editor } from '../core/Editor';
import { vectorDrafts } from '../core/vector/drafts';
import { regionGeometry, type AABB } from '../core/vector/geometry';
import { signedPolygonArea } from '../core/vector/polygon';
import { cumulativeLengths } from '../core/vector/spline';
import { buildStrokeMesh } from '../core/vector/strokeMesh';
import { territoryOverlay } from '../core/vector/territoryOverlay';
import { territoryHiders } from '../core/vector/regionClip';
import { selectedTerritoryId, TERRITORY_TOOL_ID } from '../core/vector/regionActions';
import { borderStripBitmap, vectorTexturesSettled, vectorTexturesVersion } from './vectorTextures';
import { pixiBlendMode } from './blendModes';
import { editorLinkResolver } from '../core/atlas/editorLinks';
import { editorTerritoryColour } from '../core/atlas/territoryFaction';

const DRAFT_ID = '__draft';

interface Node {
  item: RegionItem;
  c: Container;
  fill: Graphics | null;
  border: Mesh<MeshGeometry> | null;
  dots: Mesh<MeshGeometry> | null;
  mask: Graphics | null;
  /** The border was drawn flat (its strip hadn't loaded). */
  flatBorder: boolean;
  /** How many higher territories clip it (for stats). */
  clippers: number;
  /** The colour it was drawn with (its faction's when linked, Phase 8). */
  colour: number;
  /** Plan 12 S6: a domain layer's fading fill (a texture - destroyed with the node). */
  gradient: FillGradient | null;
  /** The border style it was drawn with (its level's when it has one, Plan 12 S6). */
  borderStyle: BorderStyle;
}

/** Plan 12 S6: what a regions layer's params change at draw time (fill / border switches, domains). */
interface LayerLook {
  fill: boolean;
  border: boolean;
  domain: boolean;
  fade: number;
}

const DEFAULT_LOOK: LayerLook = { fill: true, border: true, domain: false, fade: 0 };

function layerLook(layer: Layer | undefined): LayerLook {
  if (!layer) return DEFAULT_LOOK;
  const domain = isDomainLayer(layer);
  return { fill: regionLayerShowsFill(layer), border: regionLayerShowsBorder(layer), domain, fade: domain ? domainFade(layer) : 0 };
}

const lookKey = (l: LayerLook) => `${+l.fill}${+l.border}${+l.domain}${l.fade}`;

interface LayerView {
  layer: Layer;
  root: Container;
  nodes: Map<string, Node>;
  order: boolean;
  look: LayerLook;
}

const hexNum = (hex: string) => parseInt(hex.slice(1), 16);

/** WD border strips: width / height of the image (the pattern's period in border widths). */
const STRIP_ASPECT: Record<BorderStyle, number> = { solid: 1, dash: 3, darkDot: 32 / 24, gradient: 1 };

export class RegionRenderer {
  readonly editor: Editor;
  /** Order 9; the scene adds it to its `vectorSlots.regions` slot. */
  container: Container = new Container({ label: 'ww-regions' });
  /** The tool overlay (handles, selection outline, snap ring), world space above the grid. */
  overlay: Graphics = new Graphics({ label: 'ww-region-overlay' });

  private app: Application | null = null;
  private layers = new Map<string, LayerView>();
  private draftRoot: Container | null = null;
  private draftNode: Node | null = null;
  private textures = new Map<string, Texture>();
  private dirty = new Set<string>();
  private all = true;
  private lastLayers: string = '';
  private lastDraftVersion = -1;
  private lastTexVersion = -1;
  private lastOverlayKey = '';
  private lastResolverVersion = -1;
  private readonly unsub: () => void;
  /** Last update's rebuild time (ms) and count, for the perf report. */
  stats = { ms: 0, rebuilt: 0, masked: 0 };

  constructor(editor: Editor) {
    this.editor = editor;
    this.unsub = editor.onVector((coll, delta) => this.onDelta(coll, delta));
  }

  // ---------------------------------------------------------------------------- lifecycle

  build(app: Application): void {
    this.app = app;
    this.container = new Container({ label: 'ww-regions' });
    this.overlay = new Graphics({ label: 'ww-region-overlay' });
    this.draftRoot = new Container({ label: 'ww-region-draft' });
    this.layers.clear();
    this.all = true;
    this.lastLayers = '';
    this.lastDraftVersion = -1;
    this.lastTexVersion = vectorTexturesVersion();
    this.lastOverlayKey = '';
    this.update();
  }

  teardown(): void {
    for (const lv of this.layers.values()) lv.root.destroy({ children: true });
    this.layers.clear();
    this.draftNode = null;
    this.draftRoot = null;
    this.container.destroy({ children: true });
    this.overlay.destroy();
    for (const t of this.textures.values()) t.destroy(true);
    this.textures.clear();
    this.app = null;
  }

  dispose(): void {
    this.unsub();
  }

  /** Rebuild every territory on the next update (perf harness: what a doc reload costs). */
  invalidateAll(): void {
    this.all = true;
  }

  /** Export / pixel tests: no tool overlay or draft in the render. Returns the restore. */
  /** Phase 8 player render: this layer's containers, for EditorScene.renderRegion to hide. */
  containersFor(layerId: string): Container[] {
    const lv = this.layers.get(layerId);
    return lv ? [lv.root] : [];
  }

  beginRegionRender(): () => void {
    this.update();
    const o = this.overlay.visible;
    const d = this.draftRoot?.visible ?? true;
    this.overlay.visible = false;
    if (this.draftRoot) this.draftRoot.visible = false;
    return () => {
      if (!this.overlay.destroyed) this.overlay.visible = o;
      if (this.draftRoot && !this.draftRoot.destroyed) this.draftRoot.visible = d;
    };
  }

  /** Every strip requested so far has arrived and the scene reflects the document (pixel tests). */
  async settled(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      this.update();
      await vectorTexturesSettled();
      this.update();
      let flat = false;
      for (const lv of this.layers.values()) for (const n of lv.nodes.values()) if (n.flatBorder && borderStripBitmap(n.borderStyle)) flat = true;
      if (!flat && !this.dirty.size && !this.all) return;
      await new Promise((r) => setTimeout(r, 16));
    }
  }

  // ---------------------------------------------------------------------------- deltas

  private onDelta(coll: VectorCollection | null, delta: VectorDelta | null): void {
    if (coll === null || delta === null) {
      this.all = true;
      return;
    }
    if (coll !== 'regions') return;
    const boxes: Array<{ b: AABB; layer: string }> = [];
    for (const id of delta.remove) {
      const n = this.findNode(id);
      if (n) boxes.push({ b: regionGeometry(n.item).bounds, layer: n.item.layer });
      this.dirty.add(id);
    }
    for (const it of delta.put as VectorItem[]) {
      const r = it as RegionItem;
      const n = this.findNode(r.id);
      if (n) boxes.push({ b: regionGeometry(n.item).bounds, layer: n.item.layer });
      boxes.push({ b: regionGeometry(r).bounds, layer: r.layer });
      this.dirty.add(r.id);
    }
    // Everything a changed territory overlaps (before or after) may gain or lose a clip.
    for (const { b, layer } of boxes) for (const e of this.editor.vectorIndex.search(b, 'regions')) if (e.item.layer === layer) this.dirty.add(e.item.id);
  }

  private findNode(id: string): Node | undefined {
    for (const lv of this.layers.values()) {
      const n = lv.nodes.get(id);
      if (n) return n;
    }
    return undefined;
  }

  // ---------------------------------------------------------------------------- frame

  /** Once a frame: cheap unless something changed. */
  update(): void {
    if (!this.app) return;
    const t0 = performance.now();
    let rebuilt = 0;
    this.syncLayers();
    const texV = vectorTexturesVersion();
    if (texV !== this.lastTexVersion) {
      this.lastTexVersion = texV;
      for (const lv of this.layers.values()) for (const n of lv.nodes.values()) if (n.flatBorder && borderStripBitmap(n.borderStyle)) this.dirty.add(n.item.id);
      this.lastDraftVersion = -1;
    }
    // Phase 8: a linked territory takes its faction's colour - redraw the ones whose colour moved
    // (a faction recoloured, renamed or deleted; the first resolve after load).
    const rv = editorLinkResolver(this.editor)?.version ?? 0;
    if (rv !== this.lastResolverVersion) {
      this.lastResolverVersion = rv;
      for (const lv of this.layers.values()) for (const n of lv.nodes.values()) if (n.item.factionId && !n.item.gmOnly && hexNum(editorTerritoryColour(this.editor, n.item)) !== n.colour) this.dirty.add(n.item.id);
    }
    if (this.all) {
      this.all = false;
      this.dirty.clear();
      for (const lv of this.layers.values()) {
        for (const n of lv.nodes.values()) this.destroyNode(n);
        lv.nodes.clear();
      }
      for (const r of this.editor.doc.regions) if (this.layers.has(r.layer)) this.dirty.add(r.id);
    }
    if (this.dirty.size) {
      const byId = new Map<string, RegionItem>();
      for (const r of this.editor.doc.regions) if (this.dirty.has(r.id)) byId.set(r.id, r);
      for (const id of this.dirty) {
        const old = this.findNode(id);
        const item = byId.get(id);
        if (old && (!item || old.item.layer !== item.layer)) {
          this.destroyNode(old);
          this.layers.get(old.item.layer)?.nodes.delete(id);
          if (!item) continue;
        }
        if (!item) continue;
        const lv = this.layers.get(item.layer);
        if (!lv) continue;
        this.renderNode(lv, item, lv.nodes.get(id) ?? null);
        lv.order = true;
        rebuilt++;
      }
      this.dirty.clear();
    }
    for (const lv of this.layers.values()) {
      if (!lv.order) continue;
      lv.order = false;
      const sorted = [...lv.nodes.values()].sort((a, b) => compareRegionOrder(a.item, b.item));
      sorted.forEach((n, i) => {
        if (lv.root.getChildIndex(n.c) !== i) lv.root.setChildIndex(n.c, i);
      });
    }
    this.syncHidden();
    this.syncDraft();
    this.drawOverlay();
    if (rebuilt) {
      let masked = 0;
      for (const lv of this.layers.values()) for (const n of lv.nodes.values()) if (n.mask) masked++;
      this.stats = { ms: performance.now() - t0, rebuilt, masked };
    }
  }

  private syncLayers(): void {
    const layers = allLayers(this.editor.doc).filter((l) => l.kind === 'regions');
    const key = layers.map((l) => `${l.id}:${l.visible}:${l.opacity}:${l.blend ?? ''}:${lookKey(layerLook(l))}`).join('|');
    if (key === this.lastLayers) return;
    this.lastLayers = key;
    const wanted = new Set(layers.map((l) => l.id));
    for (const [id, lv] of this.layers) {
      if (wanted.has(id)) continue;
      lv.root.destroy({ children: true });
      this.layers.delete(id);
    }
    layers.forEach((layer, i) => {
      let lv = this.layers.get(layer.id);
      if (!lv) {
        lv = { layer, root: new Container({ label: `regions:${layer.id}` }), nodes: new Map(), order: false, look: layerLook(layer) };
        this.layers.set(layer.id, lv);
        this.container.addChild(lv.root);
        for (const r of this.editor.doc.regions) if (r.layer === layer.id) this.dirty.add(r.id);
      }
      lv.layer = layer;
      // Plan 12 S6: fill / border switches and the domain flag are draw-time - redraw the layer.
      const look = layerLook(layer);
      if (lookKey(look) !== lookKey(lv.look)) {
        lv.look = look;
        for (const id of lv.nodes.keys()) this.dirty.add(id);
      }
      lv.root.visible = layer.visible;
      lv.root.alpha = layer.opacity;
      lv.root.blendMode = pixiBlendMode(layer.blend);
      this.container.setChildIndex(lv.root, i);
    });
    // The draft sits above every layer.
    if (this.draftRoot) {
      if (this.draftRoot.parent !== this.container) this.container.addChild(this.draftRoot);
      else this.container.setChildIndex(this.draftRoot, this.container.children.length - 1);
    }
  }

  private lastHidden: ReadonlySet<string> | null = null;
  private syncHidden(): void {
    const hidden = vectorDrafts(this.editor).hidden;
    if (hidden === this.lastHidden) return;
    this.lastHidden = hidden;
    for (const lv of this.layers.values()) for (const n of lv.nodes.values()) n.c.visible = !hidden.has(n.item.id);
  }

  private syncDraft(): void {
    const d = vectorDrafts(this.editor);
    if (d.version === this.lastDraftVersion || !this.draftRoot) return;
    this.lastDraftVersion = d.version;
    if (this.draftNode) {
      this.destroyNode(this.draftNode);
      this.draftNode = null;
    }
    const item = d.region;
    if (!item) return;
    this.draftNode = this.makeNode(item, [], this.layers.get(item.layer)?.look ?? DEFAULT_LOOK);
    this.draftRoot.addChild(this.draftNode.c);
  }

  // ---------------------------------------------------------------------------- nodes

  /** The higher territories (same layer, bounds overlap) that hide part of `item`. */
  private hidersFor(item: RegionItem, look: LayerLook): RegionItem[] {
    // Plan 12 S6: on a domains layer territories overlap and blend - nothing hides anything.
    if (look.domain) return [];
    const b = regionGeometry(item).bounds;
    return territoryHiders(item, (function* (es: Array<{ item: VectorItem }>) {
      for (const e of es) yield e.item as RegionItem;
    })(this.editor.vectorIndex.search(b, 'regions')));
  }

  private renderNode(lv: LayerView, item: RegionItem, old: Node | null): void {
    if (old) this.destroyNode(old);
    const n = this.makeNode(item, this.hidersFor(item, lv.look), lv.look);
    lv.nodes.set(item.id, n);
    lv.root.addChild(n.c);
    n.c.visible = !vectorDrafts(this.editor).hidden.has(item.id);
  }

  private makeNode(item: RegionItem, hiders: RegionItem[], look: LayerLook): Node {
    const c = new Container({ label: item.id === DRAFT_ID ? 'region-draft' : `region:${item.id}` });
    const g = regionGeometry(item);
    // Phase 8: a territory linked to a faction draws in the faction's colour (5R) - unless it is a
    // SECRET faction (gmOnly): then its own colour, everywhere, so the art (and the player render)
    // can't give the faction away by its colour.
    const colour = hexNum(item.factionId && !item.gmOnly ? editorTerritoryColour(this.editor, item) : item.colour);
    // Plan 12 S6: a territory with a `level` borrows its level's border (kingdom / province / city);
    // without one this is its own width and style, so maps without levels draw exactly as before.
    const lb = item.level ? regionLevelBorder(item) : { width: item.borderWidth, style: item.borderStyle };
    const n: Node = { item, c, fill: null, border: null, dots: null, mask: null, flatBorder: false, clippers: hiders.length, colour, gradient: null, borderStyle: lb.style };
    if (g.outline.length < 6) {
      // A 2-point draft: just the line.
      if (g.outline.length === 4) {
        const line = new Graphics();
        line.moveTo(g.outline[0], g.outline[1]).lineTo(g.outline[2], g.outline[3]).stroke({ width: Math.max(1, item.borderWidth), color: colour, alpha: 0.9 });
        c.addChild(line);
        n.fill = line;
      }
      return n;
    }
    if (item.innerOpacity > 0 && look.fill) {
      if (look.fade > 0) {
        // Plan 12 S6 domains: the wash fades from the territory's core (its bounds' centre) outward -
        // one radial gradient texture per territory, only on domain layers with a fade.
        const rgb = `${(colour >> 16) & 255},${(colour >> 8) & 255},${colour & 255}`;
        n.gradient = new FillGradient({
          type: 'radial',
          center: { x: 0.5, y: 0.5 },
          innerRadius: 0,
          outerCenter: { x: 0.5, y: 0.5 },
          outerRadius: 0.5,
          colorStops: [
            { offset: 0, color: `rgba(${rgb},1)` },
            { offset: 1, color: `rgba(${rgb},${1 - look.fade})` },
          ],
          textureSpace: 'local',
        });
        n.fill = new Graphics().poly(g.outline, true).fill({ fill: n.gradient, alpha: item.innerOpacity });
      } else n.fill = new Graphics().poly(g.outline, true).fill({ color: colour, alpha: item.innerOpacity });
      c.addChild(n.fill);
    }
    if (lb.width > 0 && look.border) {
      let outline = g.outline;
      if (signedPolygonArea(outline) < 0) outline = reverseFlat(outline);
      const half = lb.width / 2;
      const mesh = buildStrokeMesh(outline, cumulativeLengths(outline, true), half, true, { inset: half });
      const bmp = borderStripBitmap(lb.style);
      n.flatBorder = !bmp;
      const period = STRIP_ASPECT[lb.style] * lb.width;
      const tex = bmp ? this.textureFor(lb.style, bmp) : Texture.WHITE;
      if (lb.style === 'darkDot') {
        // A coloured line with WD's dark dots over it.
        n.border = this.meshOf(mesh.positions, mesh.uvs, mesh.indices, 1, Texture.WHITE, colour);
        n.border.alpha = 0.85;
        if (bmp) n.dots = this.meshOf(mesh.positions, mesh.uvs, mesh.indices, period, tex, 0xffffff);
      } else n.border = this.meshOf(mesh.positions, mesh.uvs, mesh.indices, period, tex, colour);
      c.addChild(n.border);
      if (n.dots) c.addChild(n.dots);
    }
    if (hiders.length) {
      // The overlap rule: everything of this territory inside a higher one is hidden (an inverse
      // stencil mask of the higher outlines; overlapping hiders in one Graphics stencil once).
      const m = new Graphics();
      for (const h of hiders) m.poly(regionGeometry(h).outline, true).fill({ color: 0xffffff, alpha: 1 });
      n.mask = m;
      c.addChild(m);
      c.setMask({ mask: m, inverse: true });
    }
    return n;
  }

  private meshOf(positions: Float32Array, uvs: Float32Array, indices: Uint32Array, period: number, texture: Texture, tint: number): Mesh<MeshGeometry> {
    const uv = new Float32Array(uvs.length);
    for (let i = 0; i < uvs.length; i += 2) {
      uv[i] = uvs[i] / period;
      uv[i + 1] = uvs[i + 1];
    }
    const geometry = new MeshGeometry({ positions, uvs: uv, indices });
    // Batched (measured: 100 territories, 89 masked, pan frame median 5.1 -> 4.1 ms vs unbatched;
    // the batcher keeps each texture's repeat sampler).
    geometry.batchMode = 'batch';
    const m = new Mesh({ geometry, texture });
    m.tint = tint;
    return m;
  }

  private textureFor(style: BorderStyle, bmp: ImageBitmap): Texture {
    let t = this.textures.get(style);
    if (!t) {
      const source = new ImageSource({ resource: bmp, addressMode: 'repeat', scaleMode: 'linear', autoGenerateMipmaps: false });
      t = new Texture({ source });
      this.textures.set(style, t);
    }
    return t;
  }

  private destroyNode(n: Node): void {
    for (const m of [n.border, n.dots]) m?.geometry.destroy();
    n.c.destroy({ children: true });
    n.gradient?.destroy();
  }

  // ---------------------------------------------------------------------------- overlay

  private drawOverlay(): void {
    const g = this.overlay;
    if (!g || g.destroyed) return;
    const o = territoryOverlay(this.editor);
    const active = this.editor.activeToolId === TERRITORY_TOOL_ID;
    const selId = active ? (o.outlineId ?? selectedTerritoryId(this.editor)) : null;
    const sel = selId ? this.editor.vectorItem('regions', selId) : undefined;
    const zoom = this.editor.camera.zoom;
    const key = `${active}|${o.version}|${zoom}|${sel ? regionGeometry(sel).outline.length + ':' + sel.points.join(',') : ''}`;
    if (key === this.lastOverlayKey) return;
    this.lastOverlayKey = key;
    g.clear();
    if (!active) return;
    const px = 1 / zoom;
    if (sel) {
      const out = regionGeometry(sel).outline;
      g.poly(out, true).stroke({ width: 3 * px, color: 0x000000, alpha: 0.5 });
      g.poly(out, true).stroke({ width: 1.5 * px, color: 0xffffff, alpha: 0.95 });
      // Plan/11 UI4 (W12): the midpoints sit UNDER the vertices, so a "+" never hides a handle.
      midHandles(g, o.mids, o.hotMid, px);
      handles(g, sel.points, [], o.hot, px);
    }
    if (o.handles.length) handles(g, o.handles, o.snapped, o.hot, px);
    if (o.snapAt) {
      g.circle(o.snapAt.x, o.snapAt.y, 8 * px).stroke({ width: 2 * px, color: 0x26c6da, alpha: 1 });
    }
  }
}

/** The insert handles: a small translucent disc with a "+", bigger under the cursor (W12). */
function midHandles(g: Graphics, pts: readonly number[], hot: number, px: number): void {
  for (let i = 0; i < pts.length; i += 2) {
    const k = i >> 1;
    const on = k === hot;
    const r = (on ? 5.5 : 3.5) * px;
    const x = pts[i];
    const y = pts[i + 1];
    g.circle(x, y, r).fill({ color: 0xffffff, alpha: on ? 0.95 : 0.6 }).stroke({ width: 1 * px, color: 0x000000, alpha: 0.8 });
    const a = r * 0.6;
    g.moveTo(x - a, y).lineTo(x + a, y).moveTo(x, y - a).lineTo(x, y + a).stroke({ width: 1.25 * px, color: 0x000000, alpha: 0.85 });
  }
}

function handles(g: Graphics, pts: readonly number[], snapped: readonly number[], hot: number, px: number): void {
  for (let i = 0; i < pts.length; i += 2) {
    const k = i >> 1;
    const r = (k === hot ? 6 : 4.5) * px;
    g.rect(pts[i] - r, pts[i + 1] - r, 2 * r, 2 * r).fill({ color: snapped[k] ? 0x26c6da : 0xffffff }).stroke({ width: 1.25 * px, color: 0x000000 });
  }
}

function reverseFlat(xy: readonly number[]): number[] {
  const n = xy.length >> 1;
  const out = new Array<number>(xy.length);
  for (let i = 0; i < n; i++) {
    out[2 * i] = xy[2 * (n - 1 - i)];
    out[2 * i + 1] = xy[2 * (n - 1 - i) + 1];
  }
  return out;
}
