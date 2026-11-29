/** The path tools' on-canvas chrome (Phase 5, render order 14 like the select gizmo): the selected
 * path's highlight and control-point handles, the draft's points while drawing, and the hints -
 * the insert-point marker, the snap ring (U11) and the close-the-loop ring. The path itself (and
 * the draft ghost) is the PathRenderer's job; this draws only the gizmo.
 *
 * Drawn in SCREEN px on the stage so handles stay the same size at every zoom. Redraws only when
 * the path selection, the vector index, the draft, the camera or the active tool changed - idle
 * costs one string compare per frame. Reads the editor; never writes to it (S1). Handle sizes are
 * the ones the tools hit-test with (vector/pathActions.ts). */
import { Graphics, type Container } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { pathGeometry } from '../core/vector/geometry';
import { PATH_EDIT_TOOL_ID, PATH_HANDLE_PX, PATH_TOOL_ID } from '../core/vector/pathActions';
import { pathSelection, selectedPath } from '../core/vector/pathSelection';
import { pathDraftOf } from '../core/tools/pathTool';

const ACCENT = 0x4fc3f7;
/** Past this many control points only the highlight is drawn (a huge freehand import). */
const MAX_HANDLES = 4000;

export class PathEditOverlay {
  private readonly g = new Graphics();
  private readonly editor: Editor;
  private last = '';

  constructor(editor: Editor, parent: Container) {
    this.editor = editor;
    this.g.label = 'path-edit-overlay';
    parent.addChild(this.g);
  }

  /** Per frame. */
  update(): void {
    const ed = this.editor;
    const tool = ed.activeToolId;
    if (tool !== PATH_TOOL_ID && tool !== PATH_EDIT_TOOL_ID) {
      if (this.last !== '') {
        this.last = '';
        this.g.clear();
      }
      return;
    }
    const sel = pathSelection(ed);
    const key = `${tool}|${sel.version}|${ed.vectorIndex.version}|${ed.camera.version}|${pathDraftOf(ed).version}`;
    if (key === this.last) return;
    this.last = key;
    this.draw();
  }

  private draw(): void {
    const g = this.g;
    const ed = this.editor;
    const c = ed.camera;
    const sx = (x: number) => x * c.zoom + c.x;
    const sy = (y: number) => y * c.zoom + c.y;
    g.clear();
    const sel = pathSelection(ed);
    const p = selectedPath(ed);
    const editing = ed.activeToolId === PATH_EDIT_TOOL_ID;

    if (p) {
      const line = pathGeometry(p).line;
      if (line.length >= 4) {
        const n = line.length >> 1;
        const stride = Math.max(1, Math.floor(n / 4000)); // a very long path: thin the highlight
        g.moveTo(sx(line[0]), sy(line[1]));
        for (let i = stride; i < n; i += stride) g.lineTo(sx(line[2 * i]), sy(line[2 * i + 1]));
        if (p.closed) g.lineTo(sx(line[0]), sy(line[1]));
        else g.lineTo(sx(line[line.length - 2]), sy(line[line.length - 1]));
        g.stroke({ width: 3, color: 0x000000, alpha: 0.35 });
        g.moveTo(sx(line[0]), sy(line[1]));
        for (let i = stride; i < n; i += stride) g.lineTo(sx(line[2 * i]), sy(line[2 * i + 1]));
        if (p.closed) g.lineTo(sx(line[0]), sy(line[1]));
        else g.lineTo(sx(line[line.length - 2]), sy(line[line.length - 1]));
        g.stroke({ width: 1, color: ACCENT, alpha: 0.95 });
      }
      const pts = p.points;
      const count = pts.length >> 1;
      if (editing && count <= MAX_HANDLES) {
        // The control polygon, faint, so the handles read as one path.
        g.moveTo(sx(pts[0]), sy(pts[1]));
        for (let i = 1; i < count; i++) g.lineTo(sx(pts[2 * i]), sy(pts[2 * i + 1]));
        if (p.closed) g.lineTo(sx(pts[0]), sy(pts[1]));
        g.stroke({ width: 1, color: 0xffffff, alpha: 0.35 });
        const h = PATH_HANDLE_PX - 2;
        for (let i = 0; i < count; i++) {
          const x = sx(pts[2 * i]);
          const y = sy(pts[2 * i + 1]);
          const selected = i === sel.point;
          const hover = i === sel.hoverPoint;
          const r = hover || selected ? h + 1 : h;
          const fill = selected ? ACCENT : 0xffffff;
          const end = !p.closed && (i === 0 || i === count - 1);
          if (end) g.circle(x, y, r).fill({ color: fill }).stroke({ width: 1, color: 0x000000 });
          else g.rect(x - r, y - r, r * 2, r * 2).fill({ color: fill }).stroke({ width: 1, color: 0x000000 });
        }
      }
    }

    // The draft's clicked points (the ghost path itself is the PathRenderer's).
    const d = pathDraftOf(ed);
    if (ed.activeToolId === PATH_TOOL_ID && d.points.length) {
      const h = 3;
      for (let i = 0; i < d.points.length; i += 2) {
        const x = sx(d.points[i]);
        const y = sy(d.points[i + 1]);
        g.rect(x - h, y - h, h * 2, h * 2).fill({ color: i === 0 ? ACCENT : 0xffffff }).stroke({ width: 1, color: 0x000000 });
      }
    }

    const hint = sel.hint;
    if (hint) {
      const x = sx(hint.x);
      const y = sy(hint.y);
      if (hint.kind === 'insert') {
        g.circle(x, y, 5).fill({ color: 0xffffff, alpha: 0.9 }).stroke({ width: 1, color: 0x000000 });
        g.moveTo(x - 3, y).lineTo(x + 3, y).moveTo(x, y - 3).lineTo(x, y + 3).stroke({ width: 1.5, color: 0x000000 });
      } else {
        g.circle(x, y, PATH_HANDLE_PX + 3).stroke({ width: 3, color: 0x000000, alpha: 0.4 });
        g.circle(x, y, PATH_HANDLE_PX + 3).stroke({ width: 1.5, color: hint.kind === 'close' ? 0x81c784 : ACCENT });
      }
    }
  }

  destroy(): void {
    this.g.destroy();
  }
}
