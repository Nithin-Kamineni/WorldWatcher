import type { MagicItemRarity } from '../../../types/magicItem';

/** What a shop sells, as a filter over the magic-item compendium's `item_type`.
 *
 * The compendium's types are 5etools codes (P potion, SC scroll, RG ring, WD wand, RD rod,
 * M/R melee/ranged weapon, LA/MA/HA armour, S shield, A ammunition) next to free-text ones
 * ("Wondrous Item", "Staff", "Poison"), so matching is on a normalised form of either.
 * An empty `itemTypes` list means "any magic item". */
export interface ShopType {
  id: string;
  label: string;
  itemTypes: string[];
}

export const SHOP_TYPES: ShopType[] = [
  { id: 'emporium', label: 'Magic emporium', itemTypes: [] },
  { id: 'alchemist', label: 'Alchemist', itemTypes: ['p', 'poison'] },
  { id: 'scribe', label: 'Scroll scribe', itemTypes: ['sc'] },
  { id: 'arms', label: 'Arms & armour', itemTypes: ['m', 'r', 'a', 'la', 'ma', 'ha', 's', 'weapon', 'armor', 'armour'] },
  { id: 'curios', label: 'Curio dealer', itemTypes: ['wondrous item', 'rg'] },
  { id: 'arcanist', label: 'Wands & staves', itemTypes: ['wd', 'rd', 'staff'] },
];

/** Item types that are never "magic stock": mundane gear, trade goods, treasure, mounts and
 * vehicles share the items table with the magic items (910 "common" rows are mostly these). */
const NON_MAGIC_TYPES = new Set(['g', 'tg', 'mnt', 'shp', 'veh', 'air', 'fd', 'tah', 'exp', 'spc', 'scf', 'gs', 'ins', 'at', 't', 'tb', 'oth']);

function normaliseType(itemType: string | null | undefined): string {
  return (itemType ?? '').trim().toLowerCase();
}

/** Whether an item belongs on this shop's shelves. */
export function itemFitsShop(itemType: string | null | undefined, shop: ShopType): boolean {
  const type = normaliseType(itemType);
  if (type.startsWith('$') || NON_MAGIC_TYPES.has(type)) return false;
  if (shop.itemTypes.length === 0) return true;
  // "Weapon (longsword)", "Armor (plate)" - match on the leading word as well.
  const head = type.split(/[\s(]/)[0];
  return shop.itemTypes.includes(type) || shop.itemTypes.includes(head);
}

/** How well-stocked a shop is, as rarity weights - the size of the market it sits in. */
export interface ShopTier {
  id: string;
  label: string;
  count: number;
  weights: Partial<Record<MagicItemRarity, number>>;
}

export const SHOP_TIERS: ShopTier[] = [
  { id: 'village', label: 'Village', count: 4, weights: { common: 70, uncommon: 30 } },
  { id: 'town', label: 'Town', count: 6, weights: { common: 40, uncommon: 45, rare: 15 } },
  { id: 'city', label: 'City', count: 8, weights: { common: 20, uncommon: 40, rare: 30, 'very-rare': 10 } },
  { id: 'metropolis', label: 'Metropolis', count: 10, weights: { uncommon: 30, rare: 40, 'very-rare': 25, legendary: 5 } },
];

/** Xanathar's price bands per rarity, in gp. A shop's asking price is drawn inside the band,
 * and it lives on the stock row - it is this shop's price, not a fact about the item. */
const PRICE_BANDS: Partial<Record<MagicItemRarity, [number, number]>> = {
  common: [50, 100],
  uncommon: [101, 500],
  rare: [501, 5000],
  'very-rare': [5001, 50000],
  legendary: [50001, 200000],
};

function roundPrice(value: number): number {
  if (value < 200) return Math.round(value / 5) * 5;
  if (value < 2000) return Math.round(value / 25) * 25;
  if (value < 20000) return Math.round(value / 250) * 250;
  return Math.round(value / 2500) * 2500;
}

export function suggestedPriceGp(rarity: MagicItemRarity, rng: () => number = Math.random): number | null {
  const band = PRICE_BANDS[rarity];
  if (!band) return null;
  return Math.max(band[0], roundPrice(band[0] + (band[1] - band[0]) * rng()));
}

export interface StockCandidate {
  id: string;
  rarity: MagicItemRarity;
}

export interface DrawnStock<T extends StockCandidate> {
  item: T;
  quantity: number;
  priceGp: number | null;
}

function pickWeighted<K extends string>(weights: Array<[K, number]>, rng: () => number): K | null {
  const total = weights.reduce((sum, [, w]) => sum + w, 0);
  if (total <= 0) return null;
  let roll = rng() * total;
  for (const [key, weight] of weights) {
    roll -= weight;
    if (roll < 0) return key;
  }
  return weights[weights.length - 1][0];
}

/** Draws `tier.count` distinct items from the pools, picking a rarity by the tier's weights
 * and then an item of that rarity. A rarity whose pool runs dry drops out of the weights, so a
 * small homebrew-only compendium yields fewer items rather than looping forever. Potions and
 * scrolls (consumables) come in small stacks; everything else is one of a kind. */
export function drawShopStock<T extends StockCandidate & { itemType?: string | null }>(
  pools: Partial<Record<MagicItemRarity, T[]>>,
  tier: ShopTier,
  rng: () => number = Math.random,
): Array<DrawnStock<T>> {
  const remaining = Object.fromEntries(Object.entries(pools).map(([rarity, items]) => [rarity, [...(items ?? [])]])) as Partial<Record<MagicItemRarity, T[]>>;
  const drawn: Array<DrawnStock<T>> = [];
  while (drawn.length < tier.count) {
    const weights = (Object.entries(tier.weights) as Array<[MagicItemRarity, number]>).filter(([rarity]) => (remaining[rarity]?.length ?? 0) > 0);
    const rarity = pickWeighted(weights, rng);
    if (!rarity) break;
    const pool = remaining[rarity] as T[];
    const [item] = pool.splice(Math.floor(rng() * pool.length), 1);
    const type = normaliseType(item.itemType);
    const consumable = type === 'p' || type === 'sc' || type === 'poison';
    drawn.push({ item, quantity: consumable ? 1 + Math.floor(rng() * 3) : 1, priceGp: suggestedPriceGp(rarity, rng) });
  }
  return drawn;
}
