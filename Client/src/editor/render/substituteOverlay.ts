/** The amber ⇄ badges on substituted stamps (Plan/11 UI4, W15; ED8a 4).
 *
 * Drawn in SCREEN px on the stage, like the selection gizmo, so the badges stay one size at every
 * zoom and - being outside the world container - can never reach an export or a publish.
 *
 * Only while the import report's "Highlight substitutes on the map" switch is on, so a map that
 * was never imported, or whose substitutes are all settled, costs one string compare a frame.
 * Reads the editor, never writes (S1). */
import { Graphics, type Container } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { substituteUi, substitutedObjects } from '../core/objects/substitutes';

const AMBER = 0xffb300;
/** Badge radius, screen px. */
const R = 8;
/** Past this many the map is a sea of badges; draw the first N and let the report list the rest. */
const MAX_BADGES = 400;

export class SubstituteOverlay {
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
    const ui = substituteUi(ed);
    const key = ui.highlight ? `${ui.version}|${ed.objectIndex.version}|${ed.camera.version}` : 'off';
    if (key === this.last) return;
    this.last = key;
    this.draw();
  }

  private draw(): void {
    const g = this.g;
    const ed = this.editor;
    g.clear();
    if (!substituteUi(ed).highlight) return;
    const c = ed.camera;
    const list = substitutedObjects(ed).slice(0, MAX_BADGES);
    for (const { obj } of list) {
      const x = obj.x * c.zoom + c.x;
      const y = obj.y * c.zoom + c.y;
      g.circle(x, y, R).fill({ color: 0x000000, alpha: 0.45 });
      g.circle(x, y, R - 1.5).fill({ color: AMBER, alpha: 0.95 });
      // A ⇄: two short arrows, one over the other.
      const a = R * 0.45;
      g.moveTo(x - a, y - a * 0.6).lineTo(x + a, y - a * 0.6);
      g.moveTo(x + a * 0.35, y - a * 1.1).lineTo(x + a, y - a * 0.6);
      g.moveTo(x + a, y + a * 0.6).lineTo(x - a, y + a * 0.6);
      g.moveTo(x - a * 0.35, y + a * 1.1).lineTo(x - a, y + a * 0.6);
      g.stroke({ width: 1.4, color: 0x1a1a1a, alpha: 0.95 });
    }
  }

  dispose(): void {
    this.g.destroy();
  }
}
