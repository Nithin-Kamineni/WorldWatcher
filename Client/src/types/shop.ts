import type { MagicItemRarity } from './magicItem';

/** One item a shop sells. A shop is a Places article; its stock references the item
 * compendium (`itemId`) - `itemName` / `itemRarity` / `itemType` are the item's own fields,
 * joined in by the server for display, never stored on the shelf row. `quantity` and `priceGp`
 * are this shop's facts. */
export interface ShopStockEntry {
  id: string;
  itemId: string;
  itemName: string;
  itemRarity: MagicItemRarity;
  itemType: string;
  quantity: number;
  priceGp: number | null;
}
