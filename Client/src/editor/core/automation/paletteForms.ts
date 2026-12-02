/** The command palette's view of the automation registry (Phase 9, decided 2026-11-29; pickers
 * Plan/11 UI6 §3.11, ED9a 2): every registry command shows in Ctrl+K - a command with no required
 * argument runs directly, one whose required arguments are all simple (string / number / integer /
 * boolean / enum) OR pickable (a layer, a theme, a floor, the selected label, a snapshot, a
 * faction, ...) opens a small form generated from its JSON schema. Hidden: read-only queries
 * (`*.list`, `*.get`, ...) that change nothing on screen, debugging / navigation, and GEOMETRY
 * (`points`, `polygon`, `rect`) - drawing, not commands. Target T5 = every other command is
 * reachable (`paletteForms.test.ts` walks the real registry).
 *
 * A picker field's value is either a concrete id or a SENTINEL ("the selection", "the active
 * layer", "the shown floor") that the editor-aware resolver (`palettePickers.ts`) turns into ids
 * at run time. A key bound to a command (`cmd.<name>`, UI6) freezes the sentinel, not the id it
 * resolved to today, so "delete the selected label" keeps meaning that. Pure: no React. */
import type { LayerKind } from '../document/types';
import type { JsonSchema, JsonType } from './schema';
import { validate } from './schema';

export type PaletteKind = 'direct' | 'form' | 'hidden';

export interface PaletteCommandInfo {
  name: string;
  description: string;
  args: JsonSchema;
  title?: string;
}

/** Commands that only read: running one from the palette would show nothing. */
const QUERY = /\.(list|get|status|styles|presets|tables|metrics|cellAt|saved|location|getLayer|resolve|sample|distance|area|search|schema)$/;
/** Never in the palette (debugging, raw document writes, navigation the palette already has). */
const NEVER = /^(debug\.|doc\.(patch|query)$|view\.screenshot$|app\.navigate$|palette\.open$|project\.(open|create|list)$|detail\.create$)/;
/** Arguments that are drawing, not choosing: a command needing one stays hidden (Plan/11 §3.11). */
export const GEOMETRY_ARGS: ReadonlySet<string> = new Set(['points', 'polygon', 'rect']);

export const isQueryCommand = (name: string) => QUERY.test(name);
export const isNeverCommand = (name: string) => NEVER.test(name);

function types(s: JsonSchema): JsonType[] {
  return !s.type ? [] : Array.isArray(s.type) ? s.type : [s.type];
}

/** A field the form can render: one scalar type (nullable allowed) or an enum. */
export function isSimpleSchema(s: JsonSchema): boolean {
  if (s.enum && s.enum.length) return s.enum.every((v) => v === null || ['string', 'number', 'boolean'].includes(typeof v));
  const t = types(s).filter((x) => x !== 'null');
  return t.length === 1 && (t[0] === 'string' || t[0] === 'number' || t[0] === 'integer' || t[0] === 'boolean');
}

/** An id the user can't be expected to type ("layerId", "id", "projectId"). */
const isIdField = (name: string) => name === 'id' || /Ids?$/.test(name);

// ------------------------------------------------------------------------------ pickers

/** Map items the palette can take from the selection or a click on the map. `fitTarget` = a path
 * or a territory (label.fitToPath). */
export type ItemKind = 'label' | 'path' | 'shape' | 'territory' | 'overlay' | 'trace' | 'pin' | 'wall' | 'door' | 'light' | 'river' | 'object' | 'fitTarget';

export type PickerSpec =
  /** `kinds` null = any layer. */
  | { type: 'layer'; kinds: readonly LayerKind[] | null }
  | { type: 'theme' }
  | { type: 'floor' }
  | { type: 'tool' }
  | { type: 'item'; item: ItemKind; multiple: boolean }
  | { type: 'snapshot' }
  | { type: 'brush' }
  | { type: 'entity'; entity: 'faction' | 'link' }
  /** `custom` = only your uploads (a brush tip). */
  | { type: 'asset'; multiple: boolean; custom: boolean }
  | { type: 'materials' }
  | { type: 'artStyles' }
  | { type: 'file' };

