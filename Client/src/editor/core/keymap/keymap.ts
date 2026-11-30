/** The editor's remappable hotkeys (Plan/06 §2 "Hotkeys can be remapped in Preferences", P1;
 * decided 2026-11-29). ONE resolver for every place a key is read or shown - keyboard handling,
 * tooltips, the status bar, the `?` sheet and the command palette - so a remap shows everywhere.
 *
 * A binding is a tool or an action with a default key per map mode (W is the wall tool on a
 * battlemap and the freshwater brush on an atlas). The user's overrides are keyed by binding id
 * and by 'atlas' | 'battlemap' | 'both' and stored in useEditorUiStore. Rules:
 *   - one binding per key per mode: setting a key another binding uses in that mode is a CLASH,
 *     which the caller resolves by swapping (the other binding takes this one's old key) or not;
 *   - browser / shared editor keys are refused (keys.ts `reservedReason`);
 *   - '' unbinds; reset per binding or all.
 * Pure: no React, no store. */
import { normalizeKey, reservedReason } from './keys';

export type KeyMode = 'atlas' | 'battlemap';
export type BindingMode = KeyMode | 'both';
export const KEY_MODES: readonly KeyMode[] = ['atlas', 'battlemap'];

export interface BindingDef {
  /** `tool.<toolId>`, `brush.smart`, `view.fit`, ... */
  id: string;
  label: string;
  /** One line for tooltips and the sheet. */
  hint?: string;
  /** Section in the `?` sheet. */
  group: string;
  /** The key in each mode ('' / missing = none by default). */
  defaults: Partial<Record<KeyMode, string>>;
  /** Modes the binding exists in. */
  modes: readonly KeyMode[];
}

/** binding id -> mode -> key. A per-mode value beats `both`; '' = deliberately unbound. */
export type KeymapOverrides = Record<string, Partial<Record<BindingMode, string>>>;

export const modesOf = (m: BindingMode): KeyMode[] => (m === 'both' ? ['atlas', 'battlemap'] : [m]);

export const MODE_PHRASE: Record<KeyMode, string> = { atlas: 'in atlas maps', battlemap: 'in battlemaps' };

/** The key `def` answers to in `mode` ('' = none). */
export function effectiveKey(def: BindingDef, overrides: KeymapOverrides, mode: KeyMode): string {
  if (!def.modes.includes(mode)) return '';
  const o = overrides[def.id];
  if (o && typeof o[mode] === 'string') return o[mode]!;
  if (o && typeof o.both === 'string') return o.both;
  return def.defaults[mode] ?? '';
}

/** Whether the user changed this binding's key in `mode` (or in any mode when omitted). */
export function isCustomised(def: BindingDef, overrides: KeymapOverrides, mode?: KeyMode): boolean {
  const modes = mode ? [mode] : def.modes;
  return modes.some((m) => effectiveKey(def, overrides, m) !== (def.modes.includes(m) ? (def.defaults[m] ?? '') : ''));
}

/** key -> binding id for one mode. Earlier definitions win a (default) tie. */
export function keyIndex(defs: readonly BindingDef[], overrides: KeymapOverrides, mode: KeyMode): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of defs) {
    const k = effectiveKey(d, overrides, mode);
    if (k && !out.has(k)) out.set(k, d.id);
  }
  return out;
}

export interface Clash {
  id: string;
  label: string;
  mode: KeyMode;
  key: string;
}

export type SetResult =
  | { ok: true; overrides: KeymapOverrides; swapped: Clash[] }
  | { ok: false; reason: 'unknown' | 'invalid' | 'reserved' | 'mode'; message: string }
  | { ok: false; reason: 'clash'; message: string; clashes: Clash[] };

/** "Shift+W is Edit walls in battlemaps" - the clash prompt's line. */
export function clashMessage(key: string, clashes: readonly Clash[]): string {
  const byId = new Map<string, { label: string; modes: KeyMode[] }>();
  for (const c of clashes) {
    const e = byId.get(c.id) ?? { label: c.label, modes: [] };
    e.modes.push(c.mode);
    byId.set(c.id, e);
  }
  const parts = [...byId.values()].map((e) => `${e.label} ${e.modes.length === 2 ? 'in both map modes' : MODE_PHRASE[e.modes[0]]}`);
  return `${key} is ${parts.join(' and ')}`;
}

/** Bind `key` to binding `id` in `mode`. With `swap`, a clashing binding takes this binding's
 * previous key in that mode (or none); without it a clash is reported and nothing changes. */
