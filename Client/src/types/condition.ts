/** A rules condition / status / disease from the compendium's `conditions` table - Prone,
 * Grappled, Exhaustion, Bloodied... Reference data: notes mention it by id
 * (`span.ww-ref[data-ref-type=condition]`), never restate its text. */
export interface Condition {
  id: string;
  name: string;
  /** `condition` | `status` | `disease`, or null for an untyped row. */
  conditionType: string | null;
  /** Rules text, plain text with newlines. */
  description: string;
}

/** One entry per name, for the @-mention picker. The table carries each core condition once
 * per rules edition; the row with the longer rules text is kept (reliably the fuller one -
 * the same rule as useEffectCatalogStore), so the picker never lists "Prone" twice. Rows the
 * picker drops still resolve by id for a mention that already points at one. */
export function dedupeConditionsByName(conditions: Condition[]): Condition[] {
  const byName = new Map<string, Condition>();
  for (const c of conditions) {
    const key = c.name.trim().toLowerCase();
    if (!key) continue;
    const existing = byName.get(key);
    if (!existing || c.description.length > existing.description.length) byName.set(key, c);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
