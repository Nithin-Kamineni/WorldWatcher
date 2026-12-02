/** Phase 4 select/transform commands for the automation bridge: the object selection, set
 * transforms, align / distribute / order, group, look edits, delete and duplicate. Each calls
 * exactly what the select tool, its keys and the properties panel call
 * (objects/objectActions.ts), so labels, locks and undo match a user edit: one step each, or the
 * batch's one step. The selection itself is UI state (never an undo step). Pure. */
import type { Editor } from '../Editor';
import { findLayer } from '../document/createDocument';
import type { ObjectShadow } from '../document/objects';
import {
  alignSelection,
  deleteSelection,
  distributeSelection,
  duplicateSelection,
  groupSelection,
  objectsInPolygonAcross,
  objectsInRectAcross,
  orderSelection,
  pickLayer,
  pickableLayers,
  selectionBox,
  styleSelection,
  transformSelection,
  ungroupSelection,
  type TransformSpec,
} from '../objects/objectActions';
import { clearObjectSelection, objectSelection, selectObjectsAcross } from '../objects/objectSelection';
import type { ObjectStylePatch } from '../objects/style';
import { ALIGN_MODES, ORDER_MODES, type AlignMode, type OrderMode } from '../objects/transform';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S, type JsonSchema } from './schema';

/** Ids listed in a result at most (the count is always exact). */
const MAX_IDS = 2000;

const pt = S.obj({ x: S.num('World (image) px.'), y: S.num('World (image) px.') }, ['x', 'y']);
const hex = (d: string) => S.str(`${d} '#rrggbb'.`, { minLength: 7, maxLength: 7 });
const nullable = (s: JsonSchema): JsonSchema => ({ ...s, type: [s.type as 'object', 'null'] });

function summary(ed: Editor) {
  const s = objectSelection(ed);
  const b = selectionBox(ed);
  const ids = [...s.ids];
  return {
    layerId: s.layerId,
    /** Every layer the selection spans, with its share (Plan/11 UI4 / D11). */
    layers: s.entries().map(([layerId, set]) => ({ layerId, count: set.size })),
    count: ids.length,
    ids: ids.slice(0, MAX_IDS),
    truncated: ids.length > MAX_IDS,
    bounds: b ? { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY } : null,
    /** Smart guides the drag in progress is snapped to right now (empty at rest). */
    guides: (s.guides ?? []).map((g) => ({ axis: g.axis, at: g.at, kind: g.kind })),
  };
}

function needSelection(ctx: AutomationContext): Editor {
  const ed = ctx.editor();
  if (!objectSelection(ed).active) throw new AutomationError('Nothing is selected - run select.set first.');
  return ed;
}

/** A refused edit (locked / hidden layer) is an error, so the batch rolls back. */
function refused(ed: Editor, ok: boolean, what: string): void {
  if (!ok && ed.notice && /locked|hidden|not a stamps layer|Pick a stamps layer/.test(ed.notice.message)) throw new AutomationError(`${what}: ${ed.notice.message}`);
}

interface SelectArgs {
  layerId?: string;
  allLayers?: boolean;
  ids?: string[];
  bbox?: { x: number; y: number; width: number; height: number };
  polygon?: Array<{ x: number; y: number }>;
  all?: boolean;
  mode?: 'replace' | 'add' | 'toggle' | 'subtract';
}

interface StyleArgs {
  colours?: Array<string | null> | null;
  colour?: { slot: number; value: string | null };
  hsv?: { h: number; s: number; v: number } | null;
  tint?: { colour: string; amount: number } | null;
  outline?: { width: number; colour: string } | null;
  shadow?: ObjectShadow | null | string;
}

