/** Plan 12 S10 R8: the Reveal / Hide tools' path draft ("Reveal by: Path") - the band that will be
 * revealed (its real width, translucent) plus the centre line and its points, in world space in
 * `overlaySlots.measure` (view-only: EditorScene.renderRegion hides that slot, so it never
 * exports). Redraws only when the draft (`revealDraft(editor).version`), the zoom, the width or
 * the tool changes; idle frames are one string compare. */
import { Graphics, type Container } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { isUnexploredTool, revealByOf, revealDraft, revealPathWidth, UNEXPLORED_HIDE_TOOL_ID } from '../core/tools/unexploredTools';

const REVEAL = 0x7fd6ff;
const HIDE = 0xd9a441;
const DARK = 0x1b1b1b;

export class RevealDraftRenderer {
  private readonly editor: Editor;
  private g: Graphics | null = null;
  private last = '';

  constructor(editor: Editor) {
    this.editor = editor;
  }

  build(slot: Container): void {
    this.g = new Graphics({ label: 'reveal-draft' });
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
    const active = isUnexploredTool(ed.activeToolId) && revealByOf(ed) === 'path';
    const d = revealDraft(ed);
    const width = active ? revealPathWidth(ed) : 0;
    const key = active && d.points.length ? `${d.version}|${ed.camera.zoom}|${width}|${ed.activeToolId}` : '';
    if (key === this.last) return;
    this.last = key;
    g.clear();
    if (!key) return;
    const pts = d.hover ? [...d.points, d.hover.x, d.hover.y] : d.points;
    const px = 1 / Math.max(1e-6, ed.camera.zoom);
    const colour = ed.activeToolId === UNEXPLORED_HIDE_TOOL_ID ? HIDE : REVEAL;
    const line = () => {
      g.moveTo(pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    };
    if (pts.length >= 4) {
      line();
      g.stroke({ width, color: colour, alpha: 0.28, join: 'round', cap: 'round' });
      line();
      g.stroke({ width: 4 * px, color: DARK, alpha: 0.5, join: 'round', cap: 'round' });
      line();
      g.stroke({ width: 2 * px, color: colour, alpha: 1, join: 'round', cap: 'round' });
    } else {
      g.circle(pts[0], pts[1], width / 2).fill({ color: colour, alpha: 0.28 });
    }
    for (let i = 0; i < d.points.length; i += 2) g.circle(d.points[i], d.points[i + 1], 4 * px);
    g.fill({ color: colour }).stroke({ width: 1.5 * px, color: DARK, alpha: 0.8 });
  }
}
