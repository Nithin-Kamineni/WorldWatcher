/** The measure tool's line (Phase 6): the polyline (closed + filled in area mode), its points and
 * WD's interval ticks, in world space in `overlaySlots.measure` with a constant screen-px line
 * width. View-only: never in the document, and EditorScene.renderRegion hides the slot so it is
 * never exported. Shown while the measure tool is active. Redraws only when the measurement, the
 * zoom or the tool's options change; idle frames are one string compare. The readout text is a
 * DOM label (components/editor/MeasureReadout.tsx). */
import { Graphics, type Container } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { MEASURE_TOOL_ID, livePoints, measureOptions, measureState, measureTicks } from '../core/tools/measureTool';

const LINE = 0xffd54f;
const DARK = 0x1b1b1b;

export class MeasureRenderer {
  private readonly editor: Editor;
  private g: Graphics | null = null;
  private last = '';

  constructor(editor: Editor) {
    this.editor = editor;
  }

  build(slot: Container): void {
    this.g = new Graphics({ label: 'measure-line' });
    slot.addChild(this.g);
    this.last = '';
    this.update();
  }

  teardown(): void {
    this.g?.destroy();
    this.g = null;
  }

  update(): void {
    const g = this.g;
    if (!g) return;
    const ed = this.editor;
    const active = ed.activeToolId === MEASURE_TOOL_ID;
    const st = measureState(ed);
    const o = measureOptions(ed);
    const key = active ? `${st.version}|${ed.camera.zoom}|${o.area}|${o.interval}|${ed.doc.canvas.units.perPixel}` : '';
    if (key === this.last) return;
    this.last = key;
    g.clear();
    if (!active) return;
    const pts = livePoints(ed);
    if (!pts.length) return;
    const px = 1 / Math.max(1e-6, ed.camera.zoom);
    const closed = o.area && pts.length >= 6;
    if (closed) {
      g.poly(pts, true).fill({ color: LINE, alpha: 0.15 });
    }
    if (pts.length >= 4) {
      const path = () => {
        g.moveTo(pts[0], pts[1]);
        for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
        if (closed) g.closePath();
      };
      path();
      g.stroke({ width: 4.5 * px, color: DARK, alpha: 0.55, join: 'round', cap: 'round' });
      path();
      g.stroke({ width: 2 * px, color: LINE, alpha: 1, join: 'round', cap: 'round' });
    }
    const ticks = measureTicks(ed, pts);
    for (let i = 0; i < ticks.length; i += 2) g.circle(ticks[i], ticks[i + 1], 3 * px);
    if (ticks.length) g.fill({ color: DARK, alpha: 0.85 });
    for (let i = 0; i < pts.length; i += 2) g.circle(pts[i], pts[i + 1], 4 * px);
    g.fill({ color: LINE }).stroke({ width: 1.5 * px, color: DARK, alpha: 0.8 });
  }
}
