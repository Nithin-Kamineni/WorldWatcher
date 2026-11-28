/** Map tags are "namespace:value" strings from the shared tag vocabulary (the same `tag` table
 * random tables use). The namespaces are the facets a DM filters by - and what a future
 * "suggest a map for this encounter" feature would match against. */

export interface MapTagNamespace {
  id: string;
  label: string;
  color: 'primary' | 'secondary' | 'success' | 'warning' | 'info' | 'error' | 'default';
}

/** Display order of the facets: where it is, what it is, what it is good for, then detail. */
export const MAP_TAG_NAMESPACES: MapTagNamespace[] = [
  { id: 'env', label: 'Environment', color: 'success' },
  { id: 'site', label: 'Site', color: 'primary' },
  { id: 'encounter', label: 'Good for', color: 'error' },
  { id: 'theme', label: 'Theme', color: 'secondary' },
  { id: 'light', label: 'Light', color: 'warning' },
  { id: 'season', label: 'Season', color: 'info' },
  { id: 'feature', label: 'Terrain features', color: 'default' },
  { id: 'size', label: 'Size', color: 'default' },
  { id: 'floors', label: 'Floors', color: 'default' },
];

const NAMESPACE_BY_ID = new Map(MAP_TAG_NAMESPACES.map((ns) => [ns.id, ns]));
const ORDER = new Map(MAP_TAG_NAMESPACES.map((ns, i) => [ns.id, i]));

export interface ParsedMapTag {
  tag: string;
  namespace: string;
  value: string;
}

export function parseMapTag(tag: string): ParsedMapTag | null {
  const i = tag.indexOf(':');
  if (i <= 0 || i === tag.length - 1) return null;
  return { tag, namespace: tag.slice(0, i), value: tag.slice(i + 1) };
}

/** "throne-room" -> "Throne room". */
export function mapTagValueLabel(value: string): string {
  const text = value.replace(/[-_]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function mapTagNamespace(namespace: string): MapTagNamespace {
  return NAMESPACE_BY_ID.get(namespace) ?? { id: namespace, label: mapTagValueLabel(namespace), color: 'default' };
}

/** Known namespaces first in their facet order, unknown ones after, alphabetically; malformed
 * tags are dropped rather than rendered as garbage. */
export function sortMapTags(tags: readonly string[]): ParsedMapTag[] {
  return tags
    .map(parseMapTag)
    .filter((t): t is ParsedMapTag => t !== null)
    .sort(
      (a, b) =>
        (ORDER.get(a.namespace) ?? 99) - (ORDER.get(b.namespace) ?? 99) ||
        a.namespace.localeCompare(b.namespace) ||
        a.value.localeCompare(b.value),
    );
}

export function groupMapTagsByNamespace<T extends { namespace: string }>(items: readonly T[]): [MapTagNamespace, T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const list = groups.get(item.namespace);
    if (list) list.push(item);
    else groups.set(item.namespace, [item]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (ORDER.get(a) ?? 99) - (ORDER.get(b) ?? 99) || a.localeCompare(b))
    .map(([ns, list]) => [mapTagNamespace(ns), list]);
}

/** Toggling a facet value keeps the selection in a stable order, so the request URL (and any
 * cache keyed on it) does not change just because chips were clicked in a different order. */
export function toggleMapTag(selected: readonly string[], tag: string): string[] {
  const next = selected.includes(tag) ? selected.filter((t) => t !== tag) : [...selected, tag];
  return sortMapTags(next).map((t) => t.tag);
}