export type PickerType = PickerSpec['type'];

/** Command prefix -> the item kind its `id` / `ids` names. */
const ITEM_BY_PREFIX: Readonly<Record<string, ItemKind>> = {
  label: 'label',
  path: 'path',
  shape: 'shape',
  box: 'overlay',
  overlay: 'overlay',
  territory: 'territory',
  trace: 'trace',
  pin: 'pin',
  wall: 'wall',
  door: 'door',
  light: 'light',
  river: 'river',
  // R9: a feature id is a river id when picked from the map (label-only features: feature.list).
  feature: 'river',
};

/** Command prefix -> the layer kinds its `layer` / `layerId` may name (missing = any). */
const LAYER_KINDS_BY_PREFIX: Readonly<Record<string, readonly LayerKind[]>> = {
  label: ['labels'],
  path: ['paths'],
  shape: ['paths'],
  territory: ['regions'],
  box: ['overlays'],
  compass: ['overlays'],
  windrose: ['overlays'],
  scaleBar: ['overlays'],
  frame: ['overlays'],
  trace: ['overlays'],
  overlay: ['overlays'],
  pin: ['pins'],
  pinGroup: ['pins'],
  wall: ['walls'],
  door: ['walls'],
  light: ['lights'],
  stamp: ['stamps'],
  prop: ['stamps'],
  objects: ['stamps'],
  scatter: ['stamps'],
  colour: ['colourPaint'],
  splat: ['texturePaint'],
  filter: ['filter'],
};

/** The picker an argument gets, detected by name + schema (Plan/11 §3.11's table), or null for a
 * plain field. */
export function pickerFor(command: string, field: string, schema: JsonSchema | undefined): PickerSpec | null {
  const prefix = command.split('.')[0];
  const isArray = !!schema && types(schema).includes('array');
  if (field === 'themeId' && schema?.enum?.length) return { type: 'theme' };
  if (field === 'floorId') return { type: 'floor' };
  if (field === 'toolId') return { type: 'tool' };
  if (field === 'layerId' || field === 'layer') return { type: 'layer', kinds: LAYER_KINDS_BY_PREFIX[prefix] ?? null };
  if (field === 'group' && prefix === 'pin') return { type: 'layer', kinds: ['pins'] };
  if (field === 'id' && prefix === 'pinGroup') return { type: 'layer', kinds: ['pins'] };
  if (field === 'id' && prefix === 'filter') return { type: 'layer', kinds: ['filter'] };
  if (field === 'id' && prefix === 'snapshot') return { type: 'snapshot' };
  if (field === 'id' && prefix === 'brush') return { type: 'brush' };
  if (field === 'factionId') return { type: 'entity', entity: 'faction' };
  if (field === 'link') return { type: 'entity', entity: 'link' };
  if (field === 'assetId' || (prefix === 'asset' && (field === 'id' || field === 'ids')) || (command === 'stamp.place' && field === 'asset'))
    return { type: 'asset', multiple: isArray, custom: command === 'brush.add' };
  if (field === 'materials') return { type: 'materials' };
  if (field === 'styles' && command === 'project.setArtStyle') return { type: 'artStyles' };
  if (field === 'data' && command === 'theme.import') return { type: 'file' };
  if (field === 'objectId') return { type: 'item', item: 'object', multiple: false };
  // Plan 12 S7: town.setFact / heraldry.get name a settlement pin
  if (field === 'pinId') return { type: 'item', item: 'pin', multiple: false };
  if (field === 'target' && command === 'label.fitToPath') return { type: 'item', item: 'fitTarget', multiple: false };
  if (field === 'with' && command === 'path.join') return { type: 'item', item: 'path', multiple: false };
  // Plan 12 S10 R8: reveal a territory under the blackout
  if (field === 'id' && command === 'unexplored.revealTerritory') return { type: 'item', item: 'territory', multiple: false };
  const item = ITEM_BY_PREFIX[prefix];
  if (item && (field === 'id' || field === 'ids')) return { type: 'item', item, multiple: field === 'ids' || isArray };
  return null;
}