export function setBinding(
  defs: readonly BindingDef[],
  overrides: KeymapOverrides,
  id: string,
  rawKey: string,
  mode: BindingMode,
  opts: { swap?: boolean } = {},
): SetResult {
  const def = defs.find((d) => d.id === id);
  if (!def) return { ok: false, reason: 'unknown', message: `No tool or command "${id}" has a hotkey (see hotkey.list).` };
  const key = normalizeKey(rawKey);
  if (key === null) return { ok: false, reason: 'invalid', message: `"${rawKey}" is not a key (try "Shift+W", "Ctrl+Alt+K", "#").` };
  const reserved = reservedReason(key);
  if (reserved) return { ok: false, reason: 'reserved', message: reserved };
  const modes = modesOf(mode).filter((m) => def.modes.includes(m));
  if (!modes.length) return { ok: false, reason: 'mode', message: `${def.label} only exists ${MODE_PHRASE[def.modes[0]]}.` };

  const clashes: Clash[] = [];
  if (key)
    for (const m of modes)
      for (const other of defs) {
        if (other.id === id) continue;
        if (effectiveKey(other, overrides, m) === key) clashes.push({ id: other.id, label: other.label, mode: m, key });
      }
  if (clashes.length && !opts.swap) return { ok: false, reason: 'clash', message: clashMessage(key, clashes), clashes };

  const next: KeymapOverrides = { ...overrides };
  const write = (bid: string, m: KeyMode, k: string) => {
    const d = defs.find((x) => x.id === bid)!;
    const cur = { ...(next[bid] ?? {}) };
    // Keep the other mode's effective key when splitting a `both` override.
    if (typeof cur.both === 'string') {
      for (const om of KEY_MODES) if (om !== m && d.modes.includes(om) && typeof cur[om] !== 'string') cur[om] = cur.both;
      delete cur.both;
    }
    cur[m] = k;
    next[bid] = cur;
  };
  const before = new Map(modes.map((m) => [m, effectiveKey(def, overrides, m)] as const));
  for (const c of clashes) write(c.id, c.mode, before.get(c.mode) ?? '');
  if (mode === 'both' && modes.length === def.modes.length) next[id] = { both: key };
  else for (const m of modes) write(id, m, key);
  return { ok: true, overrides: tidy(defs, next), swapped: clashes };
}

/** Drop overrides that equal the default, so "customised" means something. */
function tidy(defs: readonly BindingDef[], o: KeymapOverrides): KeymapOverrides {
  const out: KeymapOverrides = {};
  for (const [id, rec] of Object.entries(o)) {
    const def = defs.find((d) => d.id === id);
    if (!def) {
      out[id] = rec; // a binding this editor doesn't know (another mode's tool) - keep it
      continue;
    }
    if (def.modes.every((m) => effectiveKey(def, { [id]: rec }, m) === (def.defaults[m] ?? ''))) continue;
    out[id] = rec;
  }
  return out;
}

/** Reset one binding (all its modes), or every binding when `id` is omitted. */
export function resetBinding(overrides: KeymapOverrides, id?: string): KeymapOverrides {
  if (id === undefined) return {};
  if (!(id in overrides)) return overrides;
  const next = { ...overrides };
  delete next[id];
  return next;
}

/** A stored keymap as read back: junk entries and unparseable keys dropped (legacy / hand-edited
 * records must never break the editor). */
export function sanitizeKeymap(raw: unknown): KeymapOverrides {
  const out: KeymapOverrides = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, rec] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || !rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
    const clean: Partial<Record<BindingMode, string>> = {};
    for (const m of ['atlas', 'battlemap', 'both'] as const) {
      const v = (rec as Record<string, unknown>)[m];
      if (typeof v !== 'string') continue;
      const k = normalizeKey(v);
      if (k !== null && !reservedReason(k)) clean[m] = k;
    }
    if (Object.keys(clean).length) out[id] = clean;
  }
  return out;
}

export interface BindingRow {
  id: string;
  label: string;
  group: string;
  hint?: string;
  atlas: string | null;
  battlemap: string | null;
  customised: boolean;
}

/** Every binding with its live key per mode (null = the binding doesn't exist in that mode). */
export function listBindings(defs: readonly BindingDef[], overrides: KeymapOverrides): BindingRow[] {
  return defs.map((d) => ({
    id: d.id,
    label: d.label,
    group: d.group,
    hint: d.hint,
    atlas: d.modes.includes('atlas') ? effectiveKey(d, overrides, 'atlas') : null,
    battlemap: d.modes.includes('battlemap') ? effectiveKey(d, overrides, 'battlemap') : null,
    customised: isCustomised(d, overrides),
  }));
}
