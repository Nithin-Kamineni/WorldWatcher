/** Shapes on the GPU (Phase 5, Plan/04 §3.4 order 8, under the paths of the same order): every
 * `doc.shapes` item as a filled polygon plus an optional border strip, per paths layer (the
 * layer's visibility and opacity), in `compareZ` order. Also the shape tool's on-screen chrome:
 * the polygon rubber band and the selected shape's handles (screen space, above the canvas).
 *
 * FILL: Pixi Graphics `poly().fill()` (earcut) - with the splat material's texture tiled in WORLD
 * space (`textureSpace: 'global'`, one repeat = the material's repeat x the map mode's default
 * material scale x `fill.scale`, the same repeat a texture-paint layer uses), or the flat colour,
 * at `fill.opacity`. Material bitmaps come from the Phase 3 loader (materialTextures.ts, page
 * lifetime); until one arrives the shape draws the material's flat mean colour.
 * BORDER: the path style's strip (vectorTextures.ts) along the outline as a triangle strip
 * (vector/strokeMesh.ts, u = arc / fitted period so a closed loop has no seam), tinted by the
 * border colour; a flat band until the strip has loaded.
 *
 * INCREMENTAL: `onVector` deltas mark item ids dirty; only those nodes are rebuilt, in `update()`
 * (once per frame, from EditorScene), plus the draft when `vectorDrafts().version` moved and the
 * nodes drawn with a fallback when a texture arrives. Nothing is redrawn per frame otherwise.
 * No filters here. Context loss: `teardown` + `build` re-create everything from `editor.doc` and
 * the page-lifetime bitmaps (the CPU copy). */
import { Container, Graphics, ImageSource, Matrix, Mesh, MeshGeometry, Texture, type Application } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { allLayers } from '../core/document/createDocument';
import type { Layer } from '../core/document/types';
import { compareZ, type ShapeItem } from '../core/document/vector';
import { getMaterial } from '../core/paint/materials';
import { MATERIAL_SCALE_DEFAULT, effectiveRepeat } from '../core/paint/splat';
import { fittedPeriod } from '../core/vector/dash';
import { vectorDrafts } from '../core/vector/drafts';
import { shapeGeometry } from '../core/vector/geometry';
import { SHAPE_TOOL_ID, selectedShape, shapeHandles, shapeUi } from '../core/vector/shapeActions';
import { cumulativeLengths } from '../core/vector/spline';
import { buildStrokeMesh } from '../core/vector/strokeMesh';
import { ROTATE_KNOB_PX } from '../core/tools/shapeTool';
import { loadMaterialBitmap } from './materialTextures';
import { pathStripBitmap, vectorTexturesSettled, vectorTexturesVersion } from './vectorTextures';

interface ShapeNode {
  item: ShapeItem;
  node: Container;
  /** Drawn with a fallback (material or strip still loading): rebuilt when textures arrive. */
  pending: boolean;
}

interface LayerNode {
  layer: Layer;
  c: Container;
}

const hexNum = (hex: string) => parseInt(hex.slice(1), 16) || 0;

export class ShapeRenderer {
  private readonly editor: Editor;
  private root: Container | null = null;
  /** Screen-space chrome: rubber band and handles. */
  private overlay: Graphics | null = null;
  private readonly layers = new Map<string, LayerNode>();
  private readonly nodes = new Map<string, ShapeNode>();
  private draft: ShapeNode | null = null;
  private dirty = new Set<string>();
  private full = true;
  private resort = new Set<string>();
  private hidden: ReadonlySet<string> = new Set();
  private draftVersion = -1;
  private stripVersion = -1;
  private materialVersion = 0;
  private seenMaterialVersion = 0;
  private overlayKey = '';
  private lastDoc: unknown = null;
  private overlaySel: ShapeItem | undefined = undefined;
  private unsub: (() => void) | null = null;
  private readonly materials = new Map<string, Texture>();
  private readonly strips = new Map<ImageBitmap, Texture>();
  private readonly loading = new Map<string, Promise<void>>();
  /** Nodes built (tests / perf). */
  builds = 0;

  constructor(editor: Editor) {
    this.editor = editor;
  }