/** Optional arguments shown as a picker (the rest of the optional pickers keep the command's own
 * default - a link, a snapshot, a theme are never optional anyway). */
const OPTIONAL_PICKERS: ReadonlySet<PickerType> = new Set(['layer', 'floor', 'item', 'asset']);

/** Sentinels a picker field can hold instead of an id - resolved when the command runs. */
export const SELECTION = '$selection';
export const ACTIVE_LAYER = '$active';
export const SHOWN_FLOOR = '$floor';
export const isSentinel = (v: unknown): v is string => v === SELECTION || v === ACTIVE_LAYER || v === SHOWN_FLOOR;

export function classifyCommand(cmd: PaletteCommandInfo): PaletteKind {
  if (QUERY.test(cmd.name) || NEVER.test(cmd.name)) return 'hidden';
  const props = cmd.args.properties ?? {};
  const required = cmd.args.required ?? [];
  if (!required.length) return 'direct';
  for (const r of required) {
    const s = props[r];
    if (!s || GEOMETRY_ARGS.has(r)) return 'hidden';
    if (pickerFor(cmd.name, r, s)) continue;
    if (!isSimpleSchema(s) || isIdField(r)) return 'hidden';
  }
  return 'form';
}

export type FieldKind = 'text' | 'number' | 'integer' | 'boolean' | 'enum' | 'picker';

export interface FormField {
  name: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  description?: string;
  options?: ReadonlyArray<string | number | boolean>;
  min?: number;
  max?: number;
  default?: unknown;
  /** kind 'picker'. */
  picker?: PickerSpec;
  /** The schema allows null (territory.linkFaction's factionId: null = clear the link). */
  nullable?: boolean;
}

