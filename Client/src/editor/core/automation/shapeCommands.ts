/** Phase 5 shape commands for the automation bridge: add, update, remove, list and select shapes
 * (polygon / rect / ellipse with a material or flat fill and an optional border). Each runs the
 * same code as the shape tool and its menu (vector/shapeActions.ts) - one undo step per command,
 * or the batch's step. Pure. */
import { findLayer } from '../document/createDocument';
import { PATH_STYLES, normalizeShape, type PathStyle, type ShapeBorder, type ShapeFill, type ShapeItem, type ShapeKind } from '../document/vector';
import type { Editor } from '../Editor';
import { MATERIALS, getMaterial } from '../paint/materials';
import { SHAPE_TOOL_ID, addShape, defaultBorderWidth, deleteShapes, orderShape, selectShape, shapeUi, updateShape, type ShapeOrder } from '../vector/shapeActions';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const HEX = /^#[0-9a-fA-F]{6}$/;

interface FillArgs {
  material?: string;
  colour?: string;
  opacity?: number;
  scale?: number;
}
interface BorderArgs {
  style?: string;
  colour?: string;
  width?: number;
}
interface BoxArgs {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rotation?: number;
}
interface AddArgs {
  kind: ShapeKind;
  points?: Array<{ x: number; y: number }>;
  box?: BoxArgs;
  fill?: FillArgs;
  border?: BorderArgs | false;
  layer?: string;
  select?: boolean;
}
interface UpdateArgs {
  id: string;
  points?: Array<{ x: number; y: number }>;
  box?: BoxArgs;
  fill?: FillArgs;
  border?: BorderArgs | false;
  order?: ShapeOrder;
}

const DEG = Math.PI / 180;

const fillSchema = S.obj(
  {
    material: S.str(`A material id (${MATERIALS.map((m) => m.id).join(', ')}), or "" for a flat colour.`),
    colour: S.str('#rrggbb - the flat colour (used when there is no material).'),
    opacity: S.num('0..1, default 1.', { minimum: 0, maximum: 1 }),
    scale: S.num('Material repeat multiplier, default 1.', { minimum: 0.05, maximum: 16 }),
  },
  [],
  'Fill. Omitted fields keep the current value (update) or the shape tool\'s option (add).',
);
const borderSchema = S.any(`Border: false for none, or { style (${PATH_STYLES.join(', ')}), colour #rrggbb, width px }.`);
const pointsSchema = S.arr(S.obj({ x: S.num(), y: S.num() }, ['x', 'y']), 'Polygon outline, world px, at least 3 points.', { minItems: 3, maxItems: 10000 });
const boxSchema = S.obj(
  { cx: S.num('Centre x, world px.'), cy: S.num('Centre y.'), rx: S.num('Half width, px.', { minimum: 0.5 }), ry: S.num('Half height, px.', { minimum: 0.5 }), rotation: S.num('Degrees clockwise, default 0.') },
  ['cx', 'cy', 'rx', 'ry'],
  'rect / ellipse: centre, half sizes and rotation.',
);

function flatPoints(pts: Array<{ x: number; y: number }>): number[] {
  const out: number[] = [];
  for (const p of pts) out.push(p.x, p.y);
  return out;
}

function toBox(b: BoxArgs): NonNullable<ShapeItem['box']> {
  const box: NonNullable<ShapeItem['box']> = { cx: b.cx, cy: b.cy, rx: b.rx, ry: b.ry };
  const r = (b.rotation ?? 0) * DEG;
  if (Math.abs(r) > 1e-9) box.rot = Math.atan2(Math.sin(r), Math.cos(r));
  return box;
}

function fillPatch(a: FillArgs | undefined): Partial<ShapeFill> {
  const out: Partial<ShapeFill> = {};
  if (!a) return out;
  if (a.material !== undefined) {
    if (a.material && !getMaterial(a.material)) throw new AutomationError(`Unknown material "${a.material}".`);
    out.material = a.material || null;
  }
  if (a.colour !== undefined) {
    if (!HEX.test(a.colour)) throw new AutomationError(`Colour "${a.colour}" is not #rrggbb.`);
    out.colour = a.colour;
  }
  if (a.opacity !== undefined) out.opacity = a.opacity;
  if (a.scale !== undefined) out.scale = a.scale;
  return out;
}

