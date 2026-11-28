/** Grid, AoE templates, template handles, drafts, the ruler and walls/doors for the Pixi play
 * map (parity L1, L2, L4, D1-D7, D9). Pure drawing: no input handling and no React. Each part is
 * redrawn only when its inputs change identity. */
import { Container, Graphics, Text } from 'pixi.js';
import type { AoEShape } from '../../types/shape';
import { AOE_SHAPE_OPACITY, CONE_ANGLE_DEGREES, DEFAULT_MARKER_WIDTH, STROKE_SHAPE_OPACITY, THIN_LINE_WIDTH } from '../../types/shape';
import type { GridType } from '../../types/map';
import type { DoorSegment, WallSegment } from '../../types/fog';
import { DOOR_CLOSED_COLOR, DOOR_OPEN_COLOR } from '../../types/fog';
import { imagePointsToStage, type BackgroundFit, type GridBounds } from '../../utils/mapFit';
import { isTargetableShape, resizeHandlePoint, shapeSizeFeet } from '../../utils/aoeGeometry';
import type { StagePoint } from '../../utils/tokenDrag';

export const HANDLE_RADIUS = 9;
export const WALL_COLOR = '#38bdf8';
export const WALL_DRAFT_COLOR = '#f5c542';
const WALL_STROKE = 3;
const DOOR_STROKE = 5;
/** Hit width for walls/doors in stage px, as Konva's hitStrokeWidth. */
export const WALL_HIT_WIDTH = 14;

const LABEL_STYLE = { fontFamily: 'Roboto, Arial, sans-serif', fontSize: 14, fontWeight: 'bold' as const, fill: '#ffffff', stroke: { color: '#000000', width: 2 }, align: 'center' as const };

export interface GridSpecInput {
  bounds: GridBounds;
  enabled: boolean;
  size: number;
  color: string;
  thickness: number;
  type: GridType;
}

/** Square lines / hex outlines anchored at the origin (extending the bounds never moves a line). */
export function drawGrid(g: Graphics, spec: GridSpecInput): void {
  g.clear();
  if (!spec.enabled || spec.size <= 0) return;
  const { bounds, size } = spec;
  if (spec.type === 'square') {
    for (let x = Math.floor(bounds.minX / size) * size; x <= bounds.maxX; x += size) g.moveTo(x, bounds.minY).lineTo(x, bounds.maxY);
    for (let y = Math.floor(bounds.minY / size) * size; y <= bounds.maxY; y += size) g.moveTo(bounds.minX, y).lineTo(bounds.maxX, y);
  } else {
    const r = size / 2;
    const w = Math.sqrt(3) * r;
    const h = 2 * r;
    const vs = h * 0.75;
    for (let row = Math.floor((bounds.minY - h) / vs); row * vs - h < bounds.maxY; row++) {
      const y = row * vs;
      const off = Math.abs(row % 2) === 1 ? w / 2 : 0;
      const first = Math.floor((bounds.minX - w - off) / w);
      for (let x = off + first * w; x - w < bounds.maxX; x += w) {
        // Pointy-top hexagon, like Konva's RegularPolygon(sides 6).
        const pts: number[] = [];
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i - Math.PI / 2;
          pts.push(x + r * Math.cos(a), y + r * Math.sin(a));
        }
        g.poly(pts, true);
      }
    }
  }
  g.stroke({ width: spec.thickness, color: spec.color });
}

/** One template, the way MapOverlayLayer draws it. */
export function drawShape(g: Graphics, shape: AoEShape): void {
  switch (shape.type) {
    case 'circle':
      g.circle(shape.x, shape.y, Math.max(0, shape.radius)).fill({ color: shape.color, alpha: AOE_SHAPE_OPACITY });
      return;
    case 'cone': {
      if (shape.radius <= 0) return;
      const a0 = (shape.rotation * Math.PI) / 180;
      const a1 = ((shape.rotation + CONE_ANGLE_DEGREES) * Math.PI) / 180;
      g.moveTo(shape.x, shape.y).arc(shape.x, shape.y, shape.radius, a0, a1).closePath().fill({ color: shape.color, alpha: AOE_SHAPE_OPACITY });
      return;
    }
    case 'square':
    case 'rectangle': {
      const w = shape.width ?? 0;
      const h = shape.height ?? 0;
      g.rect(Math.min(shape.x, shape.x + w), Math.min(shape.y, shape.y + h), Math.abs(w), Math.abs(h)).fill({ color: shape.color, alpha: AOE_SHAPE_OPACITY });
      return;
    }
    case 'line':
    case 'thin-line':
    case 'freehand': {
      const pts = shape.points ?? [];
      if (pts.length < 2) return;
      const width = shape.strokeWidth ?? (shape.type === 'thin-line' ? THIN_LINE_WIDTH : DEFAULT_MARKER_WIDTH);
      g.moveTo(shape.x + pts[0], shape.y + pts[1]);
      for (let i = 2; i + 1 < pts.length; i += 2) g.lineTo(shape.x + pts[i], shape.y + pts[i + 1]);
      if (pts.length === 2) g.lineTo(shape.x + pts[0] + 0.01, shape.y + pts[1]);
      g.stroke({ width, color: shape.color, alpha: STROKE_SHAPE_OPACITY, cap: 'round', join: 'round' });
      return;
    }
  }
}

