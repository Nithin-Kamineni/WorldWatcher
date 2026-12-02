/** Phase 6 label commands for the automation bridge: add, update, delete, list and fit labels, list
 * and save presets, and the name generator (`name.generate`, `name.tables`). Each runs the same
 * code as the label tool, its panel and its menu (labels/labelActions.ts) - one undo step per
 * command, or the batch's step. Pure: the name generator's tables come through the editor's
 * `NameSource` (labels/names.ts), which the page installs. */
import { findLayer } from '../document/createDocument';
import { NAME_KINDS, normalizeShadow, normalizeStroke, presetStyle, type LabelItem, type NameKind } from '../document/labels';
import type { Editor } from '../Editor';
import { ALL_FONT_FAMILIES, resolveFamily } from '../labels/fonts';
import { addLabel, beginLabelEdit, deleteLabels, endLabelEdit, setLabelEditText, fitLabelToPath, labelUi, orderLabel, patchLabel, savePreset, selectLabel, styleOf, type LabelOrder, type LabelPatch, type LabelStyle } from '../labels/labelActions';
import { labelLayout } from '../labels/layout';
import { generateName, nameSource, nextNameSeed } from '../labels/names';
import { findLabelPreset, mapLabelPresets } from '../theme/labelPresets';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const HEX = /^#[0-9a-fA-F]{6}$/;
const DEG = Math.PI / 180;

interface StyleArgs {
  font?: string;
  size?: number;
  colour?: string;
  opacity?: number;
  align?: 'left' | 'center' | 'right';
  letterSpacing?: number;
  lineHeight?: number;
  outline?: { width: number; colour?: string; opacity?: number } | false;
  glow?: { width: number; colour?: string; opacity?: number } | false;
  shadow?: { dx?: number; dy?: number; blur?: number; colour?: string; opacity?: number } | false;
}

interface AddArgs extends StyleArgs {
  text: string;
  x: number;
  y: number;
  preset?: string;
  curve?: number;
  rotation?: number;
  spline?: Array<{ x: number; y: number }>;
  layer?: string;
  select?: boolean;
}

interface UpdateArgs extends StyleArgs {
  id: string;
  text?: string;
  x?: number;
  y?: number;
  preset?: string;
  curve?: number;
  rotation?: number;
  spline?: Array<{ x: number; y: number }> | false;
  order?: LabelOrder;
}

const strokeSchema = (what: string) => S.any(`${what}: false for none, or { width (image px), colour #rrggbb, opacity 0..1 }.`);
const styleProps = {
  font: S.str(`Font family (font.list has each one's style class): ${ALL_FONT_FAMILIES.join(', ')}.`),
  size: S.num('Em size, image px.', { minimum: 1, maximum: 8192 }),
  colour: S.str('#rrggbb'),
  opacity: S.num('0..1', { minimum: 0, maximum: 1 }),
  align: S.oneOf(['left', 'center', 'right']),
  letterSpacing: S.num('Extra space between letters, em.', { minimum: -0.5, maximum: 4 }),
  lineHeight: S.num('Line height, em (default 1.2).', { minimum: 0.5, maximum: 4 }),
  outline: strokeSchema('Outline'),
  glow: strokeSchema('Glow (soft halo)'),
  shadow: S.any('Shadow: false for none, or { dx, dy, blur (image px), colour, opacity }.'),
};
const splineSchema = S.arr(S.obj({ x: S.num(), y: S.num() }, ['x', 'y']), 'The label\'s own curve: control points in WORLD px (stored relative to the anchor). At least 2.', { minItems: 2, maxItems: 256 });

