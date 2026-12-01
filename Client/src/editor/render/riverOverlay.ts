/** The river tool's live preview: the meandering centreline and both banks of the river that
 * Enter would lay, from the clicked points plus the pointer, and a dot on each clicked point.
 * Drawn in SCREEN px, so lines stay crisp at every zoom.
 *
 * Cheap by construction: the stroke (spline + meander + widths, ~1 ms for a map-long river) is
 * rebuilt only when the draft or the river options change, and re-projected only when the view
 * moves; the polylines are thinned to ~2 screen px per vertex. Reads the editor; never writes it.
 *
 * Since Plan/11 UI4 it also draws the PLACED river that is selected (document/rivers.ts): the
 * same banks and centreline, with a square handle on every point of its course - the source
 * bigger - so it is clear what a drag will move. Dragging one shows the course it would become,
 * live; nothing is written until pointer-up (core/tools/riverPick.ts).
 *
 * Two instances (Plan/10 GLB-S3): the flat one on the flat stage and one the Globe view owns,
 * which projects through the globe (`globeOverlayView`; the far side is left out). Each draws only
 * while its view shows. On the globe the course is unwrapped the way `applyRiver` lays it on a
 * globe map (`unwrapRiverPoints`: each point the shorter way round from the one before), so a
 * river clicked across the seam previews as the river Enter makes. */
import { Graphics, type Container } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { courseLength } from '../core/procgen/applyRiver';
import { buildRiverStroke, meanderWavelength, riverBanks, unwrapRiverPoints, type RiverStroke } from '../core/procgen/river';
import { RIVER_TOOL_ID, currentRiverParams, riverDraftOf } from '../core/tools/riverTool';
import { RIVER_HANDLE_PX, riverCourseFor, riverUi, selectedRiver } from '../core/tools/riverPick';
import { riverItemParams } from '../core/document/rivers';
import { SELECT_TOOL_ID } from '../core/tools/selectTool';
import { globeShown } from '../core/globe/globeState';
import { flatOverlayView, globeOverlayView, projectRuns, type OverlayView } from '../core/globe/overlayView';

export class RiverOverlay {
  private readonly g = new Graphics();
  private readonly editor: Editor;
  private readonly view: 'flat' | 'globe';
  private lastDraft = -1;
  private lastView = '';
  private lastOptions: unknown = null;
  private stroke: RiverStroke | null = null;
  private shown = false;
  private lastZoomStep = NaN;

  constructor(editor: Editor, parent: Container, view: 'flat' | 'globe' = 'flat') {
    this.editor = editor;
    this.view = view;
    this.g.label = view === 'globe' ? 'globe-river-preview' : 'river-preview';
    parent.addChild(this.g);
  }

  /** The preview is on screen (Globe view stats / tests). */
  get showing(): boolean {
    return this.shown && !!this.stroke;
  }

  /** The course to draw now: the draft being clicked, or the selected placed river. `identity`
   * is what the stroke cache compares - a value that changes exactly when the course does. */
  private subject(): { points: Array<{ x: number; y: number }>; params: ReturnType<typeof currentRiverParams>; placed: boolean; version: number; identity: unknown } | null {
    const ed = this.editor;
    const d = riverDraftOf(ed);
    if (ed.activeToolId === RIVER_TOOL_ID && d.points.length) {
      return { points: d.cursor ? [...d.points, d.cursor] : d.points, params: currentRiverParams(ed, d.points), placed: false, version: d.version, identity: ed.options[RIVER_TOOL_ID] };
    }
    if (ed.activeToolId !== RIVER_TOOL_ID && ed.activeToolId !== SELECT_TOOL_ID) return null;
    const item = selectedRiver(ed);
    if (!item) return null;
    // The item object is replaced whenever the river is re-drawn, and the UI version moves on
    // every pointer sample of a handle drag - between them they cover every change.
    return { points: riverCourseFor(ed, item), params: riverItemParams(item), placed: true, version: riverUi(ed).version, identity: item };
  }