/** "pxPerSquare" -> "Px per square", "feetPerSquare" -> "Feet per square". */
export function humanize(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const ITEM_NOUN: Readonly<Record<ItemKind, string>> = {
  label: 'Label',
  path: 'Path',
  shape: 'Shape',
  territory: 'Territory',
  overlay: 'Overlay',
  trace: 'Trace image',
  pin: 'Pin',
  wall: 'Wall',
  door: 'Door',
  light: 'Light',
  river: 'River',
  object: 'Object',
  fitTarget: 'Path or territory',
};

export function itemNoun(item: ItemKind, plural = false): string {
  const n = ITEM_NOUN[item];
  if (!plural) return n;
  return item === 'fitTarget' ? 'Paths or territories' : item === 'territory' ? 'Territories' : `${n}s`;
}

/** A picker field's label: "Label", "Layer", "Floor", "Pin group", ... - the thing, not the id. */
function pickerLabel(name: string, p: PickerSpec): string {
  switch (p.type) {
    case 'item':
      if (name === 'with') return 'Join with';
      if (name === 'target') return 'Fit to';
      return itemNoun(p.item, p.multiple);
    case 'layer':
      return p.kinds?.length === 1 && p.kinds[0] === 'pins' ? 'Pin group' : p.kinds?.length === 1 && p.kinds[0] === 'filter' ? 'Filter' : 'Layer';
    case 'theme':
      return 'Theme';
    case 'floor':
      return 'Floor';
    case 'tool':
      return 'Tool';
    case 'snapshot':
      return 'Snapshot';
    case 'brush':
      return 'Brush';
    case 'entity':
      return p.entity === 'faction' ? 'Faction' : 'Link';
    case 'asset':
      return p.multiple ? 'Stamps' : p.custom ? 'Brush tip image' : 'Stamp';
    case 'materials':
      return 'Materials';
    case 'artStyles':
      return 'Art styles';
    case 'file':
      return 'Theme file';
  }
}

/** The form for a 'form' command: required fields first, then the optional simple ones and the
 * optional layer / floor / item / asset pickers (complex optional arguments are left out - the
 * command runs with their defaults). `command` names the command, which picker detection needs. */
export function formFields(args: JsonSchema, command = ''): FormField[] {
  const props = args.properties ?? {};
  const required = new Set(args.required ?? []);
  const out: FormField[] = [];
  const names = [...Object.keys(props)].sort((a, b) => Number(required.has(b)) - Number(required.has(a)));
  for (const name of names) {
    const s = props[name];
    const req = required.has(name);
    if (GEOMETRY_ARGS.has(name)) continue;
    const picker = command ? pickerFor(command, name, s) : null;
    if (picker) {
      if (!req && !OPTIONAL_PICKERS.has(picker.type)) continue;
      // An optional asset only where it is the point of the command ("Replace with…"); a compass
      // rose's art id stays the command's default.
      if (!req && picker.type === 'asset' && command !== 'wonderdraft.resolveSubstitute') continue;
      out.push({ name, label: pickerLabel(name, picker), kind: 'picker', required: req, description: s.description, picker, nullable: types(s).includes('null') });
      continue;
    }
    if (!isSimpleSchema(s) || (isIdField(name) && !req)) continue;
    const t = types(s).filter((x) => x !== 'null')[0];
    const kind: FieldKind = s.enum?.length ? 'enum' : t === 'boolean' ? 'boolean' : t === 'integer' ? 'integer' : t === 'number' ? 'number' : 'text';
    out.push({
      name,
      label: humanize(name),
      kind,
      required: req,
      description: s.description,
      options: s.enum ? (s.enum.filter((v) => v !== null) as Array<string | number | boolean>) : undefined,
      min: s.minimum,
      max: s.maximum,
      default: s.default,
    });
  }
  return out;
}

/** Turns a sentinel into the value the command takes (ids, a layer id, a floor id), or explains
 * why it can't ("Nothing selected"). Supplied by `palettePickers.ts`; tests pass a fake. */
export type PickerResolver = (field: FormField, sentinel: string) => { value?: unknown; error?: string };

export interface FormArgs {
  /** What the command runs with (sentinels resolved). */
  args: Record<string, unknown>;
  /** The same with sentinels KEPT - what a key bound to the command stores (`cmd.<name>`). */
  frozen: Record<string, unknown>;
  errors: Record<string, string>;
}

function pickerValue(f: FormField, raw: unknown, resolve: PickerResolver | undefined): { value?: unknown; error?: string } {
  let v = raw;
  if (isSentinel(raw)) {
    if (!resolve) return { error: 'Not available here' };
    const r = resolve(f, raw);
    if (r.error) return { error: r.error };
    v = r.value;
  }
  const p = f.picker!;
  const multiple = (p.type === 'item' || p.type === 'asset') && p.multiple;
  if (multiple || p.type === 'materials' || p.type === 'artStyles') {
    const list = (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).filter((x) => typeof x === 'string' && x);
    if (!list.length && p.type !== 'artStyles') return { error: p.type === 'item' ? `No ${itemNoun(p.item, true).toLowerCase()} picked` : 'Pick at least one' };
    return { value: list };
  }
  if (Array.isArray(v)) v = v[0];
  return { value: v };
}

/** The form's raw values -> command arguments. Numbers parsed, empty optional fields left out,
 * picker sentinels resolved through `resolve`; every problem reported by field name, then the
 * schema validator runs over the result. */
export function argsFromForm(args: JsonSchema, fields: readonly FormField[], values: Record<string, unknown>, resolve?: PickerResolver): FormArgs {
  const out: Record<string, unknown> = {};
  const frozen: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const raw = values[f.name];
    const empty = raw === undefined || (raw === null && !f.nullable) || (typeof raw === 'string' && raw.trim() === '') || (Array.isArray(raw) && !raw.length && f.picker?.type !== 'artStyles');
    if (f.kind === 'boolean') {
      if (raw === undefined && !f.required) continue;
      out[f.name] = frozen[f.name] = raw === true || raw === 'true';
      continue;
    }
    if (empty) {
      if (f.required) errors[f.name] = f.kind === 'picker' ? 'Pick one' : 'Required';
      continue;
    }
    if (f.kind === 'picker') {
      if (raw === null) {
        out[f.name] = frozen[f.name] = null;
        continue;
      }
      const r = pickerValue(f, raw, resolve);
      if (r.error) errors[f.name] = r.error;
      else {
        out[f.name] = r.value;
        frozen[f.name] = isSentinel(raw) ? raw : r.value;
      }
      continue;
    }
    if (f.kind === 'number' || f.kind === 'integer') {
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n)) errors[f.name] = 'Enter a number';
      else if (f.kind === 'integer' && !Number.isInteger(n)) errors[f.name] = 'Enter a whole number';
      else if (f.min !== undefined && n < f.min) errors[f.name] = `At least ${f.min}`;
      else if (f.max !== undefined && n > f.max) errors[f.name] = `At most ${f.max}`;
      else out[f.name] = frozen[f.name] = n;
      continue;
    }
    if (f.kind === 'enum') {
      const opt = f.options?.find((o) => String(o) === String(raw));
      if (opt === undefined) errors[f.name] = 'Pick one';
      else out[f.name] = frozen[f.name] = opt;
      continue;
    }
    out[f.name] = frozen[f.name] = String(raw);
  }
  if (!Object.keys(errors).length)
    for (const e of validate(args, out)) {
      const m = /^\$\.([^.:[\]]+)[^:]*: (.*)$/.exec(e);
      if (m) errors[m[1]] = m[2];
      else errors._ = e;
    }
  return { args: out, frozen, errors };
}

