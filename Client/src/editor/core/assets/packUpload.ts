/** "Your own PNG packs" (Plan/05 §4.3 source 2): a folder (or a pile of PNGs) dropped on the asset
 * browser becomes custom stamps with a PACK name - the dropped folder's - and a category guessed
 * from the folder and file names, so the battlemap ranking's per-category fallback has something
 * to fall through on (priority.ts). Pure; `packUpload.test.ts`.
 *
 * Categories are the battlemap ones (floors, walls, doors, furniture, containers, lighting,
 * nature, rocks, water, structures, clutter, props); anything unrecognised is `custom`, the
 * upload's old default. The deepest folder that names a category wins over the file name, which
 * wins over shallower folders ("Furniture/Tables/oak_table.png" -> furniture). */

export interface PackFile<F = File> {
  file: F;
  /** Path relative to what was dropped, '/'-separated ("Dungeon props/Furniture/table.png");
   * just the file name for a loose file. */
  path: string;
}

export interface PackUpload<F = File> {
  file: F;
  /** null = the default 'custom' pack. */
  pack: string | null;
  category: string;
  name: string;
}

export const DEFAULT_UPLOAD_CATEGORY = 'custom';

/** Category -> words that mean it (lower case, singular). */
export const CATEGORY_KEYWORDS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['floors', ['floor', 'tile', 'ground', 'flagstone', 'plank', 'carpet', 'rug', 'texture']],
  ['walls', ['wall', 'pillar', 'column', 'fence', 'palisade']],
  ['doors', ['door', 'gate', 'portal', 'window', 'portcullis']],
  ['furniture', ['furniture', 'table', 'chair', 'bed', 'bench', 'shelf', 'shelve', 'bookcase', 'bookshelf', 'cabinet', 'desk', 'throne', 'stool', 'wardrobe', 'dresser', 'couch', 'sofa']],
  ['containers', ['container', 'barrel', 'crate', 'chest', 'sack', 'box', 'urn', 'jar', 'basket', 'keg', 'coffin']],
  ['lighting', ['light', 'lighting', 'torch', 'candle', 'lamp', 'lantern', 'brazier', 'campfire', 'chandelier', 'sconce']],
  ['nature', ['nature', 'tree', 'bush', 'shrub', 'plant', 'flower', 'grass', 'fern', 'mushroom', 'vegetation', 'foliage', 'vine', 'log', 'stump']],
  ['rocks', ['rock', 'stone', 'boulder', 'rubble', 'debris', 'cliff', 'crystal']],
  ['water', ['water', 'pond', 'puddle', 'river', 'fountain', 'lake']],
  ['structures', ['structure', 'stair', 'staircase', 'ladder', 'bridge', 'statue', 'altar', 'well', 'tent']],
  ['clutter', ['clutter', 'book', 'bottle', 'food', 'tool', 'weapon', 'armour', 'armor', 'bone', 'skull', 'scroll', 'potion', 'coin', 'treasure', 'blood']],
  ['props', ['prop', 'object', 'decor', 'decoration', 'misc', 'item']],
];

/** Lower-case words of a name, split on anything not a letter and on camelCase. */
export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
}

/** A word and its likely singulars ("shelves" -> "shelve", "shelf"; "torches" -> "torch"). */
function forms(w: string): string[] {
  const out = [w];
  if (w.length > 4 && w.endsWith('ies')) out.push(`${w.slice(0, -3)}y`);
  if (w.length > 4 && w.endsWith('ves')) out.push(`${w.slice(0, -3)}f`);
  if (w.length > 3 && /(ch|sh|x|ss)es$/.test(w)) out.push(w.slice(0, -2));
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) out.push(w.slice(0, -1));
  return out;
}

/** The category one name (a folder or a file stem) implies, or null. Categories are tried in
 * CATEGORY_KEYWORDS order, so "stone floor tiles" is floors, not rocks. */
export function categoryOfName(name: string): string | null {
  const words = new Set(nameWords(name).flatMap(forms));
  for (const [cat, keys] of CATEGORY_KEYWORDS) if (keys.some((k) => words.has(k))) return cat;
  return null;
}

const stemOf = (fileName: string) => fileName.replace(/\.[^.]+$/, '');

/** The category for a file at `path` (see the header for the order). */
export function guessCategory(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  const file = parts.pop() ?? '';
  const folders = parts;
  // The deepest folder first, then the file name, then the shallower folders.
  const deepest = folders.length ? categoryOfName(folders[folders.length - 1]) : null;
  if (deepest) return deepest;
  const own = categoryOfName(stemOf(file));
  if (own) return own;
  for (let i = folders.length - 2; i >= 0; i--) {
    const c = categoryOfName(folders[i]);
    if (c) return c;
  }
  return DEFAULT_UPLOAD_CATEGORY;
}

const UPLOADABLE = /\.(png|webp)$/i;

/** What to upload for a drop: only PNG / WebP, each with its pack (the TOP folder dropped; none
 * for loose files), guessed category and name (the file stem). Sorted by path. */
export function planPackUpload<F>(files: readonly PackFile<F>[]): { uploads: PackUpload<F>[]; skipped: string[] } {
  const uploads: PackUpload<F>[] = [];
  const skipped: string[] = [];
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const parts = f.path.split(/[\\/]+/).filter(Boolean);
    const fileName = parts[parts.length - 1] ?? f.path;
    if (!UPLOADABLE.test(fileName)) {
      skipped.push(f.path);
      continue;
    }
    const pack = parts.length > 1 ? parts[0].trim().slice(0, 80) || null : null;
    uploads.push({ file: f.file, pack, category: guessCategory(f.path), name: stemOf(fileName).trim() || 'stamp' });
  }
  return { uploads, skipped };
}