  get container(): Container | null {
    return this.root;
  }

  // ---------------------------------------------------------------------------- lifetime

  /** `slot` = EditorScene.vectorSlots.shapes; `overlayParent` = the stage (screen space). */
  build(_app: Application, slot: Container, overlayParent: Container): void {
    this.root = new Container({ label: 'shape-layers' });
    slot.addChild(this.root);
    this.overlay = new Graphics({ label: 'shape-tool-overlay' });
    overlayParent.addChild(this.overlay);
    this.full = true;
    this.lastDoc = null;
    this.draftVersion = -1;
    this.stripVersion = -1;
    this.overlayKey = '';
    this.unsub?.();
    this.unsub = this.editor.onVector((coll, delta) => {
      if (coll === null || delta === null) this.full = true;
      else if (coll === 'shapes') {
        for (const it of delta.put) this.dirty.add(it.id);
        for (const id of delta.remove) this.dirty.add(id);
      }
    });
  }

  teardown(): void {
    this.unsub?.();
    this.unsub = null;
    for (const n of this.nodes.values()) n.node.destroy({ children: true });
    this.nodes.clear();
    this.draft?.node.destroy({ children: true });
    this.draft = null;
    for (const l of this.layers.values()) l.c.destroy({ children: true });
    this.layers.clear();
    if (this.root && !this.root.destroyed) this.root.destroy({ children: true });
    if (this.overlay && !this.overlay.destroyed) this.overlay.destroy();
    this.root = null;
    this.overlay = null;
    for (const t of this.materials.values()) t.destroy(true);
    this.materials.clear();
    for (const t of this.strips.values()) t.destroy(true);
    this.strips.clear();
    this.dirty.clear();
    this.resort.clear();
  }

