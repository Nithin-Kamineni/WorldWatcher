/** Plan 12 S8: the Magic view's glow - ONE Graphics in `EditorScene.overlaySlots.climate` (above the
 * graded map, under the grid, boxes and labels), drawn additively so the ley lines and nexuses shine
 * through whatever is under them. The lines themselves are the "Ley lines" paths (the view shows the
 * magic layers even when hidden, render/viewHider.ts); this adds the halo the eye reads as magic.
 *
 *   - Built once per (paths, pins, magic record) identity while the Magic view is up - never per
 *     frame; nothing exists on any other view.
 *   - Editor-only: `beginRegionRender` hides it (exports, minimap, publish never contain it); the
 *     Globe view's texture draws it (EditorScene invalidates the globe on `version`).
 *   - Context loss: `build()` drops the Graphics; the next update re-makes it from the document.
 * Reads the editor; never writes to it. */
import { Container, Graphics } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { mapViewState } from '../core/view/mapView';
import { LEY_COLOUR, PLANE_COLOURS, ZONE_COLOURS } from '../core/worldgen/applyMagic';
import { normalizeMagicRecord } from '../core/worldgen/magic/record';

export class MagicOverlayRenderer {
  readonly editor: Editor;
  container: Container = new Container({ label: 'magic-overlay' });
  /** Bumps whenever what it draws changes (the globe texture redraws on it). */
  version = 0;
  private built = false;
  private g: Graphics | null = null;
  private key: readonly unknown[] = [];

  constructor(editor: Editor) {
    this.editor = editor;
  }

  build(slot: Container): void {
    this.container = new Container({ label: 'magic-overlay' });
    this.container.visible = false;
    slot.addChild(this.container);
    this.built = true;
    this.g = null;
    this.key = [];
    this.version++;
  }

  teardown(): void {
    this.g?.destroy();
    this.g = null;
    this.key = [];
    if (!this.container.destroyed) this.container.destroy({ children: true });
    this.built = false;
  }

  /** Per frame: a view compare and three identity compares. */
  update(): void {
    if (!this.built) return;
    const doc = this.editor.doc;
    const on = mapViewState(this.editor).view === 'magic' && !!doc.magic;
    if (!on) {
      if (this.g) {
        this.g.destroy();
        this.g = null;
        this.key = [];
        this.container.visible = false;
        this.version++;
      }
      return;
    }
    const key = [doc.paths, doc.pins, doc.magic, doc.canvas] as const;
    if (this.g && key.every((k, i) => k === this.key[i])) return;
    this.key = key;
    this.g?.destroy();
    this.g = this.draw();
    this.container.addChild(this.g);
    this.container.visible = true;
    this.version++;
  }

  private draw(): Graphics {
    const doc = this.editor.doc;
    const rec = normalizeMagicRecord(doc.magic);
    const g = new Graphics();
    g.blendMode = 'add';
    if (!rec) return g;
    const s = Math.max(1, Math.max(doc.canvas.width, doc.canvas.height) / 4096);
    const paths = new Map(doc.paths.map((p) => [p.id, p]));
    const colour = Number.parseInt(LEY_COLOUR.slice(1), 16);
    // two soft passes per line: a wide faint halo, then a narrower brighter core
    for (const [width, alpha] of [
      [14, 0.12],
      [6, 0.22],
    ] as const) {
      for (const l of rec.leyLines)
        for (const id of l.pathIds) {
          const p = paths.get(id);
          if (!p || p.points.length < 4) continue;
          g.moveTo(p.points[0], p.points[1]);
          for (let k = 2; k + 1 < p.points.length; k += 2) g.lineTo(p.points[k], p.points[k + 1]);
          g.stroke({ width: width * s * (0.6 + 0.25 * l.power), color: colour, alpha, cap: 'round', join: 'round' });
        }
    }
    // nexus halos, bigger with power
    const pins = new Map(doc.pins.map((p) => [p.id, p]));
    for (const n of rec.nexuses) {
      const p = pins.get(n.pinId);
      if (!p) continue;
      for (const [r, a] of [
        [26, 0.1],
        [14, 0.2],
        [6, 0.35],
      ] as const) {
        g.circle(p.x, p.y, r * s * (0.7 + 0.3 * n.power));
        g.fill({ color: n.kind === 'mithril' ? 0xcfe8ff : colour, alpha: a });
      }
    }
    // a faint aura over each zone's centre in its own colour (the zone itself is the region)
    const regions = new Map(doc.regions.map((r) => [r.id, r]));
    for (const z of rec.zones) {
      const r = regions.get(z.regionId);
      if (!r || r.points.length < 6) continue;
      g.poly(r.points);
      g.fill({ color: Number.parseInt((z.plane ? PLANE_COLOURS[z.plane] : ZONE_COLOURS[z.kind]).slice(1), 16), alpha: z.kind === 'dead' ? 0 : 0.12 });
    }
    return g;
  }

  /** Exports, the minimap and the published render never draw it. Returns the restore. */
  beginRegionRender(): () => void {
    const v = this.container.visible;
    this.container.visible = false;
    return () => {
      if (!this.container.destroyed) this.container.visible = v;
    };
  }
}
