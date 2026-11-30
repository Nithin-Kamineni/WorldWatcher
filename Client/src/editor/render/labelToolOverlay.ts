/** The label tool's on-canvas chrome (Phase 6, render order 14 like the other gizmos): the
 * selected label's box, rotate and curve knobs (or spline point handles), and - while typing in
 * place - the caret and the selection highlight, both from `labelLayout` glyph positions so they
 * follow arcs and splines. The label itself (and its edited copy / ghost) is the LabelRenderer's
 * job; this draws only the gizmo.
 *
 * Drawn in SCREEN px so handles stay the same size at every zoom. Redraws only when the label UI
 * state, the vector index, the view or the tool changed, plus twice a second for the caret blink
 * while typing - idle costs one string compare per frame. Reads the editor; never writes to it
 * (S1). Handle sizes are the ones the tool hit-tests with (labels/labelActions.ts).
 *
 * Two instances (Plan/10 GLB-S3): the flat one on the flat stage, and one the Globe view owns on
 * its own stage, which projects every point through the globe (`globeOverlayView`) - the caret and
 * selection sit on the typed text wherever it is on the sphere, box edges follow the curvature,
 * and anything on the far side is left out. Each draws only while its view shows. Image-px handle
 * offsets use `editor.camera.zoom` in both (on the globe that is the tangent camera the tool
 * hit-tests with). */
import { Graphics, type Container } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { caretAt, selectionQuads } from '../core/labels/caret';
import { LABEL_CURVE_PX, LABEL_ROTATE_PX, LABEL_TOOL_ID, labelBoxCorners, labelHandles, labelUi, panelLabel, selectedLabel } from '../core/labels/labelActions';
import { labelLayout } from '../core/labels/layout';
import { globeShown } from '../core/globe/globeState';
import { densifyRing, flatOverlayView, globeOverlayView, projectPolygon, projectRuns, type OverlayView } from '../core/globe/overlayView';

const ACCENT = 0x4fc3f7;
const BLINK_MS = 530;
/** Box edges are split this many times on the globe, so a long label's box bends with the sphere. */
const GLOBE_EDGE_STEPS = 8;

export class LabelToolOverlay {
  private readonly g = new Graphics();
  private readonly editor: Editor;
  private readonly view: 'flat' | 'globe';
  private last = '';
  /** What the last draw showed (Globe view stats / tests). */
  drewCaret = false;
  drewSelection = false;

  constructor(editor: Editor, parent: Container, view: 'flat' | 'globe' = 'flat') {
    this.editor = editor;
    this.view = view;
    this.g.label = view === 'globe' ? 'globe-label-tool-overlay' : 'label-tool-overlay';
    parent.addChild(this.g);
  }

  /** Per frame. */
  update(now = performance.now()): void {
    const ed = this.editor;
    const ui = labelUi(ed);
    const active = ed.activeToolId === LABEL_TOOL_ID;
    // Each instance draws only while its own view is on screen.
    const mine = (this.view === 'globe') === globeShown(ed);
    if ((!active && !ui.edit) || !mine) {
      if (this.last !== '') {
        this.last = '';
        this.g.clear();
        this.drewCaret = this.drewSelection = false;
      }
      return;
    }
    const v = this.view === 'globe' ? globeOverlayView(ed) : flatOverlayView(ed);
    const blink = ui.edit ? Math.floor(now / BLINK_MS) & 1 : 0;
    const key = `${ed.activeToolId}|${ui.version}|${ed.vectorIndex.version}|${ed.camera.version}|${v.key}|${blink}`;
    if (key === this.last) return;
    this.last = key;
    this.draw(v, blink === 0);
  }

  destroy(): void {
    this.g.destroy();
  }

