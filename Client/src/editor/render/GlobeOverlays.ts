/** Tool previews on the Globe view (Plan/10 Session 3, GLB-S3). The flat scene draws these on its
 * own stage, which is not on screen while the globe shows; GlobeView owns one of these on the globe
 * stage instead. Nothing here goes into the globe texture: a preview follows the pointer, and
 * redrawing texture tiles on every move (each one a draw of the whole world) is what Session 1
 * avoided for the label ghost. Two techniques, picked per preview:
 *
 *   - The STAMP GHOST (core/objects/ghost.ts) is art, so it must look like the flat ghost: the
 *     ObjectRenderer's own ghost container (it keeps updating while the globe shows) is rendered
 *     into a small render texture over its image-px bounds - only when its content changes, i.e.
 *     when the pointer / options move it - and that texture is draped on the sphere as a 12 x 12
 *     grid mesh whose vertices are projected through the globe camera, only when the camera or the
 *     ghost changed. Image x past the edge simply continues past lon 180, so a ghost crossing the
 *     seam shows whole (the flat view's seam copy is the same picture, one period over).
 *   - The LAKE outline, RIVER course and the LABEL caret / selection / handles are vector chrome:
 *     their image-px geometry is projected point by point into screen px (`globeOverlayView`), the
 *     far side left out, so lines stay crisp at every zoom. The river and label overlays are the
 *     flat classes with a globe view; the lake outline is drawn here.
 *
 * The brush ring (scatter, every brush) is GlobeView's own projected sphere circle.
 * Per frame cost when idle: a few identity / string compares. */
import { Container, Graphics, Matrix, Mesh, MeshGeometry, RenderTexture, type Application } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { globeShown, globeUi, type GlobeOverlayStats } from '../core/globe/globeState';
import { drapeGrid, globeOverlayView, gridIndices, projectRuns, type OverlayView } from '../core/globe/overlayView';
import { globeScreenPerImagePx } from '../core/globe/globeMath';
import { lakeOutline } from '../core/procgen/lake';
import { getLakePreview, lakeParamsAt } from '../core/tools/freshwaterTools';
import { LabelToolOverlay } from './labelToolOverlay';
import { RiverOverlay } from './riverOverlay';
import type { EditorScene } from './EditorScene';

/** Grid cells per side of the draped ghost mesh: enough for a stamp to bend with the sphere. */
export const GHOST_GRID = 12;
/** Largest side of the ghost's render texture (px). */
const GHOST_RT_MAX = 2048;
/** Horizon fade, like the projected pins (view-space z). */
const FADE_DEPTH = 0.12;

class GlobeGhost {
  readonly mesh: Mesh<MeshGeometry>;
  private readonly geometry: MeshGeometry;
  private readonly positions = new Float32Array((GHOST_GRID + 1) ** 2 * 2);
  private readonly uvs = new Float32Array((GHOST_GRID + 1) ** 2 * 2);
  private rt: RenderTexture | null = null;
  private kids: readonly Container[] = [];
  private source: Container | null = null;
  private zoomStep = NaN;
  private rect = { x: 0, y: 0, width: 0, height: 0 };
  private alpha = 1;
  private renderSeq = 0;
  private projKey = '';
  shown = false;
  renders = 0;

  constructor() {
    this.geometry = new MeshGeometry({ positions: this.positions, uvs: this.uvs, indices: gridIndices(GHOST_GRID) });
    this.mesh = new Mesh({ geometry: this.geometry, texture: RenderTexture.EMPTY });
    this.mesh.label = 'globe-stamp-ghost';
    this.mesh.visible = false;
  }

