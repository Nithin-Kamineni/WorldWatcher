/** The label name generator (Phase 6, Plan/03 §8, Plan/05 §5; decided 2026-11-29): random tables
 * tagged `names:<kind>` (Database/Maintainance/scripts/seed_name_tags.py) rolled SEEDED in the
 * browser, so the same seed over the same rows gives the same name on any machine and "Reroll"
 * is just the next seed. No Math.random: integer hashes (objects/random.ts).
 *
 * The editor core never fetches. Whatever lists the tables and loads their rows comes in as a
 * `NameSource` (the page installs the API one, editor/names/apiNameSource.ts; tests a fake),
 * one per editor (WeakMap, like vector/drafts.ts). Pure apart from that; `names.test.ts`. */
import type { NameKind } from '../document/labels';
import { hash32 } from '../objects/random';

/** A table offered for a kind (already ranked by the source: usefulness first). */
export interface NameTableInfo {
  id: string;
  name: string;
  description?: string | null;
}

export interface NameEntry {
  min: number | null;
  max: number | null;
  weight: number | null;
  kind: string;
  text: string | null;
  /** table_ref: the table to roll instead. */
  targetTableId?: string | null;
  /** creature / npc / item refs: the referenced row's name. */
  refName?: string | null;
}

export interface NameColumn {
  name: string;
  dieCount: number;
  dieSides: number;
  dieModifier: number;
  entries: NameEntry[];
}

export interface NameTableRows {
  id: string;
  name: string;
  /** Python str.format-style "{Column} of {Other}" (the table's combine template), or null. */
  combineTemplate: string | null;
  columns: NameColumn[];
}

export interface NameSource {
  /** Tables tagged `names:<kind>`, most useful first. */
  tables(kind: NameKind): Promise<NameTableInfo[]>;
  /** A table's rows (cached by the source). */
  rows(tableId: string): Promise<NameTableRows>;
  /** The DM accepted a name from this table (a usefulness signal). */
  recordUse?(tableId: string): void;
}

const sources = new WeakMap<object, NameSource>();

export function setNameSource(editor: object, source: NameSource | null): void {
  if (source) sources.set(editor, source);
  else sources.delete(editor);
}

export function nameSource(editor: object): NameSource | null {
  return sources.get(editor) ?? null;
}

/** How deep table_ref rows are followed. */
const MAX_DEPTH = 4;

/** A uniform integer in [0, n) from (seed, salt). */
function pick(seed: number, salt: number, n: number): number {
  return n <= 1 ? 0 : hash32(seed, salt) % n;
}

/** A seeded `count`d`sides`+mod roll. */
function rollDice(seed: number, salt: number, count: number, sides: number, mod: number): number {
  let t = mod;
  for (let i = 0; i < Math.max(1, count); i++) t += 1 + pick(seed, salt * 31 + i, Math.max(1, sides));
  return t;
}

/** The entry a column gives for `seed`: ranged entries by a seeded roll of the column's dice (the
 * printed table's odds); unranged ones by weight (default 1). Sparse ranges that the roll misses
 * fall back to the weighted pick, so a roll always lands somewhere. */
export function pickEntry(col: NameColumn, seed: number, salt: number): NameEntry | null {
  const es = col.entries.filter((e) => e.kind !== 'text' || (e.text ?? '').trim());
  if (!es.length) return null;
  const ranged = es.filter((e) => e.min !== null && e.max !== null);
  if (ranged.length === es.length && col.dieSides > 0) {
    const t = rollDice(seed, salt, col.dieCount, col.dieSides, col.dieModifier);
    const hit = ranged.find((e) => t >= (e.min as number) && t <= (e.max as number));
    if (hit) return hit;
  }
  let total = 0;
  for (const e of es) total += Math.max(0, e.weight ?? 1);
  if (total <= 0) return es[pick(seed, salt, es.length)];
  // Integer weights keep it exact; fractional ones are scaled.
  const scale = es.every((e) => Number.isInteger(e.weight ?? 1)) ? 1 : 1000;
  let r = pick(seed, salt ^ 0x5bd1, Math.round(total * scale));
  for (const e of es) {
    r -= Math.round(Math.max(0, e.weight ?? 1) * scale);
    if (r < 0) return e;
  }
  return es[es.length - 1];
}

