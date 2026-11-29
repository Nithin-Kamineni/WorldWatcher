/** Territories <-> factions (Phase 8, 5R / Q7). A territory stores a faction LINK (`factionId`,
 * reference never duplicate); its colour then comes from the faction (links.ts `territoryColour`)
 * while the border and fill keep the territory's own style and opacity. `gmOnly` marks a secret
 * faction: players see the shape but neither the link nor the name (atlas/visibility.ts).
 *
 * Shared by the territory tool's panel, its right-click menu and `territory.linkFaction`. One
 * undo step per change. Pure apart from the Editor. */
import type { RegionItem } from '../document/vector';
import type { Editor } from '../Editor';
import { territoryLabel } from '../vector/regionActions';
import { resolvedLink } from './editorLinks';
import { territoryColour, type ResolvedEntity } from './links';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The territory with its faction link / secret flag changed (omit-when-default kept). */
export function withFaction(item: RegionItem, factionId: string | null | undefined, gmOnly?: boolean): RegionItem {
  const next: RegionItem = { ...item };
  if (factionId !== undefined) {
    if (factionId) next.factionId = factionId.toLowerCase();
    else delete next.factionId;
  }
  if (gmOnly !== undefined) {
    if (gmOnly) next.gmOnly = true;
    else delete next.gmOnly;
  }
  return next;
}

/** Link (or with null, clear) a territory's faction; `gmOnly` sets the secret flag too. Resolves
 * the new territory, or null when nothing changed / it couldn't be edited. */
export async function linkTerritoryFaction(editor: Editor, id: string, factionId: string | null | undefined, gmOnly?: boolean): Promise<RegionItem | null> {
  const item = editor.vectorItem('regions', id);
  if (!item) return null;
  if (factionId && !UUID_RE.test(factionId)) {
    editor.notify('Not a faction id.', 'warning');
    return null;
  }
  const next = withFaction(item, factionId, gmOnly);
  if (JSON.stringify(next) === JSON.stringify(item)) return item;
  const label =
    factionId === undefined
      ? next.gmOnly
        ? `Make ${territoryLabel(item)} a secret faction`
        : `Show ${territoryLabel(item)}'s faction to players`
      : factionId
        ? `Link ${territoryLabel(item)} to a faction`
        : `Clear ${territoryLabel(item)}'s faction`;
  const ok = await editor.editVector('regions', label, { put: [next], remove: [] });
  return ok ? next : null;
}

/** The territory's linked faction, resolved (undefined while loading / unlinked). */
export function territoryFaction(editor: object, item: Pick<RegionItem, 'factionId'>): ResolvedEntity | undefined {
  return item.factionId ? resolvedLink(editor, { type: 'faction', id: item.factionId }) : undefined;
}

/** The colour the territory draws with in this editor (its faction's when linked). */
export function editorTerritoryColour(editor: object, item: Pick<RegionItem, 'colour' | 'factionId'>): string {
  return territoryColour(item, territoryFaction(editor, item));
}