  /** Every material texture and border strip asked for so far has arrived (or failed), and the
   * shapes drawn with a fallback have been rebuilt on the next frame. For pixel tests. */
  async settled(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      while (this.loading.size) await Promise.all([...this.loading.values()]);
      await vectorTexturesSettled();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!this.loading.size && this.materialVersion === this.seenMaterialVersion && this.stripVersion === vectorTexturesVersion()) return;
    }
  }

  // ---------------------------------------------------------------------------- per frame

  /** Phase 8 player render: this layer's containers, for EditorScene.renderRegion to hide. */
  containersFor(layerId: string): Container[] {
    const l = this.layers.get(layerId);
    return l ? [l.c] : [];
  }

  update(): void {
    if (!this.root) return;
    const doc = this.editor.doc;
    if (doc !== this.lastDoc || this.full) {
      this.lastDoc = doc;
      this.syncLayers();
    }
    if (this.full) {
      this.full = false;
      this.dirty.clear();
      for (const n of this.nodes.values()) n.node.destroy({ children: true });
      this.nodes.clear();
      for (const s of doc.shapes) this.put(s);
      for (const id of this.layers.keys()) this.resort.add(id);
    } else if (this.dirty.size) {
      for (const id of this.dirty) {
        const s = this.editor.vectorItem('shapes', id);
        if (s) this.put(s);
        else this.drop(id);
      }
      this.dirty.clear();
    }
    // Textures that arrived: redraw the nodes that used a fallback.
    const sv = vectorTexturesVersion();
    if (sv !== this.stripVersion || this.materialVersion !== this.seenMaterialVersion) {
      this.stripVersion = sv;
      this.seenMaterialVersion = this.materialVersion;
      for (const n of [...this.nodes.values()]) if (n.pending) this.put(n.item, true);
      if (this.draft?.pending) this.draftVersion = -1;
    }
    this.syncDraft();
    for (const id of this.resort) this.sortLayer(id);
    this.resort.clear();
    this.drawOverlay();
  }

  private syncLayers(): void {
    const root = this.root!;
    const layers = allLayers(this.editor.doc).filter((l) => l.kind === 'paths');
    const wanted = new Set(layers.map((l) => l.id));
    for (const [id, l] of this.layers) {
      if (wanted.has(id)) continue;
      l.c.destroy({ children: true });
      this.layers.delete(id);
      for (const [nid, n] of this.nodes) if (n.item.layer === id) this.nodes.delete(nid);
    }
    layers.forEach((layer, i) => {
      let l = this.layers.get(layer.id);
      if (!l) {
        l = { layer, c: new Container({ label: `shapes:${layer.id}` }) };
        root.addChild(l.c);
        this.layers.set(layer.id, l);
        // Shapes on a layer that (re)appeared (undo of a layer delete) were skipped until now.
        for (const s of this.editor.doc.shapes) if (s.layer === layer.id && !this.nodes.has(s.id)) this.put(s);
      }
      l.layer = layer;
      l.c.visible = layer.visible;
      l.c.alpha = layer.opacity;
      if (root.getChildIndex(l.c) !== i) root.setChildIndex(l.c, Math.min(i, root.children.length - 1));
    });
  }

  private put(s: ShapeItem, force = false): void {
    const have = this.nodes.get(s.id);
    if (have && have.item === s && !force) return;
    const layer = this.layers.get(s.layer);
    if (have) {
      have.node.destroy({ children: true });
      this.nodes.delete(s.id);
      if (have.item.layer !== s.layer) this.resort.add(have.item.layer);
    }
    if (!layer) return;
    const built = this.buildNode(s);
    built.node.visible = !this.hidden.has(s.id);
    layer.c.addChild(built.node);
    this.nodes.set(s.id, built);
    this.resort.add(s.layer);
  }

  private drop(id: string): void {
    const n = this.nodes.get(id);
    if (!n) return;
    n.node.destroy({ children: true });
    this.nodes.delete(id);
  }

  private sortLayer(id: string): void {
    const l = this.layers.get(id);
    if (!l) return;
    const ordered = [...this.nodes.values()].filter((n) => n.item.layer === id).sort((a, b) => compareZ(a.item, b.item));
    ordered.forEach((n, i) => {
      if (l.c.getChildIndex(n.node) !== i) l.c.setChildIndex(n.node, i);
    });
    if (this.draft && this.draft.node.parent === l.c) l.c.setChildIndex(this.draft.node, l.c.children.length - 1);
  }

  private syncDraft(): void {
    const d = vectorDrafts(this.editor);
    if (d.version === this.draftVersion) return;
    this.draftVersion = d.version;
    // Hidden committed shapes (an edited copy shown instead).
    if (d.hidden !== this.hidden) {
      for (const id of this.hidden) {
        const n = this.nodes.get(id);
        if (n) n.node.visible = true;
      }
      this.hidden = d.hidden;
      for (const id of this.hidden) {
        const n = this.nodes.get(id);
        if (n) n.node.visible = false;
      }
    }
    this.draft?.node.destroy({ children: true });
    this.draft = null;
    if (!d.shape) return;
    const built = this.buildNode(d.shape);
    const parent = this.layers.get(d.shape.layer)?.c ?? this.root!;
    parent.addChild(built.node);
    this.draft = built;
  }

  // ---------------------------------------------------------------------------- nodes

  private buildNode(s: ShapeItem): ShapeNode {
    this.builds++;
    const g = shapeGeometry(s);
    const node = new Container({ label: s.id });
    let pending = false;
    const outline = g.outline;
    if (outline.length >= 6) {
      const fill = new Graphics();
      fill.poly(outline, true);
      const def = s.fill.material ? getMaterial(s.fill.material) : undefined;
      if (def) {
        const tex = this.materialTexture(def.id);
        if (tex) {
          const repeat = effectiveRepeat(def.repeatPx, MATERIAL_SCALE_DEFAULT[this.editor.doc.mode] * (s.fill.scale ?? 1));
          const m = new Matrix().scale(repeat / tex.width, repeat / tex.height);
          fill.fill({ texture: tex, matrix: m, textureSpace: 'global', color: 0xffffff, alpha: s.fill.opacity });
        } else {
          pending = true;
          fill.fill({ color: hexNum(def.flat), alpha: s.fill.opacity });
        }
      } else fill.fill({ color: hexNum(s.fill.colour), alpha: s.fill.opacity });
      node.addChild(fill);
      if (s.border && s.border.width > 0) {
        const strip = buildStrokeMesh(outline, cumulativeLengths(outline, true), s.border.width / 2, true);
        if (strip.indices.length) {
          const period = fittedPeriod(s.border.style, s.border.width, strip.length, true);
          const uvs = strip.uvs;
          for (let i = 0; i < uvs.length; i += 2) uvs[i] /= period;
          const bmp = pathStripBitmap(s.border.style);
          if (!bmp) pending = true;
          const mesh = new Mesh({ geometry: new MeshGeometry({ positions: strip.positions, uvs, indices: strip.indices }), texture: bmp ? this.stripTexture(bmp) : Texture.WHITE });
          mesh.tint = hexNum(s.border.colour);
          node.addChild(mesh);
        }
      }
    }
    return { item: s, node, pending };
  }

  private materialTexture(id: string): Texture | null {
    const have = this.materials.get(id);
    if (have) return have;
    if (!this.loading.has(id)) {
      const root = this.root;
      const job = loadMaterialBitmap(id).then((bmp) => {
        this.loading.delete(id);
        if (!bmp || this.root !== root || !root) return;
        const source = new ImageSource({ resource: bmp, addressMode: 'repeat', scaleMode: 'linear', mipmapFilter: 'linear', autoGenerateMipmaps: true, maxAnisotropy: 4, alphaMode: 'no-premultiply-alpha' });
        this.materials.set(id, new Texture({ source }));
        this.materialVersion++;
      });
      this.loading.set(id, job);
    }
    return null;
  }

  private stripTexture(bmp: ImageBitmap): Texture {
    let t = this.strips.get(bmp);
    if (!t) {
      const source = new ImageSource({ resource: bmp, addressModeU: 'repeat', addressModeV: 'clamp-to-edge', scaleMode: 'linear', mipmapFilter: 'linear', autoGenerateMipmaps: true });
      t = new Texture({ source });
      this.strips.set(bmp, t);
    }
    return t;
  }

  // ---------------------------------------------------------------------------- overlay

  /** Rubber band + handles, redrawn only when the tool's UI state, the selection's item or the
   * camera changed. */
  private drawOverlay(): void {
    const g = this.overlay;
    if (!g) return;
    const ed = this.editor;
    const active = ed.activeToolId === SHAPE_TOOL_ID;
    const ui = shapeUi(ed);
    const sel = active ? selectedShape(ed) : undefined;
    const cam = ed.camera;
    const key = active ? `${ui.version}|${cam.version}` : 'off';
    if (key === this.overlayKey && sel === this.overlaySel) return;
    this.overlayKey = key;
    this.overlaySel = sel;
    g.clear();
    if (!active) return;
    const z = cam.zoom;
    const sx = (x: number) => x * z + cam.x;
    const sy = (y: number) => y * z + cam.y;
    const accent = 0x2f9bff;
    if (ui.drawing) {
      const pts = ui.cursor ? [...ui.drawing, ui.cursor.x, ui.cursor.y] : ui.drawing;
      g.moveTo(sx(pts[0]), sy(pts[1]));
      for (let i = 2; i < pts.length; i += 2) g.lineTo(sx(pts[i]), sy(pts[i + 1]));
      g.stroke({ width: 1.5, color: accent, alpha: 0.9 });
      for (let i = 0; i < ui.drawing.length; i += 2) g.circle(sx(ui.drawing[i]), sy(ui.drawing[i + 1]), i === 0 ? 6 : 4);
      g.fill({ color: 0xffffff }).stroke({ width: 1.5, color: accent });
    }
    if (sel) {
      const o = shapeGeometry(sel).outline;
      g.poly(o.map((v, i) => (i & 1 ? sy(v) : sx(v))), true).stroke({ width: 1.5, color: accent, alpha: 0.9 });
      const handles = shapeHandles(sel, ROTATE_KNOB_PX / z);
      for (const h of handles) {
        const x = sx(h.x), y = sy(h.y);
        if (h.kind === 'rotate') g.circle(x, y, 5);
        else if (h.kind === 'insert') g.circle(x, y, 3);
        else g.rect(x - 4, y - 4, 8, 8);
      }
      g.fill({ color: 0xffffff }).stroke({ width: 1.5, color: accent });
    }
  }
}
