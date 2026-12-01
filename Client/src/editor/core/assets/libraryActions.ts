/** Plan/11 UI5 (ED4a 9): what the asset browser's Mine tab - and the `asset.rename` /
 * `asset.setAnchor` / `asset.setCategory` / `asset.delete` automation commands - do to one of the
 * user's own uploads. One module so the tile menu and the AI go through the same checks.
 *
 * Only `source 'custom'` rows can be edited: everything else is re-seeded from its pack, so an edit
 * would not stick (the server refuses too). None of this touches the document - an upload is
 * global, not part of one map - so nothing records an undo step. Pure; no React. */
import type { AssetRemoveResult, SearchableAssetCatalog } from './catalog';
import { CATEGORY_KEYWORDS, DEFAULT_UPLOAD_CATEGORY } from './packUpload';
import type { EditorAssetInfo } from './types';

/** The categories the Category… picker offers: the folder-upload guesses (packUpload.ts), then
 * the default. Free text is allowed too. */
export const UPLOAD_CATEGORIES: readonly string[] = [...CATEGORY_KEYWORDS.map(([c]) => c), DEFAULT_UPLOAD_CATEGORY];

/** The nine anchor presets (the AnchorDialog's grid), row by row from the top left. */
export const ANCHOR_PRESETS: ReadonlyArray<{ x: number; y: number; label: string }> = [
  { x: 0, y: 0, label: 'Top left' },
  { x: 0.5, y: 0, label: 'Top' },
  { x: 1, y: 0, label: 'Top right' },
  { x: 0, y: 0.5, label: 'Left' },
  { x: 0.5, y: 0.5, label: 'Centre' },
  { x: 1, y: 0.5, label: 'Right' },
  { x: 0, y: 1, label: 'Bottom left' },
  { x: 0.5, y: 1, label: 'Bottom centre (trees, buildings)' },
  { x: 1, y: 1, label: 'Bottom right' },
];

export class LibraryError extends Error {}

/** Clamp to 0..1 and round to 1/1000 (a click on a 200 px preview can't mean more). */
export function cleanAnchor(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
}

/** Lower case, trimmed, at most 64 characters (the server's rule); null when empty. */
export function cleanCategory(v: string): string | null {
  const c = v.trim().toLowerCase().slice(0, 64);
  return c || null;
}

export function cleanName(v: string): string | null {
  const n = v.trim().slice(0, 200);
  return n || null;
}

/** The row for `id`, which must be one of the user's own uploads. */
export async function ownUpload(catalog: SearchableAssetCatalog, id: string): Promise<EditorAssetInfo> {
  await catalog.ensure([id]);
  const row = catalog.get(id);
  if (!row) throw new LibraryError(`Unknown asset id: ${id}`);
  if (row.sourceKind !== 'custom') throw new LibraryError(`"${row.name}" is not one of your uploads - only your own uploads can be edited.`);
  if (row.deleted) throw new LibraryError(`"${row.name}" was deleted.`);
  return row;
}

function editable(catalog: SearchableAssetCatalog): Required<Pick<SearchableAssetCatalog, 'update'>>['update'] {
  if (!catalog.update) throw new LibraryError('This catalogue cannot edit uploads.');
  return catalog.update.bind(catalog);
}

export async function renameUpload(catalog: SearchableAssetCatalog, id: string, name: string): Promise<EditorAssetInfo> {
  const clean = cleanName(name);
  if (!clean) throw new LibraryError('A name cannot be empty.');
  await ownUpload(catalog, id);
  return editable(catalog)(id, { name: clean });
}

export async function setUploadCategory(catalog: SearchableAssetCatalog, id: string, category: string): Promise<EditorAssetInfo> {
  const clean = cleanCategory(category);
  if (!clean) throw new LibraryError('A category cannot be empty.');
  await ownUpload(catalog, id);
  return editable(catalog)(id, { category: clean });
}

/** Move the placement point. Objects already placed with it keep their x / y, so they shift by
 * the anchor's change - that is the point (a tree placed on its middle now stands on its trunk).
 * `onChanged` re-boxes them (Editor.objectIndex.refreshAsset). */
export async function setUploadAnchor(
  catalog: SearchableAssetCatalog,
  id: string,
  anchorX: number,
  anchorY: number,
  onChanged?: (id: string) => void,
): Promise<EditorAssetInfo> {
  await ownUpload(catalog, id);
  const row = await editable(catalog)(id, { anchorX: cleanAnchor(anchorX), anchorY: cleanAnchor(anchorY) });
  onChanged?.(id);
  return row;
}

/** Delete an upload. When a map, snapshot or template still places it the server keeps the row
 * (a soft delete: it leaves the browser, the maps keep drawing it); otherwise it is gone. */
export async function deleteUpload(catalog: SearchableAssetCatalog, id: string): Promise<AssetRemoveResult> {
  await ownUpload(catalog, id);
  if (!catalog.remove) throw new LibraryError('This catalogue cannot delete uploads.');
  return catalog.remove(id);
}

/** The sentence the UI and automation show after a delete. */
export function deleteMessage(name: string, res: AssetRemoveResult): string {
  if (res.mode === 'hard') return `Deleted "${name}".`;
  const n = res.usedBy;
  return `Removed "${name}" from your uploads. ${n} map${n === 1 ? '' : 's'} (or snapshots) still place${n === 1 ? 's' : ''} it, so its image is kept for ${n === 1 ? 'it' : 'them'}.`;
}
