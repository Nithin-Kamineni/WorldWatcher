/** Plan 12 S4 (F3): "Encounter tables here" - which random tables match what the probe found.
 * The probe's `env:` tags (`probeClimate(...).env`, the vocabulary random tables already use) are
 * matched against each table's tag ids; tables matching MORE of the place's tags lead, and among
 * equals the caller's order (already ranked by usefulness) is kept. Pure - the page fetches. */

/** `env:forest` -> { namespace: 'env', value: 'forest' }; null for a malformed tag. */
export function splitTag(tag: string): { namespace: string; value: string } | null {
  const i = tag.indexOf(':');
  if (i <= 0 || i === tag.length - 1) return null;
  return { namespace: tag.slice(0, i), value: tag.slice(i + 1) };
}

export interface TaggedTable {
  id: string;
  name: string;
  tagIds: readonly string[];
}

export interface TableMatch<T extends TaggedTable> {
  table: T;
  /** The place's tags this table carries (`env:forest`, ...), in the place's order. */
  matched: string[];
}

/** Tables carrying at least one of `env` (tag strings), most tags matched first, the input order
 * kept among equals; at most `limit`. `tagIdOf` maps a tag string to its id (absent = no table
 * can carry it). */
export function matchTablesToEnv<T extends TaggedTable>(tables: readonly T[], env: readonly string[], tagIdOf: ReadonlyMap<string, string>, limit = 5): TableMatch<T>[] {
  const wanted = env.map((t) => ({ tag: t, id: tagIdOf.get(t) })).filter((w): w is { tag: string; id: string } => !!w.id);
  if (!wanted.length) return [];
  const scored: Array<TableMatch<T> & { i: number }> = [];
  tables.forEach((table, i) => {
    const ids = new Set(table.tagIds);
    const matched = wanted.filter((w) => ids.has(w.id)).map((w) => w.tag);
    if (matched.length) scored.push({ table, matched, i });
  });
  scored.sort((a, b) => b.matched.length - a.matched.length || a.i - b.i);
  return scored.slice(0, limit).map(({ table, matched }) => ({ table, matched }));
}

/** The env tags no table has yet (for "No tables tagged env:taiga yet"). */
export function untaggedEnv(env: readonly string[], tagIdOf: ReadonlyMap<string, string>): string[] {
  return env.filter((t) => !tagIdOf.has(t));
}
