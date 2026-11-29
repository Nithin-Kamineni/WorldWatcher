/** The river tool's live preview: the meandering centreline and both banks of the river that
 * Enter would lay, from the clicked points plus the pointer, and a dot on each clicked point.
 * Drawn in SCREEN px on the stage, so lines stay crisp at every zoom.
 *
 * Cheap by construction: the stroke (spline + meander + widths, ~1 ms for a map-long river) is
 * rebuilt only when the draft or the river options change, and re-projected only when the camera
 * moves; the polylines are thinned to ~2 screen px per vertex. Reads the editor; never writes it. */
import { Graphics, type Container } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { courseLength } from '../core/procgen/applyRiver';
import { buildRiverStroke, meanderWavelength, riverBanks, type RiverStroke } from '../core/procgen/river';
import { RIVER_TOOL_ID, currentRiverParams, riverDraftOf } from '../core/tools/riverTool';

export class RiverOverlay {
  private readonly g = new Graphics();
  private readonly editor: Editor;
  private lastDraft = -1;
  private lastCamera = -1;
  private lastOptions: unknown = null;
  private stroke: RiverStroke | null = null;
  private shown = false;
  private lastZoomStep = NaN;

  constructor(editor: Editor, parent: Container) {
    this.editor = editor;
    parent.addChild(this.g);
  }

  /** Per frame. */
  update(): void {
    const ed = this.editor;
    const d = riverDraftOf(ed);
    const active = ed.activeToolId === RIVER_TOOL_ID && d.points.length > 0;
    if (!active) {
      if (this.shown) {
        this.g.clear();
        this.shown = false;
        this.stroke = null;
        this.lastDraft = -1;
      }
      return;
    }
    const opts = ed.options[RIVER_TOOL_ID];
    const cam = ed.camera.version;
    if (d.version === this.lastDraft && cam === this.lastCamera && opts === this.lastOptions && this.shown) return;
    const zoomStep = Math.round(Math.log2(ed.camera.zoom) * 2);
    if (d.version !== this.lastDraft || opts !== this.lastOptions || zoomStep !== this.lastZoomStep) {
      this.lastZoomStep = zoomStep;
      const pts = d.cursor ? [...d.points, d.cursor] : d.points;
      const params = currentRiverParams(ed, d.points);
      // Coarser where it can't be seen: ~2 screen px per sample, at most ~4000 samples, never
      // coarser than the meander's finest wiggle.
      const spacing = Math.max(2, Math.min(2 / ed.camera.zoom, meanderWavelength(params.meander, params.width) / 12), courseLength(pts) / 4000);
      this.stroke = pts.length >= 2 ? buildRiverStroke(pts, params, spacing) : null;
    }
    this.lastDraft = d.version;
    this.lastCamera = cam;
    this.lastOptions = opts;
    this.draw();
    this.shown = true;
  }

  private draw(): void {
    const g = this.g;
    const c = this.editor.camera;
    const d = riverDraftOf(this.editor);
    g.clear();
    const st = this.stroke;
    if (st && st.hw.length > 1) {
      // Samples are ~2 world px apart; keep about one vertex per 2 screen px.
      const every = Math.max(1, Math.floor(2 / Math.max(1e-6, c.zoom * (st.length / (st.hw.length - 1)))));
      const { left, right, centre } = riverBanks(st, every);
      const line = (xy: Float64Array) => {
        g.moveTo(xy[0] * c.zoom + c.x, xy[1] * c.zoom + c.y);
        for (let i = 2; i < xy.length; i += 2) g.lineTo(xy[i] * c.zoom + c.x, xy[i + 1] * c.zoom + c.y);
      };
      // Banks: a translucent fill between them, then the outlines.
      g.moveTo(left[0] * c.zoom + c.x, left[1] * c.zoom + c.y);
      for (let i = 2; i < left.length; i += 2) g.lineTo(left[i] * c.zoom + c.x, left[i + 1] * c.zoom + c.y);
      for (let i = right.length - 2; i >= 0; i -= 2) g.lineTo(right[i] * c.zoom + c.x, right[i + 1] * c.zoom + c.y);
      g.closePath();
      g.fill({ color: 0x4fc3f7, alpha: 0.35 });
      line(left);
      line(right);
      g.stroke({ width: 1, color: 0x01579b, alpha: 0.9 });
      line(centre);
      g.stroke({ width: 2, color: 0x000000, alpha: 0.35 });
      line(centre);
      g.stroke({ width: 1, color: 0xffffff, alpha: 0.95 });
    }
    // The clicked points: the source bigger, so it reads as "starts here".
    d.points.forEach((p, i) => {
      const x = p.x * c.zoom + c.x;
      const y = p.y * c.zoom + c.y;
      g.circle(x, y, i === 0 ? 5 : 3.5).fill({ color: i === 0 ? 0x4fc3f7 : 0xffffff, alpha: 0.95 }).stroke({ width: 1, color: 0x000000 });
    });
  }

  destroy(): void {
    this.g.destroy();
  }
}