function borderOf(cur: ShapeBorder | null | undefined, a: BorderArgs | false | undefined, ed: Editor): ShapeBorder | null | undefined {
  if (a === undefined) return undefined;
  if (a === false || a === null) return null;
  if (typeof a !== 'object') throw new AutomationError('border must be false or an object.');
  const style = (a.style ?? cur?.style ?? 'solid') as PathStyle;
  if (!(PATH_STYLES as readonly string[]).includes(style)) throw new AutomationError(`Unknown border style "${a.style}".`);
  const colour = a.colour ?? cur?.colour ?? '#3b2a1a';
  if (!HEX.test(colour)) throw new AutomationError(`Colour "${colour}" is not #rrggbb.`);
  const width = a.width ?? cur?.width ?? defaultBorderWidth(ed.doc.mode, ed.doc.canvas.grid.pxPerSquare);
  if (!(width > 0)) throw new AutomationError('border.width must be > 0.');
  return { style, colour, width };
}

function shapeOut(s: ShapeItem) {
  const { box, ...rest } = s;
  return box ? { ...rest, box: { cx: box.cx, cy: box.cy, rx: box.rx, ry: box.ry, rotation: box.rot ? Math.round((box.rot / DEG) * 1000) / 1000 : 0 } } : rest;
}

function need(ed: Editor, id: string): ShapeItem {
  const s = ed.vectorItem('shapes', id);
  if (!s) throw new AutomationError(`No shape "${id}".`);
  return s;
}

