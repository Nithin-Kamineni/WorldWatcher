/** The lasso's on-canvas chrome: the committed selection as marching ants, the lasso being drawn
 * (with its rubber band in polygon mode) and the paste ghost. Drawn in SCREEN px on the stage
 * (not the world), so dashes and line widths stay crisp at every zoom.
 *
 * Redraws only when the selection's `version`, the camera, or the ants' phase (8 steps a second)
 * changed - an idle selection costs one cheap check per frame. Reads `editor.selection`; never
 * writes to the editor (S1). */
import { Graphics, type Container } from 'pixi.js';
import type { Editor } from '../core/Editor';
import type { Pt } from '../core/raster/polygon';

const DASH = 6;
const ANT_FPS = 8;

export class SelectionOverlay {
  private readonly g = new Graphics();
  private lastVersion = -1;
  private lastCamera = -1;
  private lastPhase = -1;
  private readonly editor: Editor;

  constructor(editor: Editor, parent: Container) {
    this.editor = editor;
    parent.addChild(this.g);
  }

  /** Per frame. */
  update(now: number): void {
    const sel = this.editor.selection;
    const cam = this.editor.camera;
    const animated = sel.paths.length > 0 || !!sel.ghost;
    const phase = animated ? Math.floor((now / 1000) * ANT_FPS) % (DASH * 2) : 0;
    if (sel.version === this.lastVersion && cam.version === this.lastCamera && phase === this.lastPhase) return;
    this.lastVersion = sel.version;
    this.lastCamera = cam.version;
    this.lastPhase = phase;
    this.draw(phase);
  }

  private toScreen(p: Pt): Pt {
    const c = this.editor.camera;
    return { x: p.x * c.zoom + c.x, y: p.y * c.zoom + c.y };
  }

  private draw(phase: number): void {
    const g = this.g;
    const sel = this.editor.selection;
    g.clear();
    // Committed selection: black under-stroke, white dashes on top, the dashes crawling.
    if (sel.paths.length) {
      const rings = sel.paths.map((p) => p.map((q) => this.toScreen(q)));
      for (const r of rings) poly(g, r, true);
      g.stroke({ width: 1, color: 0x000000, alpha: 0.85 });
      for (const r of rings) dashed(g, r, true, phase);
      g.stroke({ width: 1, color: 0xffffff, alpha: 1 });
    }
    // The lasso being drawn.
    if (sel.draft && sel.draft.length) {
      const pts = sel.draft.map((q) => this.toScreen(q));
      if (sel.draftCursor) pts.push(this.toScreen(sel.draftCursor));
      poly(g, pts, false);
      g.stroke({ width: 2, color: 0x000000, alpha: 0.6 });
      poly(g, pts, false);
      g.stroke({ width: 1, color: 0xffffff, alpha: 1 });
      // The first point, so a polygon lasso shows where to click to close it.
      const f = pts[0];
      g.circle(f.x, f.y, 4).fill({ color: 0xffffff, alpha: 0.9 }).stroke({ width: 1, color: 0x000000 });
    }
    // Paste ghost: the clipboard's outline where it would land.
    if (sel.ghost && sel.clipboard) {
      const { dx, dy } = sel.ghost;
      const rings = sel.clipboard.paths.map((p) => p.map((q) => this.toScreen({ x: q.x + dx, y: q.y + dy })));
      for (const r of rings) poly(g, r, true);
      g.fill({ color: 0xffffff, alpha: 0.12 });
      for (const r of rings) dashed(g, r, true, phase);
      g.stroke({ width: 1.5, color: 0xffd54f, alpha: 1 });
    }
  }

  destroy(): void {
    this.g.destroy();
  }
}

function poly(g: Graphics, pts: Pt[], closed: boolean): void {
  if (pts.length < 2) return;
  g.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
  if (closed) g.closePath();
}

/** Dashes of DASH px on / off along a polyline, offset by `phase` px (Pixi has no dash style). */
function dashed(g: Graphics, pts: Pt[], closed: boolean, phase: number): void {
  const n = closed ? pts.length : pts.length - 1;
  let d = -phase; // distance along the path where the current period started
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    let t = 0;
    while (t < len) {
      const pos = ((((t - d) % (DASH * 2)) + DASH * 2) % (DASH * 2));
      const on = pos < DASH;
      const step = Math.min(len - t, (on ? DASH : DASH * 2) - pos);
      if (on) {
        g.moveTo(a.x + ((b.x - a.x) * t) / len, a.y + ((b.y - a.y) * t) / len);
        g.lineTo(a.x + ((b.x - a.x) * (t + step)) / len, a.y + ((b.y - a.y) * (t + step)) / len);
      }
      t += step;
    }
    d -= len;
  }
}
