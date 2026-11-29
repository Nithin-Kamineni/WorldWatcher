/** The label tool's on-canvas chrome (Phase 6, render order 14 like the other gizmos): the
 * selected label's box, rotate and curve knobs (or spline point handles), and - while typing in
 * place - the caret and the selection highlight, both from `labelLayout` glyph positions so they
 * follow arcs and splines. The label itself (and its edited copy / ghost) is the LabelRenderer's
 * job; this draws only the gizmo.
 *
 * Drawn in SCREEN px on the stage so handles stay the same size at every zoom. Redraws only when
 * the label UI state, the vector index, the camera or the tool changed, plus twice a second for
 * the caret blink while typing - idle costs one string compare per frame. Reads the editor; never
 * writes to it (S1). Handle sizes are the ones the tool hit-tests with (labels/labelActions.ts). */
import { Graphics, type Container } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { caretAt, selectionQuads } from '../core/labels/caret';
import { LABEL_CURVE_PX, LABEL_ROTATE_PX, LABEL_TOOL_ID, labelBoxCorners, labelHandles, labelUi, panelLabel, selectedLabel } from '../core/labels/labelActions';
import { labelLayout } from '../core/labels/layout';

const ACCENT = 0x4fc3f7;
const BLINK_MS = 530;

export class LabelToolOverlay {
  private readonly g = new Graphics();
  private readonly editor: Editor;
  private last = '';

  constructor(editor: Editor, parent: Container) {
    this.editor = editor;
    this.g.label = 'label-tool-overlay';
    parent.addChild(this.g);
  }

  /** Per frame. */
  update(now = performance.now()): void {
    const ed = this.editor;
    const ui = labelUi(ed);
    const active = ed.activeToolId === LABEL_TOOL_ID;
    if (!active && !ui.edit) {
      if (this.last !== '') {
        this.last = '';
        this.g.clear();
      }
      return;
    }
    const blink = ui.edit ? Math.floor(now / BLINK_MS) & 1 : 0;
    const key = `${ed.activeToolId}|${ui.version}|${ed.vectorIndex.version}|${ed.camera.version}|${blink}`;
    if (key === this.last) return;
    this.last = key;
    this.draw(blink === 0);
  }

  private draw(caretOn: boolean): void {
    const g = this.g;
    const ed = this.editor;
    const c = ed.camera;
    const z = c.zoom;
    const sx = (x: number) => x * z + c.x;
    const sy = (y: number) => y * z + c.y;
    g.clear();
    const ui = labelUi(ed);

    if (ui.edit) {
      const item = { ...ui.edit.base, text: ui.edit.text };
      const L = labelLayout(item);
      // Faint box around the text being typed.
      const box = labelBoxCorners(item, 4 / z);
      g.poly(box.map((v, i) => (i & 1 ? sy(v) : sx(v))), true).stroke({ width: 1, color: ACCENT, alpha: 0.6 });
      const quads = selectionQuads(L, ui.edit.selStart, ui.edit.selEnd);
      for (const q of quads) g.poly(q.map((v, i) => (i & 1 ? sy(v) : sx(v))), true);
      if (quads.length) g.fill({ color: ACCENT, alpha: 0.35 });
      if (caretOn && ui.edit.selStart === ui.edit.selEnd) {
        const k = caretAt(item, L, ui.edit.selEnd);
        g.moveTo(sx(k.x0), sy(k.y0)).lineTo(sx(k.x1), sy(k.y1)).stroke({ width: 2, color: 0x000000, alpha: 0.5 });
        g.moveTo(sx(k.x0), sy(k.y0)).lineTo(sx(k.x1), sy(k.y1)).stroke({ width: 1, color: 0xffffff, alpha: 1 });
      }
      return;
    }

    const sel = selectedLabel(ed);
    if (!sel) return;
    const item = panelLabel(ed) ?? sel;
    const box = labelBoxCorners(item, 4 / z);
    const pts = box.map((v, i) => (i & 1 ? sy(v) : sx(v)));
    g.poly(pts, true).stroke({ width: 3, color: 0x000000, alpha: 0.3 });
    g.poly(pts, true).stroke({ width: 1, color: ui.picking ? 0xffb74d : ACCENT, alpha: 0.95 });
    const handles = labelHandles(item, LABEL_ROTATE_PX / z, LABEL_CURVE_PX / z);
    if (item.spline) {
      // The control polygon, faint, so the handles read as one curve.
      const sp = item.spline;
      g.moveTo(sx(item.x + sp[0]), sy(item.y + sp[1]));
      for (let i = 2; i < sp.length; i += 2) g.lineTo(sx(item.x + sp[i]), sy(item.y + sp[i + 1]));
      g.stroke({ width: 1, color: ACCENT, alpha: 0.4 });
    } else {
      // Stalks from the box to the knobs.
      const top = { x: (pts[0] + pts[2]) / 2, y: (pts[1] + pts[3]) / 2 };
      const bottom = { x: (pts[4] + pts[6]) / 2, y: (pts[5] + pts[7]) / 2 };
      for (const h of handles) {
        const from = h.kind === 'rotate' ? top : bottom;
        g.moveTo(from.x, from.y).lineTo(sx(h.x), sy(h.y));
      }
      g.stroke({ width: 1, color: ACCENT, alpha: 0.7 });
    }
    for (const h of handles) {
      const x = sx(h.x);
      const y = sy(h.y);
      if (h.kind === 'rotate') g.circle(x, y, 5);
      else if (h.kind === 'curve') g.poly([x, y - 5, x + 5, y, x, y + 5, x - 5, y], true);
      else g.rect(x - 4, y - 4, 8, 8);
    }
    g.fill({ color: 0xffffff }).stroke({ width: 1.5, color: ACCENT });
    // The anchor.
    g.circle(sx(item.x), sy(item.y), 2.5).fill({ color: ACCENT });
  }
}