function feetLabel(parent: Container, at: StagePoint, text: string, flipH: boolean, flipV: boolean): void {
  if (!text) return;
  const c = new Container();
  c.position.set(at.x, at.y);
  c.scale.set(flipH ? -1 : 1, flipV ? -1 : 1);
  const t = new Text({ text, style: LABEL_STYLE, resolution: 2 });
  t.anchor.set(0.5, 0);
  t.position.set(0, -28);
  c.addChild(t);
  parent.addChild(c);
}

export class OverlayLayer {
  /** In the floor group: grid + placed templates (+ handles in select mode). */
  readonly floor = new Container();
  /** Outside the floor group (visual space): the draft template, its label and the ruler. */
  readonly visual = new Container();
  private grid = new Graphics();
  private shapes = new Container();
  private draft = new Container();
  private lastGrid: GridSpecInput | null = null;
  private lastShapes: readonly AoEShape[] | null = null;
  private lastShapeKey = '';

  constructor() {
    this.floor.eventMode = 'none';
    this.visual.eventMode = 'none';
    this.floor.addChild(this.grid, this.shapes);
    this.visual.addChild(this.draft);
  }

  setGrid(spec: GridSpecInput): void {
    const l = this.lastGrid;
    if (l && l.bounds === spec.bounds && l.enabled === spec.enabled && l.size === spec.size && l.color === spec.color && l.thickness === spec.thickness && l.type === spec.type) return;
    this.lastGrid = spec;
    drawGrid(this.grid, spec);
  }

  setShapes(
    shapes: readonly AoEShape[],
    opts: { selectable: boolean; selectedId: string | null; gridSize: number; flipH: boolean; flipV: boolean; preview?: AoEShape | null },
  ): void {
    const key = `${opts.selectable}|${opts.selectedId}|${opts.gridSize}|${opts.flipH}|${opts.flipV}`;
    if (shapes === this.lastShapes && key === this.lastShapeKey && !opts.preview) return;
    this.lastShapes = opts.preview ? null : shapes;
    this.lastShapeKey = key;
    this.shapes.removeChildren().forEach((c) => c.destroy({ children: true }));
    const g = new Graphics();
    this.shapes.addChild(g);
    for (const s of shapes) {
      const shown = opts.preview && opts.preview.id === s.id ? opts.preview : s;
      drawShape(g, shown);
    }
    if (!opts.selectable) return;
    const handles = new Graphics();
    this.shapes.addChild(handles);
    for (const s of shapes) {
      if (!isTargetableShape(s)) continue;
      const shown = opts.preview && opts.preview.id === s.id ? opts.preview : s;
      const sel = s.id === opts.selectedId;
      handles.circle(shown.x, shown.y, HANDLE_RADIUS).fill({ color: sel ? '#29b6f6' : '#ffffff', alpha: 0.9 }).stroke({ width: 1.5, color: '#000000', alpha: 0.9 });
      if (sel) {
        const h = resizeHandlePoint(shown);
        handles.circle(h.x, h.y, HANDLE_RADIUS * 0.8).fill('#ffffff').stroke({ width: 2, color: '#29b6f6' });
        feetLabel(this.shapes, { x: shown.x, y: shown.y }, shapeSizeFeet(shown, opts.gridSize), opts.flipH, opts.flipV);
      }
    }
  }