  private draw(v: OverlayView, caretOn: boolean): void {
    const g = this.g;
    const ed = this.editor;
    const z = ed.camera.zoom;
    const pt = v.project;
    g.clear();
    this.drewCaret = this.drewSelection = false;
    const ui = labelUi(ed);
    /** A box outline: one closed polygon on the flat view; on the globe, its edges bent along the
     * sphere (open runs, the closing point repeated; the far side left out). */
    const box = (corners: number[]): Array<{ pts: number[]; closed: boolean }> => {
      if (!v.globe) return [{ pts: projectPolygon(corners, pt)!, closed: true }];
      return projectRuns(densifyRing(corners, GLOBE_EDGE_STEPS), pt, true).runs.map((r) => ({ pts: r, closed: false }));
    };

    if (ui.edit) {
      const item = { ...ui.edit.base, text: ui.edit.text };
      const L = labelLayout(item);
      // Faint box around the text being typed.
      for (const b of box(labelBoxCorners(item, 4 / z))) g.poly(b.pts, b.closed).stroke({ width: 1, color: ACCENT, alpha: 0.6 });
      const quads = selectionQuads(L, ui.edit.selStart, ui.edit.selEnd);
      for (const q of quads) {
        const s = projectPolygon(q, pt);
        if (!s) continue;
        g.poly(s, true);
        this.drewSelection = true;
      }
      if (this.drewSelection) g.fill({ color: ACCENT, alpha: 0.35 });
      if (caretOn && ui.edit.selStart === ui.edit.selEnd) {
        const k = caretAt(item, L, ui.edit.selEnd);
        const a = pt(k.x0, k.y0);
        const b = pt(k.x1, k.y1);
        if (a && b) {
          g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 2, color: 0x000000, alpha: 0.5 });
          g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 1, color: 0xffffff, alpha: 1 });
          this.drewCaret = true;
        }
      }
      return;
    }

    const sel = selectedLabel(ed);
    if (!sel) return;
    const item = panelLabel(ed) ?? sel;
    const corners = labelBoxCorners(item, 4 / z);
    const pts = projectPolygon(corners, pt);
    for (const b of box(corners)) {
      g.poly(b.pts, b.closed).stroke({ width: 3, color: 0x000000, alpha: 0.3 });
      g.poly(b.pts, b.closed).stroke({ width: 1, color: ui.picking ? 0xffb74d : ACCENT, alpha: 0.95 });
    }
    const handles = labelHandles(item, LABEL_ROTATE_PX / z, LABEL_CURVE_PX / z);
    if (item.spline) {
      // The control polygon, faint, so the handles read as one curve.
      const sp = item.spline;
      const ctrl: number[] = [];
      for (let i = 0; i < sp.length; i += 2) ctrl.push(item.x + sp[i], item.y + sp[i + 1]);
      for (const run of projectRuns(ctrl, pt).runs) g.poly(run, false);
      g.stroke({ width: 1, color: ACCENT, alpha: 0.4 });
    } else if (pts) {
      // Stalks from the box to the knobs.
      const top = { x: (pts[0] + pts[2]) / 2, y: (pts[1] + pts[3]) / 2 };
      const bottom = { x: (pts[4] + pts[6]) / 2, y: (pts[5] + pts[7]) / 2 };
      for (const h of handles) {
        const to = pt(h.x, h.y);
        if (!to) continue;
        const from = h.kind === 'rotate' ? top : bottom;
        g.moveTo(from.x, from.y).lineTo(to.x, to.y);
      }
      g.stroke({ width: 1, color: ACCENT, alpha: 0.7 });
    }
    for (const h of handles) {
      const p = pt(h.x, h.y);
      if (!p) continue;
      const { x, y } = p;
      if (h.kind === 'rotate') g.circle(x, y, 5);
      else if (h.kind === 'curve') g.poly([x, y - 5, x + 5, y, x, y + 5, x - 5, y], true);
      else g.rect(x - 4, y - 4, 8, 8);
    }
    g.fill({ color: 0xffffff }).stroke({ width: 1.5, color: ACCENT });
    // The anchor.
    const a = pt(item.x, item.y);
    if (a) g.circle(a.x, a.y, 2.5).fill({ color: ACCENT });
  }
}