function stylePatch(a: StyleArgs): LabelPatch {
  const p: LabelPatch = {};
  if (a.font !== undefined) {
    const f = resolveFamily(a.font);
    if (!f) throw new AutomationError(`Unknown font "${a.font}". Fonts: ${ALL_FONT_FAMILIES.join(', ')}.`);
    p.font = f;
  }
  if (a.size !== undefined) p.size = a.size;
  if (a.colour !== undefined) {
    if (!HEX.test(a.colour)) throw new AutomationError(`Colour "${a.colour}" is not #rrggbb.`);
    p.colour = a.colour;
  }
  if (a.opacity !== undefined) p.opacity = a.opacity >= 1 ? null : a.opacity;
  if (a.align !== undefined) p.align = a.align === 'center' ? null : a.align;
  if (a.letterSpacing !== undefined) p.letterSpacing = a.letterSpacing || null;
  if (a.lineHeight !== undefined) p.lineHeight = a.lineHeight;
  for (const k of ['outline', 'glow'] as const) {
    const v = a[k];
    if (v === undefined) continue;
    if (v === false || v === null) p[k] = null;
    else {
      if (v.colour !== undefined && !HEX.test(v.colour)) throw new AutomationError(`${k}.colour "${v.colour}" is not #rrggbb.`);
      const s = normalizeStroke(v);
      if (!s) throw new AutomationError(`${k} needs a width > 0.`);
      p[k] = s;
    }
  }
  if (a.shadow !== undefined) p.shadow = a.shadow === false || a.shadow === null ? null : normalizeShadow(a.shadow);
  return p;
}

function flatRelative(pts: Array<{ x: number; y: number }>, x: number, y: number): number[] {
  const out: number[] = [];
  for (const p of pts) out.push(p.x - x, p.y - y);
  return out;
}

/** A label for an AI client: rotation in degrees, spline in world px, plus its drawn box. */
function labelOut(l: LabelItem) {
  const { rotation, spline, ...rest } = l;
  const out: Record<string, unknown> = { ...rest };
  if (rotation) out.rotation = Math.round((rotation / DEG) * 1000) / 1000;
  if (spline) {
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < spline.length; i += 2) pts.push({ x: l.x + spline[i], y: l.y + spline[i + 1] });
    out.spline = pts;
  }
  const b = labelLayout(l).textBounds;
  out.bounds = { x: Math.round(b.minX), y: Math.round(b.minY), width: Math.round(b.maxX - b.minX), height: Math.round(b.maxY - b.minY) };
  return out;
}

function need(ed: Editor, id: string): LabelItem {
  const l = ed.vectorItem('labels', id);
  if (!l) throw new AutomationError(`No label "${id}".`);
  return l;
}

function needKind(kind: string): NameKind {
  if (!(NAME_KINDS as readonly string[]).includes(kind)) throw new AutomationError(`Unknown name kind "${kind}". Kinds: ${NAME_KINDS.join(', ')}.`);
  return kind as NameKind;
}

