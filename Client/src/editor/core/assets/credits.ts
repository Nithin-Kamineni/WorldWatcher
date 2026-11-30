/** Licence credits (Phase 9, ED8a 5): the asset bank's game-icons are CC BY 3.0, which needs a
 * credit wherever the art is shown. Each icon's `editor_assets.raw_data.credit` is "Icon made by
 * <author>, https://game-icons.net"; this collects the ones a map actually uses and turns them
 * into the one line an export can carry bottom-right ("attribution line" in the export dialog).
 * Pure; `credits.test.ts`. */
import type { MapProjectDoc } from '../document/types';
import type { AssetCatalog } from './types';

export const GAME_ICONS_LICENCE = 'CC BY 3.0';

/** The distinct credit strings of every placed object's asset (overlays' compass art too). */
export function usedCredits(doc: Pick<MapProjectDoc, 'objects'> & { overlays?: MapProjectDoc['overlays'] }, assets: AssetCatalog): string[] {
  const seen = new Set<string>();
  const ids = new Set<string>();
  for (const list of Object.values(doc.objects ?? {})) for (const o of list) ids.add(o.asset);
  for (const o of doc.overlays ?? []) {
    const id = (o as { assetId?: unknown }).assetId;
    if (typeof id === 'string') ids.add(id);
  }
  for (const id of ids) {
    const c = assets.get(id)?.credit;
    if (c) seen.add(c.trim());
  }
  return [...seen].sort();
}

const GAME_ICONS = /^Icon made by (.+?),\s*https?:\/\/game-icons\.net\/?$/i;

/** One readable line: "Icons by Delapouite, Lorc - game-icons.net, CC BY 3.0"; other credits are
 * appended as they are. Empty when there is nothing to credit. */
export function attributionLine(credits: readonly string[]): string {
  const authors = new Set<string>();
  const other: string[] = [];
  for (const c of credits) {
    const m = GAME_ICONS.exec(c.trim());
    if (m) authors.add(m[1].trim());
    else if (c.trim()) other.push(c.trim());
  }
  const parts: string[] = [];
  if (authors.size) parts.push(`Icons by ${[...authors].sort().join(', ')} - game-icons.net, ${GAME_ICONS_LICENCE}`);
  parts.push(...other);
  return parts.join(' · ');
}
