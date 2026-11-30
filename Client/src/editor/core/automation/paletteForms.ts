/** The command palette's view of the automation registry (Phase 9, decided 2026-11-29): every
 * registry command shows in Ctrl+K - a command with no required argument runs directly, one whose
 * required arguments are all simple (string / number / integer / boolean / enum) opens a small
 * form generated from its JSON schema, and the rest (ids the UI picks, point lists, nested
 * objects) stay hidden, as do read-only queries (`*.list`, `*.get`, ...) that change nothing on
 * screen. Pure: no React. */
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
const NEVER = /^(debug\.|doc\.patch$|app\.navigate$|palette\.open$|project\.(open|create|list)$)/;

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

export function classifyCommand(cmd: PaletteCommandInfo): PaletteKind {
  if (QUERY.test(cmd.name) || NEVER.test(cmd.name)) return 'hidden';
  const props = cmd.args.properties ?? {};
  const required = cmd.args.required ?? [];
  if (!required.length) return 'direct';
  for (const r of required) {
    const s = props[r];
    if (!s || !isSimpleSchema(s) || isIdField(r)) return 'hidden';
  }
  return 'form';
}

export type FieldKind = 'text' | 'number' | 'integer' | 'boolean' | 'enum';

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

/** The form for a 'form' command: required fields first, then the optional simple ones (complex
 * optional arguments are left out - the command runs with their defaults). */
export function formFields(args: JsonSchema): FormField[] {
  const props = args.properties ?? {};
  const required = new Set(args.required ?? []);
  const out: FormField[] = [];
  const names = [...Object.keys(props)].sort((a, b) => Number(required.has(b)) - Number(required.has(a)));
  for (const name of names) {
    const s = props[name];
    if (!isSimpleSchema(s) || (isIdField(name) && !required.has(name))) continue;
    const t = types(s).filter((x) => x !== 'null')[0];
    const kind: FieldKind = s.enum?.length ? 'enum' : t === 'boolean' ? 'boolean' : t === 'integer' ? 'integer' : t === 'number' ? 'number' : 'text';
    out.push({
      name,
      label: humanize(name),
      kind,
      required: required.has(name),
      description: s.description,
      options: s.enum ? (s.enum.filter((v) => v !== null) as Array<string | number | boolean>) : undefined,
      min: s.minimum,
      max: s.maximum,
      default: s.default,
    });
  }
  return out;
}

/** The form's raw values -> command arguments. Numbers parsed, empty optional fields left out;
 * every problem reported by field name, then the schema validator runs over the result. */
export function argsFromForm(args: JsonSchema, fields: readonly FormField[], values: Record<string, unknown>): { args: Record<string, unknown>; errors: Record<string, string> } {
  const out: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const raw = values[f.name];
    const empty = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');
    if (f.kind === 'boolean') {
      if (raw === undefined && !f.required) continue;
      out[f.name] = raw === true || raw === 'true';
      continue;
    }
    if (empty) {
      if (f.required) errors[f.name] = 'Required';
      continue;
    }
    if (f.kind === 'number' || f.kind === 'integer') {
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n)) errors[f.name] = 'Enter a number';
      else if (f.kind === 'integer' && !Number.isInteger(n)) errors[f.name] = 'Enter a whole number';
      else if (f.min !== undefined && n < f.min) errors[f.name] = `At least ${f.min}`;
      else if (f.max !== undefined && n > f.max) errors[f.name] = `At most ${f.max}`;
      else out[f.name] = n;
      continue;
    }
    if (f.kind === 'enum') {
      const opt = f.options?.find((o) => String(o) === String(raw));
      if (opt === undefined) errors[f.name] = 'Pick one';
      else out[f.name] = opt;
      continue;
    }
    out[f.name] = String(raw);
  }
  if (!Object.keys(errors).length)
    for (const e of validate(args, out)) {
      const m = /^\$\.([^.:[\]]+)[^:]*: (.*)$/.exec(e);
      if (m) errors[m[1]] = m[2];
      else errors._ = e;
    }
  return { args: out, errors };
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