export function registerLabelCommands(r: CommandRegistry): void {
  r.register<AddArgs>({
    name: 'label.add',
    writes: ['labels', 'layers'],
    description:
      'Add a label like the label tool (X): `text` (verbatim, "\\n" for new lines) at anchor (x, y) - the centre of a straight label, the middle of an arc / spline. Style comes from `preset` (see label.presets; default the active preset) with any style fields on top. `curve` -1..1 bends it like Wonderdraft (+ = arch "∩"); `spline` gives it its own curve. Goes on `layer` (a labels layer), else the active / first one, else a new "Labels" layer, on top. One undo step. Returns { id, layerId, label }.',
    args: S.obj(
      {
        text: S.str('The text.', { minLength: 1 }),
        x: S.num('Anchor x, world px.'),
        y: S.num('Anchor y, world px.'),
        preset: S.str('A preset id from label.presets.'),
        curve: S.num('-1..1', { minimum: -1, maximum: 1 }),
        rotation: S.num('Degrees clockwise (straight / arc labels).'),
        spline: splineSchema,
        layer: S.str('A labels layer id.'),
        select: S.bool('Select it afterwards (default true).'),
        ...styleProps,
      },
      ['text', 'x', 'y'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!a.text.trim()) throw new AutomationError('A label needs some text.');
      if (a.layer) {
        const l = findLayer(ed.doc, a.layer);
        if (!l) throw new AutomationError(`No layer "${a.layer}".`);
        if (l.kind !== 'labels') throw new AutomationError(`"${l.name}" is a ${l.kind} layer, not a labels layer.`);
      }
      if (a.preset && !findLabelPreset(ed.doc, a.preset)) throw new AutomationError(`No preset "${a.preset}". Presets: ${mapLabelPresets(ed.doc).map((p) => p.id).join(', ')}.`);
      const style = stylePatch(a);
      const clean: Partial<LabelStyle> = {};
      for (const [k, v] of Object.entries(style)) if (v !== null && v !== undefined) (clean as Record<string, unknown>)[k] = v;
      const l = await addLabel(ed, {
        text: a.text,
        x: a.x,
        y: a.y,
        preset: a.preset,
        style: clean,
        curve: a.curve,
        rotation: a.rotation !== undefined ? a.rotation * DEG : undefined,
        spline: a.spline ? flatRelative(a.spline, a.x, a.y) : undefined,
        layer: a.layer,
      });
      if (!l) throw new AutomationError(ed.vectorEditBlocker('labels', a.layer ?? ed.activeLayerId) ?? 'The label was not added.');
      // Style fields the preset set but the caller cleared (outline: false, ...).
      const cleared: LabelPatch = {};
      for (const [k, v] of Object.entries(style)) if (v === null) (cleared as Record<string, unknown>)[k] = null;
      if (Object.keys(cleared).length) await patchLabel(ed, l.id, cleared, 'Add label');
      if (a.select === false) selectLabel(ed, null);
      return { id: l.id, layerId: l.layer, label: labelOut(need(ed, l.id)) };
    },
  });

  r.register<UpdateArgs>({
    name: 'label.update',
    description:
      'Change a label: text, anchor (x, y), style fields (outline / glow / shadow false removes them), `preset` (restyles from it), `curve`, `rotation` (degrees), `spline` (world px; false straightens to the arc / straight form) and/or stacking (`order`: front, forward, backward, back). One undo step. Returns { label }.',
    args: S.obj(
      {
        id: S.str('Label id.', { minLength: 1 }),
        text: S.str('The text (empty deletes nothing - use label.delete).', { minLength: 1 }),
        x: S.num(),
        y: S.num(),
        preset: S.str('A preset id - its style replaces the label\'s.'),
        curve: S.num('-1..1', { minimum: -1, maximum: 1 }),
        rotation: S.num('Degrees clockwise.'),
        spline: S.any('false, or control points [{x, y}] in world px (at least 2).'),
        order: S.oneOf(['front', 'forward', 'backward', 'back']),
        ...styleProps,
      },
      ['id'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const cur = need(ed, a.id);
      const blocked = ed.vectorEditBlocker('labels', cur.layer);
      if (blocked) throw new AutomationError(blocked);
      let patch: LabelPatch = {};
      if (a.preset !== undefined) {
        const p = findLabelPreset(ed.doc, a.preset);
        if (!p) throw new AutomationError(`No preset "${a.preset}".`);
        const st = styleOf({ ...presetStyle(p, ed.doc.canvas), id: '', layer: '', text: ' ', x: 0, y: 0 });
        patch = { outline: null, glow: null, shadow: null, opacity: null, letterSpacing: null, align: null, lineHeight: null, ...st, preset: p.id };
      }
      patch = { ...patch, ...stylePatch(a) };
      if (a.text !== undefined) {
        if (!a.text.trim()) throw new AutomationError('Text cannot be blank - use label.delete.');
        patch.text = a.text;
      }
      const x = a.x ?? cur.x;
      const y = a.y ?? cur.y;
      if (a.x !== undefined) patch.x = a.x;
      if (a.y !== undefined) patch.y = a.y;
      if (a.curve !== undefined) {
        patch.curve = a.curve || null;
        if (a.spline === undefined) patch.spline = null;
      }
      if (a.rotation !== undefined) patch.rotation = a.rotation ? a.rotation * DEG : null;
      if (a.spline === false) patch.spline = null;
      else if (Array.isArray(a.spline)) {
        const pts = a.spline as Array<{ x: number; y: number }>;
        if (pts.length < 2 || !pts.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))) throw new AutomationError('spline needs at least 2 {x, y} points.');
        patch.spline = flatRelative(pts, x, y);
        patch.curve = null;
      } else if (a.spline !== undefined) throw new AutomationError('spline must be false or an array of {x, y}.');
      if (Object.keys(patch).length) await patchLabel(ed, a.id, patch, 'Edit label');
      if (a.order) await orderLabel(ed, a.id, a.order);
      return { label: labelOut(need(ed, a.id)) };
    },
  });

  r.register<{ ids: string[] }>({
    name: 'label.delete',
    description: 'Delete labels by id (unknown ids are ignored). One undo step. Returns { removed }.',
    args: S.obj({ ids: S.arr(S.str(), 'Label ids.', { minItems: 1, maxItems: 100000 }) }, ['ids']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const have = a.ids.filter((id) => ed.vectorItem('labels', id));
      for (const id of have) {
        const blocked = ed.vectorEditBlocker('labels', ed.vectorItem('labels', id)!.layer);
        if (blocked) throw new AutomationError(blocked);
      }
      await deleteLabels(ed, have);
      return { removed: have.length };
    },
  });

  r.register<{ layer?: string; text?: string; bbox?: { x: number; y: number; width: number; height: number }; limit?: number }>({
    name: 'label.list',
    writes: [],
    description:
      'Labels, bottom to top per layer; optionally one `layer`, those whose text contains `text` (case-insensitive) and/or those overlapping `bbox` (world px). Each has its style, rotation in degrees, spline in world px and its drawn `bounds`. Returns { total, returned, labels, selected }.',
    args: S.obj({
      layer: S.str('A labels layer id.'),
      text: S.str('Substring filter.'),
      bbox: S.obj({ x: S.num(), y: S.num(), width: S.num('', { minimum: 0 }), height: S.num('', { minimum: 0 }) }, ['x', 'y', 'width', 'height'], 'World px.'),
      limit: S.int('Default 1000.', { minimum: 1, maximum: 100000 }),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      let all = ed.doc.labels.slice();
      if (a.layer) all = all.filter((l) => l.layer === a.layer);
      if (a.text) {
        const q = a.text.toLowerCase();
        all = all.filter((l) => l.text.toLowerCase().includes(q));
      }
      if (a.bbox) {
        const hit = new Set(ed.vectorIndex.search({ minX: a.bbox.x, minY: a.bbox.y, maxX: a.bbox.x + a.bbox.width, maxY: a.bbox.y + a.bbox.height }, 'labels').map((e) => e.item.id));
        all = all.filter((l) => hit.has(l.id));
      }
      all.sort((p, q) => (p.layer === q.layer ? (p.z ?? 0) - (q.z ?? 0) || (p.id < q.id ? -1 : 1) : p.layer < q.layer ? -1 : 1));
      const labels = all.slice(0, a.limit ?? 1000).map(labelOut);
      return { total: all.length, returned: labels.length, labels, selected: labelUi(ed).selected };
    },
  });

  r.register<{ id: string; target: string }>({
    name: 'label.fitToPath',
    writes: ['labels'],
    description: "Give a label the shape of a path or territory (`target` id): the curve is copied ONCE into the label's own spline (no live link; a territory gives a gentle arch along its long axis through its centre). One undo step. Returns { label }.",
    args: S.obj({ id: S.str('Label id.', { minLength: 1 }), target: S.str('A path or territory id.', { minLength: 1 }) }, ['id', 'target']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const cur = need(ed, a.id);
      if (!ed.vectorItem('paths', a.target) && !ed.vectorItem('regions', a.target)) throw new AutomationError(`No path or territory "${a.target}".`);
      const blocked = ed.vectorEditBlocker('labels', cur.layer);
      if (blocked) throw new AutomationError(blocked);
      await fitLabelToPath(ed, a.id, a.target);
      return { label: labelOut(need(ed, a.id)) };
    },
  });

  r.register<Record<string, never>>({
    name: 'label.presets',
    writes: [],
    description: "The map's label presets: its own first (own: true), then the theme's (atlas: Country, Region, City, Town, Water, Terrain + the theme's extras; battlemap: Room, Area, Note). Sizes are Wonderdraft px at a 1920-wide map; `sizePx` is what a label gets on this map. Returns { presets }.",
    args: S.obj({}),
    run: (ctx) => {
      const ed = ctx.editor();
      const own = new Set((ed.doc.labelPresets ?? []).map((p) => p.id));
      const { width, height } = ed.doc.canvas;
      return {
        presets: mapLabelPresets(ed.doc).map((p) => ({ ...p, own: own.has(p.id), sizePx: Math.max(4, Math.round((p.size * Math.max(width, height)) / 1920)) })),
      };
    },
  });

  r.register<{ name: string; from?: string; nameKind?: string } & StyleArgs>({
    name: 'label.presetSave',
    description: 'Save a new map preset named `name` from a label\'s style (`from` = label id) and/or style fields (image px, as on this map). It becomes the active preset. One undo step. Returns { preset }.',
    args: S.obj({ name: S.str('Preset name.', { minLength: 1 }), from: S.str('Label id to take the style from.'), nameKind: S.oneOf(NAME_KINDS, 'What the name generator rolls for it.'), ...styleProps }, ['name']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const base: LabelItem = a.from ? need(ed, a.from) : { id: '', layer: '', text: ' ', x: 0, y: 0, font: 'IM Fell DW Pica', size: 64, colour: '#3b2a1a' };
      const patch = stylePatch(a);
      const merged: Record<string, unknown> = { ...styleOf(base) };
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined) delete merged[k];
        else merged[k] = v;
      }
      const p = await savePreset(ed, a.name, merged as unknown as LabelStyle, a.nameKind ? needKind(a.nameKind) : undefined);
      if (!p) throw new AutomationError('The preset was not saved.');
      return { preset: p };
    },
  });

  r.register<{ id?: string; text?: string; caret?: number; end?: 'commit' | 'cancel' }>({
    name: 'label.edit',
    description:
      'In-place editing, as double-clicking a label does: with `id`, start typing into that label (the edited copy shows over the hidden original, with its caret), optionally set the typed `text` and the `caret` (UTF-16 offset, default the end). Nothing is written until `end`: "commit" (one undo step; empty text deletes the label) or "cancel". Returns { editing, label }.',
    args: S.obj({ id: S.str('Label id to start editing.'), text: S.str('The text being typed.'), caret: S.int('Caret offset.', { minimum: 0 }), end: S.oneOf(['commit', 'cancel']) }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (a.id) {
        if (!ed.vectorItem('labels', a.id)) throw new AutomationError(`No label "${a.id}".`);
        if (!beginLabelEdit(ed, a.id, false)) throw new AutomationError(`Label "${a.id}" can't be edited (its layer is locked or hidden).`);
      }
      if (a.text !== undefined) {
        const c = Math.min(a.caret ?? a.text.length, a.text.length);
        setLabelEditText(ed, a.text, c, c);
      }
      if (a.end) {
        const label = await endLabelEdit(ed, a.end === 'commit');
        return { editing: false, label };
      }
      return { editing: true, label: null };
    },
  });

  r.register<{ kind: string }>({
    name: 'name.tables',
    writes: [],
    description: `Random tables the name generator offers for a kind (tagged names:<kind>), most useful first. Kinds: ${NAME_KINDS.join(', ')}. Returns { kind, tables: [{ id, name }] }.`,
    args: S.obj({ kind: S.oneOf(NAME_KINDS) }, ['kind']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const src = nameSource(ed);
      if (!src) throw new AutomationError('The name generator is not available in this editor.');
      const tables = await src.tables(needKind(a.kind));
      return { kind: a.kind, tables: tables.map((t) => ({ id: t.id, name: t.name })) };
    },
  });

  r.register<{ kind: string; seed?: number; table?: string; count?: number }>({
    name: 'name.generate',
    description:
      'Roll names from the random tables tagged names:<kind> - SEEDED, so the same seed (and table) gives the same name; omit `seed` for the next one in the session. `table` picks a table (name.tables), else the most useful. `count` > 1 rolls successive seeds. Doesn\'t touch the map (use label.add / label.update with the text). Returns { text, names, table, tableId, seed, nextSeed }.',
    args: S.obj({ kind: S.oneOf(NAME_KINDS), seed: S.int('Any integer.'), table: S.str('A table id.'), count: S.int('Default 1.', { minimum: 1, maximum: 50 }) }, ['kind']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!nameSource(ed)) throw new AutomationError('The name generator is not available in this editor.');
      const ui = labelUi(ed);
      const kind = needKind(a.kind);
      let seed = a.seed ?? ui.nameSeed;
      const names: string[] = [];
      let first: { tableId: string; tableName: string; seed: number } | null = null;
      for (let i = 0; i < (a.count ?? 1); i++) {
        const r = await generateName(ed, kind, seed, a.table);
        if (!r) break;
        names.push(r.text);
        first ??= r;
        seed = nextNameSeed(r.seed);
      }
      if (!first) throw new AutomationError(`No names: no table is tagged names:${kind}${a.table ? ` (or table "${a.table}" gave nothing)` : ''}.`);
      if (a.seed === undefined) ui.nameSeed = seed;
      return { text: names[0], names, table: first.tableName, tableId: first.tableId, seed: first.seed, nextSeed: seed };
    },
  });
}
