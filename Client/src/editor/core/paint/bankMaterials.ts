/** The asset bank's textures as splat materials (Phase 8, the user's call 2026-11-29): 22 CC0
 * top-down textures from Poly Haven and ambientCG (2K albedo, tileable at the source), fetched once
 * by `Database/Maintainance/scripts/fetch_asset_bank.py` and served by
 * `GET /editor-textures/bank/{name}` (never bundled). Ids are `bank:<name>`.
 *
 * A static copy of `asset_bank/manifest.json`'s texture list (the fetch script's `--self-test`
 * checks they agree), so `getMaterial` stays synchronous. Flat colours are the measured means of
 * the fetched files. A texture missing on this PC draws its flat colour, like an unextracted
 * Wonderdraft ground.
 *
 * They also stand in for a theme's Wonderdraft ground / water texture when that art isn't on this
 * machine (`bankThemeFallback`). Pure. */

export type BankMaterialGroup = 'Ground' | 'Stone' | 'Cold' | 'Wet' | 'Hot' | 'Floors' | 'Parchment';

export interface BankMaterialSpec {
  /** File name under bank/textures and the id after "bank:". */
  name: string;
  title: string;
  group: BankMaterialGroup;
  flat: string;
  /** World px per repeat: 2048 for the 2K photos (one texel per world px at scale 1). */
  repeatPx: number;
}

const bank = (name: string, title: string, group: BankMaterialGroup, flat: string, repeatPx = 2048): BankMaterialSpec => ({ name, title, group, flat, repeatPx });

/** In picker order. Keep in step with fetch_asset_bank.py `TEXTURES`. */
export const BANK_MATERIALS: readonly BankMaterialSpec[] = [
  bank('lush-grass', 'Meadow', 'Ground', '#978359'),
  bank('grassy-rock', 'Grassy rock', 'Ground', '#726125'),
  bank('sparse-grass', 'Sparse grass', 'Ground', '#4f3d15'),
  bank('forest-ground', 'Forest ground', 'Ground', '#91875d'),
  bank('leaf-litter', 'Leaf litter', 'Ground', '#8e703a'),
  bank('aerial-dirt', 'Packed dirt', 'Ground', '#7b5e41'),
  bank('beach', 'Wet sand', 'Ground', '#91867a'),
  bank('desert-sand', 'Rippled sand', 'Ground', '#9f8a81'),
  bank('aerial-rocks', 'Mossy rocks', 'Stone', '#6e5d34'),
  bank('rocky-ground', 'Rocky ground', 'Stone', '#726a5f'),
  bank('cobbles', 'Cobbles', 'Stone', '#8a7d62', 1024),
  bank('flagstones', 'Flagstones', 'Stone', '#665547', 1536),
  bank('snow-drifts', 'Snow drifts', 'Cold', '#a5a5a7'),
  bank('snowfield', 'Snowfield', 'Cold', '#878694'),
  bank('lake-ice', 'Lake ice', 'Cold', '#627b70'),
  bank('muddy-leaves', 'Muddy leaves', 'Wet', '#655433'),
  bank('cracked-earth', 'Cracked earth', 'Hot', '#cfa981'),
  bank('lava-flow', 'Lava flow', 'Hot', '#ac452f'),
  bank('worn-planks', 'Worn planks', 'Floors', '#89582f', 1024),
  bank('old-planks', 'Old planks', 'Floors', '#625547', 1024),
  bank('aged-paper', 'Aged paper', 'Parchment', '#a58768'),
  bank('creased-paper', 'Creased paper', 'Parchment', '#dfdfdf'),
];

export const BANK_MATERIAL_PREFIX = 'bank:';

/** The bank texture a theme's Wonderdraft ground / water texture falls back to when that art
 * isn't on this machine (WD's water and ground textures are both tinted parchments), or null. */
export function bankThemeFallback(kind: 'ground' | 'water', wdName: string): string | null {
  if (!wdName || wdName === 'none') return null;
  if (kind !== 'ground' && kind !== 'water') return null;
  return wdName === 'Black & White' ? 'creased-paper' : 'aged-paper';
}
