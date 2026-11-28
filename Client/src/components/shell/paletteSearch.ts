/** Pure ranking / keyboard logic for the command palette (CommandPalette.tsx), split out so it
 * can be unit-tested without a DOM. */

export interface PaletteMatchable {
  label: string;
  /** Extra words that should find this entry without being shown ("npc", "monster"). */
  keywords?: string[];
  /** Matched after the label and keywords - a note's body, so a search finds what is written
   * IN a note. A hit here is reported with a snippet. */
  searchText?: string;
}

export interface RankedEntry<T> {
  entry: T;
  /** 0 exact label, 1 label prefix, 2 label word prefix, 3 label substring, 4 keyword, 5 body text. */
  rank: number;
  /** Only for a body-text hit: the line around the match, so it shows WHY it matched. */
  snippet?: string;
}

/** How well `name` matches the lowercase query `q`: 0 exact, 1 prefix, 2 a word starts with
 * it, 3 substring, -1 no match. Exact beats prefix so "goblin" puts the Goblin stat block
 * above twenty encounters named "Goblin ...". A multi-word query matches when every word does, ranked by the
 * worst of them, so "new npc" finds "New NPC" and "gob boss" finds "Goblin Boss". */
export function matchRank(name: string, q: string): number {
  const n = name.toLowerCase();
  if (!q || n === q) return 0;
  if (n.startsWith(q)) return 1;
  const words = n.split(/[\s\-_/(),.]+/).filter(Boolean);
  if (words.some((w) => w.startsWith(q))) return 2;
  if (n.includes(q)) return 3;
  const parts = q.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return -1;
  let worst = 0;
  for (const part of parts) {
    const r = words.some((w) => w.startsWith(part)) ? 2 : n.includes(part) ? 3 : -1;
    if (r < 0) return -1;
    worst = Math.max(worst, r);
  }
  return worst;
}

/** The line of `text` around the first hit of lowercase `q`. */
export function snippetAround(text: string, q: string): string {
  const at = text.toLowerCase().indexOf(q);
  if (at < 0) return '';
  const lineStart = Math.max(text.lastIndexOf('\n', at) + 1, at - 40);
  const nextBreak = text.indexOf('\n', at);
  const lineEnd = nextBreak < 0 ? text.length : nextBreak;
  const snippet = text.slice(lineStart, Math.min(lineEnd, at + q.length + 60)).trim();
  return (lineStart > 0 && text[lineStart - 1] !== '\n' ? '…' : '') + snippet;
}

/** Filters and ranks entries against a raw query. An empty query keeps every entry in its
 * given order; otherwise the best matches come first and ties keep their given order. */
export function rankPaletteEntries<T extends PaletteMatchable>(entries: T[], query: string): RankedEntry<T>[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries.map((entry) => ({ entry, rank: 0 }));
  const out: RankedEntry<T>[] = [];
  for (const entry of entries) {
    let rank = matchRank(entry.label, q);
    if (rank < 0 && entry.keywords?.some((k) => matchRank(k, q) >= 0 || matchRank(`${k} ${entry.label}`, q) >= 0)) rank = 4;
    if (rank >= 0) {
      out.push({ entry, rank });
      continue;
    }
    if (entry.searchText && entry.searchText.toLowerCase().includes(q)) {
      out.push({ entry, rank: 5, snippet: snippetAround(entry.searchText, q) });
    }
  }
  // Array.prototype.sort is stable, so equal ranks keep their input order.
  return out.sort((a, b) => a.rank - b.rank);
}

/** The order to show groups in: as given for an empty query, otherwise by each group's best
 * hit so the top result is always the first row (and the one Enter picks). Groups without a
 * hit are dropped. */
export function orderGroups<G extends string>(
  ranked: { rank: number; group: G }[],
  defaultOrder: readonly G[],
  hasQuery: boolean,
): G[] {
  const best = new Map<G, number>();
  for (const r of ranked) best.set(r.group, Math.min(best.get(r.group) ?? Infinity, r.rank));
  const present = defaultOrder.filter((g) => best.has(g));
  if (!hasQuery) return present;
  return [...present].sort((a, b) => best.get(a)! - best.get(b)!);
}

/** Moves a keyboard highlight by `delta` through `length` rows, wrapping at both ends. With no
 * rows there is nothing to highlight: -1. */
export function wrapIndex(index: number, delta: number, length: number): number {
  if (length <= 0) return -1;
  const from = index < 0 ? (delta > 0 ? -1 : 0) : index;
  return (((from + delta) % length) + length) % length;
}

/** The `limit` rows whose name best matches `query`, best first. The server's search also
 * matches traits text and sorts by name, so "goblin" comes back starting at "Barghest" - it
 * is over-fetched and re-ranked here. A row matching only through other fields ranks last. */
export function topByName<T extends { name: string }>(rows: T[], query: string, limit: number): T[] {
  const q = query.trim().toLowerCase();
  const rank = (name: string) => {
    const r = matchRank(name, q);
    return r < 0 ? 9 : r;
  };
  return rows
    .map((row, i) => ({ row, i, r: rank(row.name) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.row);
}