  /** Draft template + ruler, in visual space. Redrawn per pointer move - one Graphics, no React. */
  setDraft(shape: AoEShape | null, gridSize: number, ruler: { start: StagePoint; end: StagePoint } | null): void {
    this.draft.removeChildren().forEach((c) => c.destroy({ children: true }));
    if (shape) {
      const g = new Graphics();
      drawShape(g, shape);
      this.draft.addChild(g);
      if (shape.type !== 'freehand') feetLabel(this.draft, resizeHandlePoint(shape), shapeSizeFeet(shape, gridSize), false, false);
    }
    if (ruler) {
      const dx = ruler.end.x - ruler.start.x;
      const dy = ruler.end.y - ruler.start.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 2) {
        const g = new Graphics();
        dashedLine(g, ruler.start.x, ruler.start.y, ruler.end.x, ruler.end.y, 8, 6);
        g.stroke({ width: 2, color: '#ffffff' });
        g.circle(ruler.start.x, ruler.start.y, 4).fill('#ffffff');
        g.circle(ruler.end.x, ruler.end.y, 4).fill('#ffffff');
        this.draft.addChild(g);
        const boxes = gridSize > 0 ? dist / gridSize : 0;
        const t = new Text({ text: `${boxes.toFixed(1)} (${(boxes * 5).toFixed(1)} feet)`, style: LABEL_STYLE, resolution: 2 });
        t.anchor.set(0.5, 0);
        t.position.set((ruler.start.x + ruler.end.x) / 2, (ruler.start.y + ruler.end.y) / 2 - 20);
        this.draft.addChild(t);
      }
    }
  }

  destroy(): void {
    this.floor.destroy({ children: true });
    this.visual.destroy({ children: true });
  }
}

export function dashedLine(g: Graphics, x0: number, y0: number, x1: number, y1: number, dash: number, gap: number): void {
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len === 0) return;
  const ux = (x1 - x0) / len;
  const uy = (y1 - y0) / len;
  for (let d = 0; d < len; d += dash + gap) {
    const e = Math.min(len, d + dash);
    g.moveTo(x0 + ux * d, y0 + uy * d).lineTo(x0 + ux * e, y0 + uy * e);
  }
}

export class WallsLayer {
  readonly root = new Container();
  private g = new Graphics();
  private draftG = new Graphics();
  private last: { walls: readonly WallSegment[]; doors: readonly DoorSegment[]; fit: BackgroundFit; visible: boolean } | null = null;

  constructor() {
    this.root.eventMode = 'none';
    this.root.addChild(this.g, this.draftG);
  }

  set(walls: readonly WallSegment[], doors: readonly DoorSegment[], fit: BackgroundFit | null, visible: boolean): void {
    if (!fit) {
      this.g.clear();
      this.last = null;
      return;
    }
    const l = this.last;
    if (l && l.walls === walls && l.doors === doors && l.fit === fit && l.visible === visible) return;
    this.last = { walls, doors, fit, visible };
    const g = this.g;
    g.clear();
    if (!visible) return;
    for (const w of walls) {
      const p = imagePointsToStage(w.points, fit);
      if (p.length < 4) continue;
      g.moveTo(p[0], p[1]);
      for (let i = 2; i + 1 < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
    }
    g.stroke({ width: WALL_STROKE, color: WALL_COLOR, alpha: 0.9, cap: 'round', join: 'round' });
    for (const d of doors) {
      const p = imagePointsToStage(d.points, fit);
      if (p.length < 4) continue;
      if (d.open) dashedLine(g, p[0], p[1], p[2], p[3], 8, 6);
      else g.moveTo(p[0], p[1]).lineTo(p[2], p[3]);
      g.stroke({ width: DOOR_STROKE, color: d.open ? DOOR_OPEN_COLOR : DOOR_CLOSED_COLOR, alpha: 0.95, cap: 'round' });
    }
  }

  /** The segment being dragged out (image px), or null. */
  setDraft(points: number[] | null, door: boolean, fit: BackgroundFit | null): void {
    const g = this.draftG;
    g.clear();
    if (!points || points.length < 4 || !fit) return;
    const p = imagePointsToStage(points, fit);
    g.moveTo(p[0], p[1]).lineTo(p[2], p[3]);
    g.stroke(door ? { width: DOOR_STROKE, color: DOOR_CLOSED_COLOR, alpha: 0.7, cap: 'round' } : { width: WALL_STROKE, color: WALL_DRAFT_COLOR, cap: 'round', join: 'round' });
  }

  destroy(): void {
    this.root.destroy({ children: true });
  }
}