  /** Per frame. */
  update(): void {
    const ed = this.editor;
    const mine = (this.view === 'globe') === globeShown(ed);
    const subject = mine ? this.subject() : null;
    if (!subject) {
      if (this.shown) {
        this.g.clear();
        this.shown = false;
        this.stroke = null;
        this.lastDraft = -1;
      }
      return;
    }
    const v = this.view === 'globe' ? globeOverlayView(ed) : flatOverlayView(ed);
    // A placed river's look comes from its stored item, not the tool's sliders.
    const opts = subject.identity;
    if (subject.version === this.lastDraft && v.key === this.lastView && opts === this.lastOptions && this.shown) return;
    const zoomStep = Math.round(Math.log2(v.scale) * 2);
    if (subject.version !== this.lastDraft || opts !== this.lastOptions || zoomStep !== this.lastZoomStep) {
      this.lastZoomStep = zoomStep;
      let pts = subject.points;
      if (v.globe) pts = unwrapRiverPoints(pts, ed.doc.canvas.width);
      const params = subject.params;
      // Coarser where it can't be seen: ~2 screen px per sample, at most ~4000 samples, never
      // coarser than the meander's finest wiggle.
      const spacing = Math.max(2, Math.min(2 / v.scale, meanderWavelength(params.meander, params.width) / 12), courseLength(pts) / 4000);
      this.stroke = pts.length >= 2 ? buildRiverStroke(pts, params, spacing) : null;
    }
    this.lastDraft = subject.version;
    this.lastView = v.key;
    this.lastOptions = opts;
    this.draw(v, subject.points, subject.placed);
    this.shown = true;
  }

  private draw(v: OverlayView, points: Array<{ x: number; y: number }>, placed: boolean): void {
    const g = this.g;
    const W = this.editor.doc.canvas.width;
    g.clear();
    const st = this.stroke;
    if (st && st.hw.length > 1) {
      // Samples are ~2 world px apart; keep about one vertex per 2 screen px.
      const every = Math.max(1, Math.floor(2 / Math.max(1e-6, v.scale * (st.length / (st.hw.length - 1)))));
      const { left, right, centre } = riverBanks(st, every);
      const line = (xy: Float64Array) => {
        for (const run of projectRuns(xy, v.project).runs) g.poly(run, false);
      };
      // Banks: a translucent fill between them (when all of it faces the viewer), then the outlines.
      const ring = new Float64Array(left.length + right.length);
      ring.set(left, 0);
      for (let i = right.length - 2, o = left.length; i >= 0; i -= 2, o += 2) {
        ring[o] = right[i];
        ring[o + 1] = right[i + 1];
      }
      const banks = projectRuns(ring, v.project);
      if (banks.complete && banks.runs.length === 1) {
        g.poly(banks.runs[0], true);
        g.fill({ color: 0x4fc3f7, alpha: 0.35 });
      }
      line(left);
      line(right);
      g.stroke({ width: 1, color: 0x01579b, alpha: 0.9 });
      line(centre);
      g.stroke({ width: 2, color: 0x000000, alpha: 0.35 });
      line(centre);
      g.stroke({ width: 1, color: 0xffffff, alpha: 0.95 });
    }
    // The clicked points: the source bigger, so it reads as "starts here". A placed river draws
    // them as square HANDLES - the same shape every other draggable point in the editor has.
    const course = placed ? points : points.slice(0, points.length - (riverDraftOf(this.editor).cursor ? 1 : 0));
    const pts = v.globe ? unwrapRiverPoints(course, W) : course;
    pts.forEach((p, i) => {
      const s = v.project(p.x, p.y);
      if (!s) return;
      const r = i === 0 ? RIVER_HANDLE_PX : RIVER_HANDLE_PX - 2;
      const fill = i === 0 ? 0x4fc3f7 : 0xffffff;
      if (placed) g.rect(s.x - r, s.y - r, r * 2, r * 2).fill({ color: fill, alpha: 0.95 }).stroke({ width: 1, color: 0x000000 });
      else g.circle(s.x, s.y, i === 0 ? 5 : 3.5).fill({ color: fill, alpha: 0.95 }).stroke({ width: 1, color: 0x000000 });
    });
  }

  destroy(): void {
    this.g.destroy();
  }
}
