/** Walls and doors in the editor (Phase 7, Plan/03 §10). EDITOR-ONLY: walls are line-of-sight data
 * for the play map, not art, so they are never exported or published - the scene's region-render
 * hook (`beginRegionRender`) hides them like trace images and the measure line.
 *
 *   - Content (world space, `container`, above the map and pins, under the measure line): one
 *     Graphics per `walls` layer on the shown floor, redrawn only when an `onVector` delta touched
 *     that layer, the layer list / floor changed, or the zoom changed (line widths are constant in
 *     SCREEN px, so a zoom redraws; a pan costs nothing). Walls: a light core on a dark casing,
 *     readable on any floor, with a dot at each joint. Doors: DOOR_CLOSED_COLOR / DOOR_OPEN_COLOR
 *     (types/fog.ts - what the play map uses), thicker, with end posts; secret doors dashed.
 *     Candidates (auto-walls not yet accepted): dashed amber (from the map's geometry) or violet
 *     (OpenCV, from the render).
 *   - Chrome (screen space, on the stage, `ui`): the wall being drawn + rubber band, the rectangle
 *     room, the door ghost, the selection (glow + vertex handles), hover, snap / close / insert
 *     hints. Redrawn when wallUi.version or the camera moved - idle frames are one string compare.
 *   - Off the wall tools the walls are drawn a little quieter (alpha), so painting isn't fighting
 *     them; the selection chrome only shows on the wall tools.
 *
 * Reads the editor; never writes to it. `settled()` for pixel tests. */
import { Container, Graphics, type Application } from 'pixi.js';
import { allLayers } from '../core/document/createDocument';
import { layerFloor, type DoorItem, type WallItem } from '../core/document/battle';
import type { VectorCollection, VectorDelta } from '../core/document/vector';
import type { Editor } from '../core/Editor';
import { DOOR_TOOL_ID, WALL_EDIT_TOOL_ID, WALL_TOOL_ID } from '../core/battle/wallActions';
import { SELECT_TOOL_ID } from '../core/objects/objectActions';
import { WALL_HANDLE_PX, isClosedWall } from '../core/battle/walls';
import { wallUi } from '../core/battle/wallUi';
import { DOOR_CLOSED_COLOR, DOOR_OPEN_COLOR } from '../../types/fog';

const hex = (s: string) => parseInt(s.slice(1), 16);
const WALL_CORE = 0xf1f4f8;
const WALL_CASE = 0x14171f;
const CAND_GEOMETRY = 0xffb300;
const CAND_OPENCV = 0xc084fc;
const DOOR_CLOSED = hex(DOOR_CLOSED_COLOR);
const DOOR_OPEN = hex(DOOR_OPEN_COLOR);
const ACCENT = 0x4fc3f7;
const GHOST = 0x7dd3fc;

/** Screen px. */
const WALL_W = 3;
const CASE_W = 6;
const DOOR_W = 5;
const DASH = 10;
const GAP = 7;

const WALL_TOOLS = new Set([WALL_TOOL_ID, WALL_EDIT_TOOL_ID, DOOR_TOOL_ID]);

/** Moves along a polyline drawing only the "on" spans of a dash pattern (moveTo/lineTo only -
 * the caller strokes). */
export function dashPolyline(g: Graphics, pts: readonly number[], dash: number, gap: number): void {
  const period = dash + gap;
  let phase = 0;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i];
    const ay = pts[i + 1];
    const dx = pts[i + 2] - ax;
    const dy = pts[i + 3] - ay;
    const L = Math.hypot(dx, dy);
    if (L <= 0) continue;
    let s = 0;
    while (s < L) {
      const inDash = phase < dash;
      const run = Math.min(L - s, inDash ? dash - phase : period - phase);
      if (inDash) {
        g.moveTo(ax + (dx * s) / L, ay + (dy * s) / L);
        g.lineTo(ax + (dx * (s + run)) / L, ay + (dy * (s + run)) / L);
      }
      s += run;
      phase = (phase + run) % period;
    }
  }
}