/** One line naming frozen arguments, for a key's row in the `?` sheet: "Layer: the active layer ·
 * Mode: replace". `name` turns a concrete id into something readable (a layer's name). */
export function describeFrozenArgs(fields: readonly FormField[], frozen: Record<string, unknown>, name: (f: FormField, value: unknown) => string = (_f, v) => String(v)): string {
  const parts: string[] = [];
  for (const f of fields) {
    if (!(f.name in frozen)) continue;
    const v = frozen[f.name];
    let text: string;
    if (v === SELECTION) text = 'the selection';
    else if (v === ACTIVE_LAYER) text = 'the active layer';
    else if (v === SHOWN_FLOOR) text = 'the shown floor';
    else if (v === null) text = 'none';
    else if (typeof v === 'boolean') text = v ? 'on' : 'off';
    else if (Array.isArray(v)) text = v.length > 2 ? `${v.length} picked` : v.map((x) => name(f, x)).join(', ');
    else if (f.kind === 'picker') text = name(f, v);
    else text = typeof v === 'object' ? 'a file' : String(v);
    parts.push(`${f.label}: ${text}`);
  }
  return parts.join(' · ');
}

/** "landmass.generate" -> "Landmass: generate", "project.sendToMap" -> "Project: send to map",
 * "autoWalls.fromRender" -> "Auto walls: from render". A command's own `title` wins. */
export function commandTitle(cmd: Pick<PaletteCommandInfo, 'name' | 'title'>): string {
  if (cmd.title) return cmd.title;
  const parts = cmd.name.split('.');
  const verb = parts.pop() ?? cmd.name;
  const noun = humanize(parts.join(' '));
  return noun ? `${noun}: ${humanize(verb).toLowerCase()}` : humanize(verb);
}

/** The first sentence of a description, for the palette's second line. */
export function shortDescription(text: string, max = 110): string {
  const first = text.split(/(?<=[.!?])\s/)[0] ?? text;
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}

export interface OrderedEntry {
  id: string;
  /** 0 tools, 1 page actions, 2 registry commands. */
  tier: number;
}

/** The palette's order for an empty query: recently run first (most recent first), then tools,
 * page actions, registry commands - each tier in its given order. Stable. */
export function orderEditorEntries<T extends OrderedEntry>(entries: readonly T[], recent: readonly string[]): T[] {
  const rank = new Map(recent.map((id, i) => [id, i] as const));
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const ra = rank.get(a.e.id);
      const rb = rank.get(b.e.id);
      if (ra !== undefined || rb !== undefined) return (ra ?? Infinity) - (rb ?? Infinity);
      return a.e.tier - b.e.tier || a.i - b.i;
    })
    .map((x) => x.e);
}

/** Push `id` to the front of the recent list (deduped, capped). */
export function pushRecent(recent: readonly string[], id: string, cap = 8): string[] {
  return [id, ...recent.filter((r) => r !== id)].slice(0, cap);
}