/** Settlement-kind words some source tables append to the name ("Berleben Town"). */
const KIND_SUFFIX = /\s+(?:town|city|village|hamlet|metropolis|capital|military outpost|outpost|fortress|port)$/i;

/** A table row as a label: printed roll numbers ("03-04 Art", "3 Baeshra"), trailing glosses
 * ("(animal)", " - meaning ...") and settlement-kind suffixes go; inline whitespace collapses.
 * Never returns '' for a non-empty row (falls back to the trimmed original). */
export function cleanName(raw: string): string {
  const orig = raw.replace(/\s+/g, ' ').trim();
  let s = orig.replace(/^\d+(?:\s*[-–]\s*\d+)?[.)]?\s+/, '');
  s = s.replace(/\s*\([^)]*\)\s*$/, '');
  s = s.replace(/\s+[-–—:]\s+.*$/, '');
  if (s.split(' ').length >= 2) s = s.replace(KIND_SUFFIX, '');
  s = s.replace(/[.;,]+$/, '').trim();
  return s || orig;
}

/** One name from `table` for `seed`: one entry per column, table_ref rows rolled recursively (each
 * through `load`), combined with the table's template when it has one, else joined with spaces.
 * Deterministic for (rows, seed). Empty string when the table has nothing to give. */
export async function rollName(table: NameTableRows, seed: number, load: (tableId: string) => Promise<NameTableRows>, depth = 0): Promise<string> {
  const parts: { col: string; text: string }[] = [];
  for (let c = 0; c < table.columns.length; c++) {
    const col = table.columns[c];
    const salt = hash32(depth + 1, c + 1);
    const e = pickEntry(col, seed, salt);
    if (!e) continue;
    let text = '';
    if (e.kind === 'table_ref' && e.targetTableId && depth < MAX_DEPTH) {
      try {
        text = await rollName(await load(e.targetTableId), hash32(seed, salt), load, depth + 1);
      } catch {
        text = e.text ?? '';
      }
    } else if (e.kind === 'text') text = e.text ?? '';
    else text = e.refName ?? e.text ?? '';
    text = cleanName(text);
    if (text) parts.push({ col: col.name, text });
  }
  if (!parts.length) return '';
  if (table.combineTemplate) {
    const byName = new Map(parts.map((p) => [p.col, p.text]));
    let ok = true;
    const out = table.combineTemplate.replace(/\{([^{}]*)\}/g, (_m, key: string) => {
      const v = byName.get(key) ?? (/^col(\d+)$/.test(key) ? parts[Number(key.slice(3))]?.text : undefined);
      if (v === undefined) ok = false;
      return v ?? '';
    });
    if (ok && out.trim()) return out.replace(/\s+/g, ' ').trim();
  }
  return parts.map((p) => p.text).join(' ');
}

/** The seed after `seed` (Reroll). 0..2^31. */
export function nextNameSeed(seed: number): number {
  return hash32(seed, 0x4e41) & 0x7fffffff;
}

/** Roll a name of `kind` through the editor's source: table `tableId`, or the most useful one.
 * Null when there is no source or no table. */
export async function generateName(editor: object, kind: NameKind, seed: number, tableId?: string): Promise<{ text: string; tableId: string; tableName: string; seed: number } | null> {
  const src = nameSource(editor);
  if (!src) return null;
  const tables = await src.tables(kind);
  const info = tableId ? (tables.find((t) => t.id === tableId) ?? { id: tableId, name: '' }) : tables[0];
  if (!info) return null;
  const rows = await src.rows(info.id);
  // A table whose roll comes out empty (all refs, say): try the next few seeds.
  let s = seed;
  for (let i = 0; i < 4; i++) {
    const text = await rollName(rows, s, (id) => src.rows(id));
    if (text) return { text, tableId: info.id, tableName: info.name || rows.name, seed: s };
    s = nextNameSeed(s);
  }
  return null;
}
