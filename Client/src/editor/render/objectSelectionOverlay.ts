/** The select tool's on-canvas chrome (Phase 4, render order 14 like the lasso overlay): an
 * outline per selected object, the selection box with its scale and rotate handles, and the
 * marquee / lasso being dragged. Drawn in SCREEN px on the stage so lines stay crisp at every zoom.
 *
 * Redraws only when the object selection's `version`, the object index, the camera or the active
 * tool changed - an idle selection costs one cheap check per frame. Reads the editor; never
 * writes to it (S1). Handle positions come from `gizmoLayout` (tools/selectTool.ts), the same
 * function the tool hit-tests with. */
import { Graphics, type Container } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { objectQuad, type Pt } from '../core/objects/geometry';
import { objectSelection, selectedObjects } from '../core/objects/objectSelection';
import { rotatePoint, selectionBounds } from '../core/objects/transform';
import { GIZMO_PAD_PX, HANDLE_PX, SELECT_TOOL_ID, gizmoLayout } from '../core/tools/selectTool';

const ACCENT = 0x4fc3f7;
/** Smart guides (Plan/11 UI4): the one colour nothing else on the canvas uses. */
const GUIDE = 0xff2fd0;
/** Past this many selected objects only the box is drawn, not every outline. */
const MAX_OUTLINES = 1500;

export class ObjectSelectionOverlay {
  private readonly g = new Graphics();
  private readonly editor: Editor;
  private last = '';

  constructor(editor: Editor, parent: Container) {
    this.editor = editor;
    parent.addChild(this.g);
  }

  /** Per frame. */
  update(): void {
    const ed = this.editor;
    const sel = objectSelection(ed);
    const key = `${sel.version}|${ed.objectIndex.version}|${ed.camera.version}|${ed.activeToolId}`;
    if (key === this.last) return;
    this.last = key;
    this.draw();
  }

  private toScreen(p: Pt): Pt {
    const c = this.editor.camera;
    return { x: p.x * c.zoom + c.x, y: p.y * c.zoom + c.y };
  }

  private draw(): void {
    const g = this.g;
    const ed = this.editor;
    const sel = objectSelection(ed);
    g.clear();
    if (ed.activeToolId !== SELECT_TOOL_ID) return;

    if (sel.active) {
      const objs = selectedObjects(ed);
      if (objs.length && objs.length <= MAX_OUTLINES) {
        for (const o of objs) {
          const q = objectQuad(o, ed.assets.get(o.asset)).map((p) => this.toScreen(p));
          g.poly(q.flatMap((p) => [p.x, p.y]), true);
        }
        g.stroke({ width: 1, color: ACCENT, alpha: 0.9 });
      }
      const gz = sel.gizmo;
      if (gz && gz.kind === 'rotate') {
        // The box turns with the selection about its centre.
        const c = gz.pivot;
        const pad = GIZMO_PAD_PX / (ed.camera.zoom || 1);
        const b = { minX: gz.box.minX - pad, minY: gz.box.minY - pad, maxX: gz.box.maxX + pad, maxY: gz.box.maxY + pad };
        const corners = [
          { x: b.minX, y: b.minY },
          { x: b.maxX, y: b.minY },
          { x: b.maxX, y: b.maxY },
          { x: b.minX, y: b.maxY },
        ].map((p) => this.toScreen(rotatePoint(p, gz.angle, c)));
        g.poly(corners.flatMap((p) => [p.x, p.y]), true).stroke({ width: 1.5, color: 0xffffff, alpha: 0.95 });
        const pc = this.toScreen(c);
        g.circle(pc.x, pc.y, 3).fill({ color: ACCENT });
      } else {
        const box = selectionBounds(objs, (id) => ed.assets.get(id));
        if (box) {
          const l = gizmoLayout(ed, box);
          const { nw, ne, se, sw } = l.corners;
          g.poly([nw.x, nw.y, ne.x, ne.y, se.x, se.y, sw.x, sw.y], true).stroke({ width: 2.5, color: 0x000000, alpha: 0.5 });
          g.poly([nw.x, nw.y, ne.x, ne.y, se.x, se.y, sw.x, sw.y], true).stroke({ width: 1, color: 0xffffff, alpha: 1 });
          if (!gz) {
            g.moveTo(l.topMid.x, l.topMid.y).lineTo(l.rot.x, l.rot.y).stroke({ width: 1, color: 0xffffff, alpha: 0.9 });
            g.circle(l.rot.x, l.rot.y, HANDLE_PX - 1).fill({ color: 0xffffff }).stroke({ width: 1, color: 0x000000 });
            const h = HANDLE_PX - 2;
            for (const p of [nw, ne, se, sw]) g.rect(p.x - h, p.y - h, h * 2, h * 2).fill({ color: 0xffffff }).stroke({ width: 1, color: 0x000000 });
          }
        }
      }
    }

    // Smart guides: 1 px magenta through everything that shares the line, a little past both ends
    // so the alignment reads at a glance.
    if (sel.guides) {
      for (const l of sel.guides) {
        const pad = 8 / (ed.camera.zoom || 1);
        const a = this.toScreen(l.axis === 'x' ? { x: l.at, y: l.from - pad } : { x: l.from - pad, y: l.at });
        const b = this.toScreen(l.axis === 'x' ? { x: l.at, y: l.to + pad } : { x: l.to + pad, y: l.at });
        g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 3, color: 0x000000, alpha: 0.35 });
        g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 1, color: GUIDE, alpha: 1 });
      }
    }

    if (sel.marquee) {
      const m = sel.marquee;
      const a = this.toScreen({ x: Math.min(m.x0, m.x1), y: Math.min(m.y0, m.y1) });
      const b = this.toScreen({ x: Math.max(m.x0, m.x1), y: Math.max(m.y0, m.y1) });
      g.rect(a.x, a.y, b.x - a.x, b.y - a.y).fill({ color: ACCENT, alpha: 0.12 }).stroke({ width: 1, color: ACCENT, alpha: 1 });
    }
    if (sel.lasso && sel.lasso.length > 1) {
      const pts = sel.lasso.map((p) => this.toScreen(p));
      g.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
      g.stroke({ width: 2, color: 0x000000, alpha: 0.5 });
      g.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
      g.stroke({ width: 1, color: ACCENT, alpha: 1 });
    }
  }

  destroy(): void {
    this.g.destroy();
  }
}