export function registerSelectionCommands(r: CommandRegistry): void {
  r.register<SelectArgs>({
    name: 'select.set',
    description:
      'Select placed objects - by ids, by a world-px bbox, by a polygon (lasso), or all. Default: the active stamps layer; allLayers covers every visible, unlocked stamps layer, and ids may then name objects on any of them (a selection can span layers). Box and polygon pick objects whose rect centre is inside. Selecting a group member selects its whole group. mode: replace (default) / add / toggle / subtract. UI state, not an undo step. Returns { layerId, layers, count, ids, bounds }.',
    args: S.obj({
      layerId: S.str('A stamps layer id. Leave it out with allLayers.'),
      allLayers: S.bool('Every visible, unlocked stamps layer.'),
      ids: S.arr(S.str(), 'Object ids.', { maxItems: 200000 }),
      bbox: S.obj({ x: S.num(), y: S.num(), width: S.num('', { minimum: 0 }), height: S.num('', { minimum: 0 }) }, ['x', 'y', 'width', 'height'], 'World px rectangle.'),
      polygon: S.arr(pt, 'Lasso polygon, world px.', { minItems: 3, maxItems: 20000 }),
      all: S.bool('Every object on the layer.'),
      mode: S.oneOf(['replace', 'add', 'toggle', 'subtract'], 'Default replace.'),
    }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      if (a.layerId && a.allLayers) throw new AutomationError('Give layerId or allLayers, not both.');
      const layerIds = a.allLayers ? pickableLayers(ed, true) : [a.layerId ?? pickLayer(ed)].filter((id): id is string => !!id);
      const layers = layerIds.map((id) => findLayer(ed.doc, id)).filter((l) => !!l);
      if (!layers.length || layers.some((l) => l.kind !== 'stamps')) throw new AutomationError(a.layerId ? `"${a.layerId}" is not a stamps layer.` : 'This map has no stamps layer.');
      const picks = [a.ids !== undefined, !!a.bbox, !!a.polygon, !!a.all].filter(Boolean).length;
      if (picks !== 1) throw new AutomationError('Give exactly one of ids, bbox, polygon or all.');
      let by: Map<string, Set<string>>;
      if (a.all) by = new Map(layers.map((l) => [l.id, new Set(ed.objectsOf(l.id).map((o) => o.id))]).filter(([, s]) => (s as Set<string>).size) as Array<[string, Set<string>]>);
      else if (a.bbox) by = objectsInRectAcross(ed, layerIds, { minX: a.bbox.x, minY: a.bbox.y, maxX: a.bbox.x + a.bbox.width, maxY: a.bbox.y + a.bbox.height });
      else if (a.polygon) by = objectsInPolygonAcross(ed, layerIds, a.polygon);
      else {
        by = new Map();
        const missing: string[] = [];
        for (const id of a.ids!) {
          const where = layerIds.find((l) => ed.objectIndex.get(l, id));
          if (!where) {
            missing.push(id);
            continue;
          }
          let set = by.get(where);
          if (!set) by.set(where, (set = new Set()));
          set.add(id);
        }
        if (missing.length) throw new AutomationError(`No such object on ${layers.map((l) => `"${l.name}"`).join(', ')}: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', ...' : ''}`);
      }
      selectObjectsAcross(ed, by, a.mode ?? 'replace');
      return summary(ed);
    },
  });

  r.register<Record<string, never>>({
    name: 'select.get',
    writes: [],
    description: 'The current object selection: { layerId, layers (per stamps layer), count, ids (first 2000), truncated, bounds (world px), guides (the smart guides a drag is snapped to right now) }.',
    args: S.obj({}),
    run: (ctx) => summary(ctx.editor()),
  });

  r.register<Record<string, never>>({
    name: 'select.clear',
    description: 'Deselect every placed object. Not an undo step.',
    args: S.obj({}),
    run: (ctx) => {
      clearObjectSelection(ctx.editor());
      return summary(ctx.editor());
    },
  });

  r.register<TransformSpec>({
    name: 'transform.apply',
    description:
      'Transform the selected objects as a set, the select tool\'s gizmo: scale (uniform factor), then rotate (degrees, clockwise), then flipX / flipY (mirror), all about pivot (default: the selection box centre), then move by dx / dy (world px). Groups move with their members. One undo step ("Rotate 100 objects"). Returns the selection summary.',
    args: S.obj({
      dx: S.num('World px.'),
      dy: S.num('World px.'),
      rotate: S.num('Degrees, clockwise.'),
      scale: S.num('Uniform factor; each object keeps >= 0.02x its asset scale.', { minimum: 0.001, maximum: 1000 }),
      flipX: S.bool('Mirror left-right.'),
      flipY: S.bool('Mirror top-bottom.'),
      pivot: pt,
    }),
    run: async (ctx, a) => {
      const ed = needSelection(ctx);
      const ok = await transformSelection(ed, a);
      refused(ed, ok, 'transform.apply');
      return { changed: ok, ...summary(ed) };
    },
  });

  r.register<{ mode: AlignMode; to?: 'selection' | 'canvas' }>({
    name: 'objects.align',
    description: 'Align the selected objects (groups as one unit) to the selection box (default) or the canvas: left / centre / right / top / middle / bottom. One undo step.',
    args: S.obj({ mode: S.oneOf(ALIGN_MODES), to: S.oneOf(['selection', 'canvas'], 'Default selection.') }, ['mode']),
    run: async (ctx, a) => {
      const ed = needSelection(ctx);
      const ok = await alignSelection(ed, a.mode, a.to);
      refused(ed, ok, 'objects.align');
      return { changed: ok, ...summary(ed) };
    },
  });

  r.register<{ axis: 'horizontal' | 'vertical' }>({
    name: 'objects.distribute',
    description: 'Space the selected objects\' centres (groups as one unit) evenly between the outermost two, horizontally or vertically. Needs 3+. One undo step.',
    args: S.obj({ axis: S.oneOf(['horizontal', 'vertical']) }, ['axis']),
    run: async (ctx, a) => {
      const ed = needSelection(ctx);
      const ok = await distributeSelection(ed, a.axis === 'horizontal' ? 'x' : 'y');
      refused(ed, ok, 'objects.distribute');
      return { changed: ok, ...summary(ed) };
    },
  });

  r.register<{ mode: OrderMode }>({
    name: 'objects.order',
    description:
      'Draw order of the selection: forward / backward (one z band), front / back (past every other object on the layer). Within a z band a Y-sorted layer still draws lower objects over upper ones. One undo step.',
    args: S.obj({ mode: S.oneOf(ORDER_MODES) }, ['mode']),
    run: async (ctx, a) => {
      const ed = needSelection(ctx);
      const ok = await orderSelection(ed, a.mode);
      refused(ed, ok, 'objects.order');
      return { changed: ok, ...summary(ed) };
    },
  });

  r.register<Record<string, never>>({
    name: 'objects.group',
    description: 'Group the selected objects (2+): they then select, move and align together. One undo step. Returns { group }.',
    args: S.obj({}),
    run: async (ctx) => {
      const ed = needSelection(ctx);
      const group = await groupSelection(ed);
      if (!group) throw new AutomationError(`objects.group: ${ed.notice?.message ?? 'nothing grouped'}`);
      return { group, ...summary(ed) };
    },
  });

  r.register<Record<string, never>>({
    name: 'objects.ungroup',
    description: 'Ungroup the selected objects. One undo step.',
    args: S.obj({}),
    run: async (ctx) => {
      const ed = needSelection(ctx);
      const ok = await ungroupSelection(ed);
      refused(ed, ok, 'objects.ungroup');
      return { changed: ok, ...summary(ed) };
    },
  });

  r.register<StyleArgs>({
    name: 'objects.style',
    description:
      "Change the selected objects' look. Absent keys are left alone, null resets: colours = the 3 Wonderdraft custom-colour masks ('#rrggbb' or null = the art's own), colour = one slot; hsv = hue shift deg + saturation / value multipliers (0,1,1 = none); tint = mix toward a colour by amount 0..1 (paintable tint); outline = width px + colour; shadow = {dx, dy, blur, opacity, colour?} (world px), null = explicitly off, 'inherit' = the layer's default. One undo step.",
    args: S.obj({
      colours: nullable(S.arr({ type: ['string', 'null'] }, 'Three slots.', { minItems: 3, maxItems: 3 })),
      colour: S.obj({ slot: S.int('0..2', { minimum: 0, maximum: 2 }), value: { type: ['string', 'null'], description: "'#rrggbb' or null." } }, ['slot', 'value']),
      hsv: nullable(S.obj({ h: S.num('Hue shift, degrees.', { minimum: -360, maximum: 360 }), s: S.num('Saturation x.', { minimum: 0, maximum: 4 }), v: S.num('Value x.', { minimum: 0, maximum: 4 }) }, ['h', 's', 'v'])),
      tint: nullable(S.obj({ colour: hex('Tint colour'), amount: S.num('0..1', { minimum: 0, maximum: 1 }) }, ['colour', 'amount'])),
      outline: nullable(S.obj({ width: S.num('px', { minimum: 0, maximum: 64 }), colour: hex('Outline colour') }, ['width', 'colour'])),
      shadow: {
        type: ['object', 'null', 'string'],
        description: "{ dx, dy, blur, opacity 0..1, colour? } | null (off) | 'inherit' (the layer's).",
      },
    }),
    run: async (ctx, a) => {
      const ed = needSelection(ctx);
      const patch: ObjectStylePatch = {};
      if (a.colours !== undefined) patch.colours = a.colours ? (a.colours as [string | null, string | null, string | null]) : null;
      if (a.colour) patch.colour = a.colour;
      if (a.hsv !== undefined) patch.hsv = a.hsv;
      if (a.tint !== undefined) patch.tint = a.tint;
      if (a.outline !== undefined) patch.outline = a.outline;
      if (a.shadow !== undefined) {
        if (typeof a.shadow === 'string') {
          if (a.shadow !== 'inherit') throw new AutomationError("shadow: a string must be 'inherit'.");
          patch.shadow = 'inherit';
        } else if (a.shadow === null) patch.shadow = null;
        else {
          const sh = a.shadow as unknown as Record<string, unknown>;
          if (!['dx', 'dy', 'blur', 'opacity'].every((k) => typeof sh[k] === 'number')) throw new AutomationError('shadow needs numbers dx, dy, blur and opacity.');
          patch.shadow = a.shadow;
        }
      }
      const ok = await styleSelection(ed, patch);
      refused(ed, ok, 'objects.style');
      return { changed: ok, ...summary(ed) };
    },
  });

  r.register<Record<string, never>>({
    name: 'objects.delete',
    description: 'Delete the selected objects. One undo step. Returns { deleted }.',
    args: S.obj({}),
    run: async (ctx) => {
      const ed = needSelection(ctx);
      const n = await deleteSelection(ed);
      refused(ed, n > 0, 'objects.delete');
      return { deleted: n };
    },
  });

  r.register<{ dx?: number; dy?: number }>({
    name: 'objects.duplicate',
    description: 'Duplicate the selected objects (fresh ids; groups become new groups), offset by dx / dy world px (default 20 screen px). The copies become the selection. One undo step. Returns { ids, ...selection }.',
    args: S.obj({ dx: S.num('World px.'), dy: S.num('World px.') }),
    run: async (ctx, a) => {
      const ed = needSelection(ctx);
      const ids = await duplicateSelection(ed, a.dx, a.dy);
      refused(ed, ids.length > 0, 'objects.duplicate');
      return { ...summary(ed), ids };
    },
  });
}