function polyPath(g: Graphics, pts: readonly number[]): void {
  g.moveTo(pts[0], pts[1]);
  for (let i = 2; i + 1 < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
}

export class WallRenderer {
  private readonly editor: Editor;
  /** World-space content (walls + doors). Re-made on every build. */
  container: Container = new Container({ label: 'ww-walls' });
  /** Screen-space chrome on the stage. */
  private ui: Graphics | null = null;
  private layers = new Map<string, Graphics>();
  private dirty = new Set<string>();
  private all = true;
  private lastLayersKey = '';
  private lastZoom = -1;
  private lastUiKey = '';
  private built = false;
  private readonly unsub: () => void;

  constructor(editor: Editor) {
    this.editor = editor;
    this.unsub = editor.onVector((coll, delta) => this.onDelta(coll, delta));
  }

  build(_app: Application, slot: Container, stage: Container): void {
    this.container = new Container({ label: 'ww-walls' });
    slot.addChild(this.container);
    this.ui = new Graphics({ label: 'wall-tool-overlay' });
    stage.addChild(this.ui);
    this.layers.clear();
    this.all = true;
    this.lastLayersKey = '';
    this.lastZoom = -1;
    this.lastUiKey = '';
    this.built = true;
    this.update();
  }

  teardown(): void {
    this.container.destroy({ children: true });
    this.ui?.destroy();
    this.ui = null;
    this.layers.clear();
    this.built = false;
  }

  dispose(): void {
    this.unsub();
  }

  /** Export / publish / detect render: walls are never in a picture. */
  beginRegionRender(): () => void {
    const c = this.container;
    const v = c.visible;
    c.visible = false;
    return () => {
      if (!c.destroyed) c.visible = v;
    };
  }

  /** The scene reflects the document (pixel tests). Drawing is synchronous. */
  async settled(): Promise<void> {
    this.update();
    await new Promise((r) => setTimeout(r, 0));
    this.update();
  }

  /** Walls + doors currently drawn (tests). */
  get count(): number {
    const ids = new Set(this.layers.keys());
    const d = this.editor.doc;
    return d.walls.filter((w) => ids.has(w.layer)).length + d.doors.filter((x) => ids.has(x.layer)).length;
  }

  private onDelta(coll: VectorCollection | null, delta: VectorDelta | null): void {
    if (coll === null || delta === null) {
      this.all = true;
      return;
    }
    if (coll !== 'walls' && coll !== 'doors') return;
    for (const it of delta.put) this.dirty.add(it.layer);
    // A removed or moved item's old layer: the doc no longer has it, so redraw every layer when
    // anything is removed (rare and cheap; puts name their layer).
    if (delta.remove.length) this.all = true;
    for (const it of delta.put) {
      const before = this.layerOf.get(it.id);
      if (before && before !== it.layer) this.dirty.add(before);
    }
  }

  /** Item id -> layer it was drawn on (to redraw the old layer when an item changes layer). */
  private layerOf = new Map<string, string>();

  update(): void {
    if (!this.built) return;
    const ed = this.editor;
    const doc = ed.doc;
    const battle = doc.mode === 'battlemap';
    const floor = ed.activeFloorId;
    const shown = battle ? allLayers(doc).filter((l) => l.kind === 'walls' && l.visible && layerFloor(doc, l) === floor) : [];
    const key = shown.map((l) => `${l.id}:${l.opacity}`).join(',');
    if (key !== this.lastLayersKey) {
      this.lastLayersKey = key;
      this.all = true;
    }
    const zoom = ed.camera.zoom;
    if (zoom !== this.lastZoom) {
      this.lastZoom = zoom;
      this.all = true;
    }
    const tool = ed.activeToolId;
    this.container.alpha = WALL_TOOLS.has(tool) ? 1 : 0.6;
    if (this.all || this.dirty.size) {
      const want = new Set(shown.map((l) => l.id));
      for (const [id, g] of this.layers)
        if (!want.has(id)) {
          g.destroy();
          this.layers.delete(id);
        }
      // Keep the layer order of the document.
      shown.forEach((l, i) => {
        let g = this.layers.get(l.id);
        if (!g) {
          g = new Graphics({ label: `walls-${l.id}` });
          this.layers.set(l.id, g);
          this.dirty.add(l.id);
        }
        if (this.container.children[i] !== g) this.container.addChildAt(g, Math.min(i, this.container.children.length));
        g.alpha = l.opacity;
        if (this.all || this.dirty.has(l.id)) this.drawLayer(g, l.id);
      });
      this.all = false;
      this.dirty.clear();
    }
    this.updateUi();
  }

  private drawLayer(g: Graphics, layerId: string): void {
    const doc = this.editor.doc;
    const px = 1 / Math.max(1e-6, this.editor.camera.zoom);
    g.clear();
    const walls = doc.walls.filter((w) => w.layer === layerId);
    const doors = doc.doors.filter((d) => d.layer === layerId);
    for (const w of walls) this.layerOf.set(w.id, layerId);
    for (const d of doors) this.layerOf.set(d.id, layerId);
    const plain = walls.filter((w) => !w.candidate);
    // Casing under everything, then the cores: joints look continuous.
    if (plain.length) {
      for (const w of plain) polyPath(g, w.points);
      g.stroke({ width: CASE_W * px, color: WALL_CASE, alpha: 0.85, join: 'round', cap: 'round' });
      for (const w of plain) polyPath(g, w.points);
      g.stroke({ width: WALL_W * px, color: WALL_CORE, alpha: 1, join: 'round', cap: 'round' });
      for (const w of plain) {
        const closed = isClosedWall(w.points);
        const n = (w.points.length >> 1) - (closed ? 1 : 0);
        for (let i = 0; i < n; i++) g.circle(w.points[2 * i], w.points[2 * i + 1], 2.6 * px);
      }
      g.fill({ color: WALL_CORE }).stroke({ width: 1.2 * px, color: WALL_CASE, alpha: 0.9 });
    }
    for (const src of ['geometry', 'opencv'] as const) {
      const cand = walls.filter((w) => w.candidate === src);
      if (!cand.length) continue;
      for (const w of cand) polyPath(g, w.points);
      g.stroke({ width: CASE_W * px, color: WALL_CASE, alpha: 0.5, join: 'round', cap: 'round' });
      for (const w of cand) dashPolyline(g, w.points, DASH * px, GAP * px);
      g.stroke({ width: WALL_W * px, color: src === 'geometry' ? CAND_GEOMETRY : CAND_OPENCV, alpha: 1, cap: 'butt' });
    }
    for (const d of doors) this.drawDoor(g, d, px);
  }

  private drawDoor(g: Graphics, d: DoorItem, px: number): void {
    const [x1, y1, x2, y2] = d.points;
    const colour = d.open ? DOOR_OPEN : DOOR_CLOSED;
    g.moveTo(x1, y1).lineTo(x2, y2).stroke({ width: (DOOR_W + 3) * px, color: WALL_CASE, alpha: 0.85, cap: 'round' });
    if (d.secret) {
      dashPolyline(g, d.points, 7 * px, 5 * px);
      g.stroke({ width: DOOR_W * px, color: colour, cap: 'butt' });
    } else g.moveTo(x1, y1).lineTo(x2, y2).stroke({ width: DOOR_W * px, color: colour, cap: 'butt' });
    // End posts: short ticks across the opening.
    const L = Math.hypot(x2 - x1, y2 - y1) || 1;
    const nx = (-(y2 - y1) / L) * 6 * px;
    const ny = ((x2 - x1) / L) * 6 * px;
    for (const [x, y] of [
      [x1, y1],
      [x2, y2],
    ]) {
      g.moveTo(x - nx, y - ny).lineTo(x + nx, y + ny);
    }
    g.stroke({ width: 3 * px, color: WALL_CASE, cap: 'round' });
    // A closed door shows its leaf as a thin bar in the middle; an open one swings to the side.
    if (d.open) {
      g.moveTo(x1, y1).lineTo(x1 + nx * 2.2 + (x2 - x1) * 0.15, y1 + ny * 2.2 + (y2 - y1) * 0.15).stroke({ width: 2 * px, color: colour, alpha: 0.9, cap: 'round' });
    }
  }

  // ---------------------------------------------------------------------------- chrome

  private updateUi(): void {
    const g = this.ui;
    if (!g) return;
    const ed = this.editor;
    const tool = ed.activeToolId;
    const u = wallUi(ed);
    // ED7a 1: Select (V) picks walls and doors too - its selection draws, with handles.
    const on = (WALL_TOOLS.has(tool) || (tool === SELECT_TOOL_ID && !!u.selected)) && ed.doc.mode === 'battlemap';
    const key = on ? `${tool}|${u.version}|${ed.camera.version}|${ed.vectorIndex.version}` : '';
    if (key === this.lastUiKey) return;
    this.lastUiKey = key;
    g.clear();
    if (!on) return;
    const c = ed.camera;
    const sx = (x: number) => x * c.zoom + c.x;
    const sy = (y: number) => y * c.zoom + c.y;
    const screen = (pts: readonly number[]) => pts.map((v, i) => (i & 1 ? sy(v) : sx(v)));

    // Hover highlight (edit / door tools).
    if (u.hover && (u.hover.coll !== u.selected?.coll || u.hover.id !== u.selected?.id)) {
      const it = ed.vectorItem(u.hover.coll, u.hover.id);
      if (it) {
        polyPath(g, screen(it.points));
        g.stroke({ width: 9, color: ACCENT, alpha: 0.28, join: 'round', cap: 'round' });
      }
    }
    // Selection: glow + handles.
    const sel = u.selected ? ed.vectorItem(u.selected.coll, u.selected.id) : undefined;
    if (sel) {
      const s = screen(sel.points);
      polyPath(g, s);
      g.stroke({ width: 10, color: ACCENT, alpha: 0.35, join: 'round', cap: 'round' });
      polyPath(g, s);
      g.stroke({ width: 1.5, color: ACCENT, alpha: 1, join: 'round', cap: 'round' });
      if (tool === WALL_EDIT_TOOL_ID || tool === WALL_TOOL_ID || tool === SELECT_TOOL_ID) {
        const closed = u.selected!.coll === 'walls' && isClosedWall(sel.points);
        const n = (s.length >> 1) - (closed ? 1 : 0);
        const r = WALL_HANDLE_PX - 2;
        if (n <= 2000)
          for (let i = 0; i < n; i++) {
            const active = i === u.point;
            const hover = i === u.hoverPoint;
            g.rect(s[2 * i] - r, s[2 * i + 1] - r, 2 * r, 2 * r).fill({ color: active ? ACCENT : 0xffffff }).stroke({ width: hover ? 2.5 : 1.5, color: active ? 0xffffff : ACCENT });
          }
      }
      if ((sel as WallItem).candidate) this.badge(g, s, (sel as WallItem).candidate === 'opencv' ? 'opencv' : 'geometry');
    }
    // The wall being drawn + rubber band.
    if (u.draft.length) {
      const pts = [...u.draft];
      if (u.cursor) pts.push(u.cursor.x, u.cursor.y);
      const s = screen(pts);
      if (s.length >= 4) {
        polyPath(g, s);
        g.stroke({ width: 6, color: WALL_CASE, alpha: 0.6, join: 'round', cap: 'round' });
        polyPath(g, screen(u.draft));
        g.stroke({ width: 3, color: GHOST, alpha: 1, join: 'round', cap: 'round' });
        if (u.cursor) {
          const n = s.length;
          dashPolyline(g, [s[n - 4], s[n - 3], s[n - 2], s[n - 1]], 8, 5);
          g.stroke({ width: 3, color: GHOST, alpha: 0.9 });
          this.lengthTag(g, s[n - 4], s[n - 3], s[n - 2], s[n - 1]);
        }
      }
      const d = screen(u.draft);
      for (let i = 0; i < d.length; i += 2) g.circle(d[i], d[i + 1], i === 0 ? 5 : 3.5);
      g.fill({ color: 0xffffff }).stroke({ width: 1.5, color: GHOST });
    }
    // Straight drag / rectangle room.
    if (u.drag) {
      const { x0, y0, x1, y1, rect } = u.drag;
      const pts = rect ? [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0] : [x0, y0, x1, y1];
      const s = screen(pts);
      polyPath(g, s);
      g.stroke({ width: 6, color: WALL_CASE, alpha: 0.6, join: 'miter' });
      polyPath(g, s);
      g.stroke({ width: 3, color: GHOST, alpha: 1, join: 'miter' });
      if (rect) {
        g.rect(Math.min(s[0], s[4]), Math.min(s[1], s[5]), Math.abs(s[4] - s[0]), Math.abs(s[5] - s[1])).fill({ color: GHOST, alpha: 0.08 });
        this.lengthTag(g, s[0], s[1], s[2], s[3]);
        this.lengthTag(g, s[2], s[3], s[4], s[5]);
      } else this.lengthTag(g, s[0], s[1], s[2], s[3]);
    }
    // Door ghost.
    if (u.doorGhost) {
      const s = screen(u.doorGhost);
      g.moveTo(s[0], s[1]).lineTo(s[2], s[3]).stroke({ width: DOOR_W + 4, color: WALL_CASE, alpha: 0.6, cap: 'round' });
      g.moveTo(s[0], s[1]).lineTo(s[2], s[3]).stroke({ width: DOOR_W, color: DOOR_CLOSED, alpha: 0.75, cap: 'butt' });
      for (const [x, y] of [
        [s[0], s[1]],
        [s[2], s[3]],
      ])
        g.circle(x, y, 3.5);
      g.fill({ color: 0xffffff }).stroke({ width: 1.5, color: DOOR_CLOSED });
    }
    // Hints.
    const h = u.hint;
    if (h) {
      const x = sx(h.x);
      const y = sy(h.y);
      if (h.kind === 'close') g.circle(x, y, 10).stroke({ width: 2.5, color: 0x66bb6a });
      else if (h.kind === 'snap-wall') g.circle(x, y, 8).stroke({ width: 2, color: ACCENT });
      else if (h.kind === 'snap-grid') {
        g.moveTo(x - 6, y).lineTo(x + 6, y).moveTo(x, y - 6).lineTo(x, y + 6).stroke({ width: 1.5, color: 0xffffff, alpha: 0.9 });
      } else if (h.kind === 'insert') g.circle(x, y, 5).fill({ color: ACCENT, alpha: 0.9 }).stroke({ width: 1.5, color: 0xffffff });
    }
  }

  /** A tick across the segment (screen coords) at every grid square along it, so its length reads
   * in squares at a glance (text would cost a texture per value). */
  private lengthTag(g: Graphics, ax: number, ay: number, bx: number, by: number): void {
    const ed = this.editor;
    const grid = ed.doc.canvas.grid;
    if (grid.kind !== 'square' || grid.pxPerSquare <= 0) return;
    const step = grid.pxPerSquare * ed.camera.zoom;
    const L = Math.hypot(bx - ax, by - ay);
    if (step < 6 || L < 1 || L / step > 200) return;
    const ux = (bx - ax) / L;
    const uy = (by - ay) / L;
    for (let s = step; s < L - 0.5; s += step) {
      const x = ax + ux * s;
      const y = ay + uy * s;
      g.moveTo(x - uy * 4, y + ux * 4).lineTo(x + uy * 4, y - ux * 4);
    }
    g.stroke({ width: 1.5, color: 0xffffff, alpha: 0.85 });
  }

  /** The candidate marker next to a selected candidate: a small coloured diamond. */
  private badge(g: Graphics, s: readonly number[], src: 'geometry' | 'opencv'): void {
    const x = s[0];
    const y = s[1] - 14;
    g.poly([x, y - 6, x + 6, y, x, y + 6, x - 6, y]).fill({ color: src === 'opencv' ? CAND_OPENCV : CAND_GEOMETRY }).stroke({ width: 1.5, color: WALL_CASE });
  }
}