export function registerShapeCommands(r: CommandRegistry): void {
  r.register<AddArgs>({
    name: 'shape.add',
    description:
      'Add a shape like the shape tool (U): kind "polygon" with `points`, or "rect" / "ellipse" with `box`. Fill = a material (tiled in world space) or a flat colour; optional border along the outline. Unset fill / border fields take the shape tool\'s options. Goes on `layer` (a paths layer), else the active / first one, else a new "Paths" layer, on top of it. One undo step. Returns { id, layerId, shape }.',
    args: S.obj(
      {
        kind: S.oneOf(['polygon', 'rect', 'ellipse']),
        points: pointsSchema,
        box: boxSchema,
        fill: fillSchema,
        border: borderSchema,
        layer: S.str('A paths layer id.'),
        select: S.bool('Select it afterwards (default true).'),
      },
      ['kind'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (a.kind === 'polygon' && !a.points) throw new AutomationError('A polygon needs `points`.');
      if (a.kind !== 'polygon' && !a.box) throw new AutomationError(`A ${a.kind} needs \`box\`.`);
      if (a.layer) {
        const l = findLayer(ed.doc, a.layer);
        if (!l) throw new AutomationError(`No layer "${a.layer}".`);
        if (l.kind !== 'paths') throw new AutomationError(`"${l.name}" is a ${l.kind} layer, not a paths layer.`);
      }
      const border = borderOf(null, a.border, ed);
      const s = await addShape(ed, {
        kind: a.kind,
        points: a.points ? flatPoints(a.points) : undefined,
        box: a.box ? toBox(a.box) : undefined,
        fill: fillPatch(a.fill),
        border,
        layer: a.layer,
      });
      if (!s) throw new AutomationError(ed.vectorEditBlocker('shapes', a.layer ?? ed.activeLayerId) ?? 'The shape was not added (invalid outline?).');
      if (a.select === false) selectShape(ed, null);
      return { id: s.id, layerId: s.layer, shape: shapeOut(s) };
    },
  });

  r.register<UpdateArgs>({
    name: 'shape.update',
    description:
      'Change a shape: its outline (`points` for a polygon, `box` for rect / ellipse), fill fields, border (false removes it; fields merge with the current border), and/or stacking (`order`: front, forward, backward, back). One undo step. Returns { shape }.',
    args: S.obj({ id: S.str('Shape id.', { minLength: 1 }), points: pointsSchema, box: boxSchema, fill: fillSchema, border: borderSchema, order: S.oneOf(['front', 'forward', 'backward', 'back']) }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const cur = need(ed, a.id);
      let next: ShapeItem = { ...cur, fill: { ...cur.fill, ...fillPatch(a.fill) } };
      if (a.points) {
        if (cur.kind !== 'polygon') throw new AutomationError(`Shape "${a.id}" is a ${cur.kind}: give \`box\`.`);
        next.points = flatPoints(a.points);
      }
      if (a.box) {
        if (cur.kind === 'polygon') throw new AutomationError(`Shape "${a.id}" is a polygon: give \`points\`.`);
        next.box = toBox(a.box);
      }
      const b = borderOf(cur.border, a.border, ed);
      if (b === null) {
        next = { ...next };
        delete next.border;
      } else if (b) next.border = b;
      if (!normalizeShape(next)) throw new AutomationError('That would make an invalid shape.');
      const blocked = ed.vectorEditBlocker('shapes', cur.layer);
      if (blocked) throw new AutomationError(blocked);
      await updateShape(ed, next, 'Edit shape');
      if (a.order) await orderShape(ed, a.id, a.order);
      return { shape: shapeOut(need(ed, a.id)) };
    },
  });

  r.register<{ ids: string[] }>({
    name: 'shape.remove',
    description: 'Delete shapes by id (unknown ids are ignored). One undo step. Returns { removed }.',
    args: S.obj({ ids: S.arr(S.str(), 'Shape ids.', { minItems: 1, maxItems: 100000 }) }, ['ids']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const have = a.ids.filter((id) => ed.vectorItem('shapes', id));
      for (const id of have) {
        const blocked = ed.vectorEditBlocker('shapes', ed.vectorItem('shapes', id)!.layer);
        if (blocked) throw new AutomationError(blocked);
      }
      await deleteShapes(ed, have);
      return { removed: have.length };
    },
  });

  r.register<{ layer?: string; bbox?: { x: number; y: number; width: number; height: number }; limit?: number }>({
    name: 'shape.list',
    writes: [],
    description:
      'Shapes, bottom to top per layer, optionally one `layer` and/or those whose bounds overlap `bbox` (world px). Each is { id, layer, kind, points, box (rotation in degrees), fill, border, z }. Returns { total, returned, shapes, selected }.',
    args: S.obj({
      layer: S.str('A paths layer id.'),
      bbox: S.obj({ x: S.num(), y: S.num(), width: S.num('', { minimum: 0 }), height: S.num('', { minimum: 0 }) }, ['x', 'y', 'width', 'height'], 'World px.'),
      limit: S.int('Default 1000.', { minimum: 1, maximum: 100000 }),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      let all = ed.doc.shapes.slice();
      if (a.layer) all = all.filter((s) => s.layer === a.layer);
      if (a.bbox) {
        const hit = new Set(ed.vectorIndex.search({ minX: a.bbox.x, minY: a.bbox.y, maxX: a.bbox.x + a.bbox.width, maxY: a.bbox.y + a.bbox.height }, 'shapes').map((e) => e.item.id));
        all = all.filter((s) => hit.has(s.id));
      }
      all.sort((p, q) => (p.layer === q.layer ? (p.z ?? 0) - (q.z ?? 0) || (p.id < q.id ? -1 : 1) : p.layer < q.layer ? -1 : 1));
      const shapes = all.slice(0, a.limit ?? 1000).map(shapeOut);
      return { total: all.length, returned: shapes.length, shapes, selected: shapeUi(ed).selected };
    },
  });

  r.register<{ id?: string | null; tool?: boolean }>({
    name: 'shape.select',
    description: 'Select a shape (its handles show with the shape tool), or clear the selection with no id. `tool` (default true) switches to the shape tool. Returns { selected }.',
    args: S.obj({ id: S.str('Shape id; omit to clear.'), tool: S.bool('Switch to the shape tool (default true).') }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (a.id) need(ed, a.id);
      if (a.tool !== false) ed.setTool(SHAPE_TOOL_ID);
      selectShape(ed, a.id ?? null);
      return { selected: a.id ?? null };
    },
  });
}