  update(app: Application, editor: Editor, scene: EditorScene): void {
    const g = scene.objects.ghost;
    if (!g || g.destroyed || !g.visible || g.children.length === 0) {
      this.hide();
      return;
    }
    const cam = globeUi(editor).camera;
    const { width: W, height: H } = editor.doc.canvas;
    // Render-texture px per image px: the globe's scale at its centre, in device px.
    const perImage = globeScreenPerImagePx(cam, H) * app.renderer.resolution;
    const step = Math.round(Math.log2(Math.max(1e-6, perImage)) * 2);
    const kids = g.children;
    const same = g === this.source && kids.length === this.kids.length && kids.every((c, i) => c === this.kids[i]);
    if (!same || step !== this.zoomStep || !this.rt) {
      if (!this.render(app, g, perImage)) {
        this.hide();
        return;
      }
      this.source = g;
      this.kids = kids.slice();
      this.zoomStep = step;
    }
    const pk = `${cam.version}|${this.renderSeq}|${W}x${H}`;
    if (pk !== this.projKey) {
      this.projKey = pk;
      const minDepth = drapeGrid(this.positions, this.rect, GHOST_GRID, (x, y) => cam.imageToScreen(x, y, W, H));
      this.geometry.getBuffer('aPosition').update();
      const fade = Math.max(0, Math.min(1, minDepth / FADE_DEPTH));
      this.mesh.alpha = this.alpha * fade;
      this.shown = fade > 0;
      this.mesh.visible = this.shown;
    }
  }

  /** Draw the ghost container into the render texture over its image bounds. */
  private render(app: Application, g: Container, perImage: number): boolean {
    const b = g.getLocalBounds();
    if (!Number.isFinite(b.minX + b.minY + b.maxX + b.maxY) || b.maxX <= b.minX || b.maxY <= b.minY) return false;
    let s = Math.min(4, perImage);
    // Shadows' blur reaches a little past the art's bounds.
    let pad = Math.max(4, 16 / s);
    let w = b.maxX - b.minX + 2 * pad;
    let h = b.maxY - b.minY + 2 * pad;
    s = Math.max(1e-3, Math.min(s, GHOST_RT_MAX / w, GHOST_RT_MAX / h));
    pad = Math.max(4, 16 / s);
    w = b.maxX - b.minX + 2 * pad;
    h = b.maxY - b.minY + 2 * pad;
    const pw = Math.max(1, Math.ceil(w * s));
    const ph = Math.max(1, Math.ceil(h * s));
    let rt = this.rt;
    if (!rt || rt.width < pw || rt.height < ph || rt.width > pw * 2 || rt.height > ph * 2) {
      rt?.destroy(true);
      rt = this.rt = RenderTexture.create({ width: Math.min(GHOST_RT_MAX, Math.ceil(pw * 1.25)), height: Math.min(GHOST_RT_MAX, Math.ceil(ph * 1.25)), resolution: 1 });
      this.mesh.texture = rt;
    }
    this.rect = { x: b.minX - pad, y: b.minY - pad, width: pw / s, height: ph / s };
    // The ghost's own alpha goes on the mesh (a render-group root's alpha is not ours to rely on).
    const alpha = g.alpha;
    this.alpha = alpha;
    g.alpha = 1;
    try {
      app.renderer.render({ container: g, target: rt, clear: true, clearColor: [0, 0, 0, 0], transform: new Matrix(s, 0, 0, s, -this.rect.x * s, -this.rect.y * s) });
    } finally {
      g.alpha = alpha;
    }
    const u1 = pw / rt.width;
    const v1 = ph / rt.height;
    let o = 0;
    for (let j = 0; j <= GHOST_GRID; j++) {
      for (let i = 0; i <= GHOST_GRID; i++) {
        this.uvs[o++] = (u1 * i) / GHOST_GRID;
        this.uvs[o++] = (v1 * j) / GHOST_GRID;
      }
    }
    this.geometry.getBuffer('aUV').update();
    this.renderSeq++;
    this.renders++;
    return true;
  }

  hide(): void {
    if (this.mesh.visible) this.mesh.visible = false;
    this.shown = false;
    this.kids = [];
    this.source = null;
    this.projKey = '';
  }

  /** Give the render texture back (the globe was left). */
  release(): void {
    this.hide();
    this.mesh.texture = RenderTexture.EMPTY;
    this.rt?.destroy(true);
    this.rt = null;
  }

  /** After the mesh was destroyed with its parent. */
  destroyGeometry(): void {
    this.geometry.destroy();
  }
}

export class GlobeOverlays {
  /** Under the pins: the stamp ghost. */
  readonly under = new Container({ label: 'globe-overlays-under' });
  /** Over the pins: lake / river previews and the label gizmo. */
  readonly over = new Container({ label: 'globe-overlays-over' });
  private readonly editor: Editor;
  private readonly scene: EditorScene;
  private readonly ghost = new GlobeGhost();
  private readonly lake = new Graphics({ label: 'globe-lake-preview' });
  private lakeKey = '';
  private lakeShown = false;
  private lakeOutline: { key: string; pts: number[] } | null = null;
  private readonly river: RiverOverlay;
  private readonly label: LabelToolOverlay;

  constructor(editor: Editor, scene: EditorScene) {
    this.editor = editor;
    this.scene = scene;
    this.under.addChild(this.ghost.mesh);
    this.over.addChild(this.lake);
    this.river = new RiverOverlay(editor, this.over, 'globe');
    this.label = new LabelToolOverlay(editor, this.over, 'globe');
  }

  /** Once per globe frame, after the camera stepped. */
  update(app: Application, now: number): void {
    const ed = this.editor;
    if (!globeShown(ed)) return;
    this.ghost.update(app, ed, this.scene);
    const v = globeOverlayView(ed);
    this.updateLake(v);
    this.river.update();
    this.label.update(now);
  }

  /** The globe was left: free the ghost's texture, clear the chrome. */
  leave(): void {
    this.ghost.release();
    this.lake.clear();
    this.lakeKey = '';
    this.lakeShown = false;
    this.river.update(); // clears itself (its view is not showing)
    this.label.update();
  }

  destroy(): void {
    this.ghost.release();
    // The ghost mesh, the lake / river / label graphics.
    this.under.destroy({ children: true });
    this.over.destroy({ children: true });
    this.ghost.destroyGeometry();
  }

  stats(): GlobeOverlayStats {
    return {
      ghost: this.ghost.shown,
      lake: this.lakeShown,
      river: this.river.showing,
      labelCaret: this.label.drewCaret,
      labelSelection: this.label.drewSelection,
      ghostRenders: this.ghost.renders,
    };
  }

  /** The lake tool's shoreline under the pointer (FreshwaterRenderer's flat preview, projected). */
  private updateLake(v: OverlayView): void {
    const ed = this.editor;
    const g = this.lake;
    const st = getLakePreview(ed);
    const point = ed.activeToolId === 'lake' ? st.point : null;
    if (!point) {
      if (this.lakeKey) {
        this.lakeKey = '';
        this.lakeShown = false;
        this.lakeOutline = null;
        g.clear();
      }
      return;
    }
    const p = lakeParamsAt(ed, point.x, point.y);
    const shapeKey = `${p.x},${p.y},${p.size},${p.roughness},${p.detail},${p.seed},${p.stretchX ?? 1}`;
    const key = `${shapeKey}|${v.key}`;
    if (key === this.lakeKey) return;
    if (this.lakeOutline?.key !== shapeKey) this.lakeOutline = { key: shapeKey, pts: lakeOutline(p, 96).flatMap((q) => [q.x, q.y]) };
    g.clear();
    const { runs, complete } = projectRuns(this.lakeOutline.pts, v.project, true);
    this.lakeKey = key;
    this.lakeShown = runs.length > 0;
    if (!runs.length) return;
    if (complete) {
      g.poly(runs[0], false);
      g.fill({ color: 0x4aa3c8, alpha: 0.18 });
    }
    for (const r of runs) g.poly(r, false);
    g.stroke({ width: 2.5, color: 0x000000, alpha: 0.45 });
    for (const r of runs) g.poly(r, false);
    g.stroke({ width: 1.25, color: 0xffffff, alpha: 0.95 });
  }
}
